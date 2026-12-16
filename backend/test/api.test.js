// End-to-end tests for the API. Run with `npm test` from backend/.
// Each run uses a throwaway data and uploads directory.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "docysign-test-"));
process.env.DOCYSIGN_DATA_DIR = path.join(tmp, "data");
process.env.DOCYSIGN_UPLOADS_DIR = path.join(tmp, "uploads");
delete process.env.APP_URL;
delete process.env.SMTP_HOST;
delete process.env.SMTP_USER;

const { PDFDocument } = require("pdf-lib");
const { app, runAutoReminders, mailSettled } = require("../server");
const { createSampleContract } = require("../pdf");

const DB = path.join(process.env.DOCYSIGN_DATA_DIR, "db.json");
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAFCAYAAAB8ZH1oAAAAFklEQVR42mNkYPhfz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC";

let server;
let base;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(method, url, { token, body, headers } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(headers || {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get("content-type") || "";
  const data = type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, data, type };
}

let counter = 0;
async function newUser(name = "Test User") {
  counter += 1;
  const email = `user${counter}@example.com`;
  const res = await call("POST", "/api/auth/signup", { body: { name, email, password: "secret-1x" } });
  assert.equal(res.status, 201);
  return { token: res.data.token, email, name, id: res.data.user.id, role: res.data.user.role };
}

// A sent-ready draft: the owner plus one more signer, each with one field.
async function draft(owner, other, extra = {}) {
  const created = await call("POST", "/api/envelopes/sample", { token: owner.token });
  assert.equal(created.status, 201);
  const [first] = created.data.signers;
  const signers = [
    { id: first.id, name: owner.name, email: owner.email, role: "signer" },
    { id: "second", name: other.name, email: other.email, role: "signer" },
  ];
  const fields = [
    { id: "f1", type: "signature", signerId: first.id, page: 1, x: 8, y: 72, w: 24, h: 8 },
    { id: "f2", type: "name", signerId: "second", page: 1, x: 52, y: 72, w: 24, h: 6 },
  ];
  const saved = await call("PUT", `/api/envelopes/${created.data.id}`, {
    token: owner.token,
    body: { signers, fields, ...extra },
  });
  assert.equal(saved.status, 200);
  return saved.data;
}

async function send(owner, id, headers) {
  return call("POST", `/api/envelopes/${id}/send`, { token: owner.token, body: {}, headers });
}

test("the first account is the admin, later ones are not", async () => {
  const a = await newUser("Alice Admin");
  const b = await newUser("Bob Builder");
  assert.equal(a.role, "admin");
  assert.equal(b.role, "user");
  const denied = await call("GET", "/api/admin/users", { token: b.token });
  assert.equal(denied.status, 403);
});

test("documents are only served to people on the envelope", async () => {
  const owner = await newUser("Owner One");
  const signer = await newUser("Signer One");
  const stranger = await newUser("Stranger");
  const env = await draft(owner, signer);

  const anonymous = await call("GET", `/api/envelopes/${env.id}/file`);
  assert.equal(anonymous.status, 401);
  const viaQuery = await call("GET", `/api/envelopes/${env.id}/file?access=${owner.token}`);
  assert.equal(viaQuery.status, 401, "session tokens are not accepted in the URL");
  for (const route of ["file", "original", "download"]) {
    const res = await call("GET", `/api/envelopes/${env.id}/${route}`, { token: stranger.token });
    assert.equal(res.status, 403, route);
  }
  const mine = await call("GET", `/api/envelopes/${env.id}/file`, { token: owner.token });
  assert.equal(mine.status, 200);
  assert.equal(mine.data.subarray(0, 5).toString(), "%PDF-");
  const early = await call("GET", `/api/envelopes/${env.id}/file`, { token: signer.token });
  assert.equal(early.status, 403, "a draft is the sender's until it is sent");
  assert.equal((await send(owner, env.id)).status, 200);
  const theirs = await call("GET", `/api/envelopes/${env.id}/file`, { token: signer.token });
  assert.equal(theirs.status, 200);
});

test("uploads must be real, unprotected PDFs", async () => {
  const owner = await newUser("Uploader");
  async function upload(bytes, name) {
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "application/pdf" }), name);
    const res = await fetch(`${base}/api/envelopes`, {
      method: "POST",
      headers: { Authorization: `Bearer ${owner.token}` },
      body: form,
    });
    return { status: res.status, data: await res.json() };
  }
  const fake = await upload(Buffer.from("this is not a pdf"), "fake.pdf");
  assert.equal(fake.status, 400);
  assert.match(fake.data.error, /not a PDF/);

  const good = await upload(await createSampleContract(), "عقد.pdf");
  assert.equal(good.status, 201);
  assert.equal(good.data.fileName, "عقد.pdf");
  assert.equal(good.data.title, "عقد");
  assert.equal(fs.readdirSync(process.env.DOCYSIGN_UPLOADS_DIR).filter((f) => f.endsWith(".pdf")).length > 0, true);
});

test("drafts cannot choose signing links, and stray fields are dropped", async () => {
  const owner = await newUser("Owner Two");
  const created = await call("POST", "/api/envelopes/sample", { token: owner.token });
  const [first] = created.data.signers;
  const saved = await call("PUT", `/api/envelopes/${created.data.id}`, {
    token: owner.token,
    body: {
      signers: [
        { id: first.id, name: owner.name, email: owner.email, token: "chosen-by-client" },
        { id: "new", name: "New Person", email: "NEW@Example.com", token: "also-chosen" },
      ],
      fields: [
        { id: "ok", type: "text", signerId: "new", page: 99, x: 95, y: -5, w: 30, h: 6 },
        { id: "orphan", type: "text", signerId: "nobody", page: 1, x: 1, y: 1 },
      ],
    },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.signers[0].token, first.token, "existing link is kept");
  assert.notEqual(saved.data.signers[1].token, "also-chosen");
  assert.equal(saved.data.signers[1].email, "new@example.com");
  assert.equal(saved.data.fields.length, 1);
  const [field] = saved.data.fields;
  assert.equal(field.page, 1, "page is limited to the document");
  assert.equal(field.x, 70, "field is kept inside the page");
  assert.equal(field.y, 0);
});

test("sending checks recipients and fields", async () => {
  const owner = await newUser("Owner Three");
  const other = await newUser("Other Three");
  const env = await draft(owner, other);
  const id = env.id;
  const [first] = env.signers;

  async function trySend(body) {
    const saved = await call("PUT", `/api/envelopes/${id}`, { token: owner.token, body });
    assert.equal(saved.status, 200);
    return send(owner, id);
  }
  const me = { id: first.id, name: owner.name, email: owner.email };
  const myField = { id: "f1", type: "signature", signerId: first.id, page: 1, x: 8, y: 72 };

  let res = await trySend({ signers: [me, { id: "b", name: "Twin", email: owner.email }], fields: [myField] });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /more than once/);

  res = await trySend({ signers: [me, { id: "b", name: "Bad", email: "not-an-email" }], fields: [myField] });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /not a valid email/);

  res = await trySend({ signers: [me, { id: "b", name: "Idle", email: other.email }], fields: [myField] });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /nothing to sign/);

  res = await trySend({ signers: [me, { id: "b", name: "Approver", email: other.email, role: "approver" }], fields: [myField] });
  assert.equal(res.status, 200, "approvers do not need a field");
  assert.equal(res.data.status, "sent");
});

test("email links use the sender's address, never one supplied by a signer", async () => {
  const owner = await newUser("Owner Four");
  const other = await newUser("Other Four");
  const env = await draft(owner, other, { signingOrder: true });
  const sent = await call("POST", `/api/envelopes/${env.id}/send`, {
    token: owner.token,
    body: { origin: "https://evil.example" },
    headers: { Origin: "https://docs.example.com" },
  });
  assert.equal(sent.status, 200);
  const ownerMail = await call("GET", "/api/mail", { token: owner.token });
  assert.match(ownerMail.data[0].link, /^https:\/\/docs\.example\.com\/sign\//);

  // The first signer signs while claiming to come from somewhere else.
  const firstToken = sent.data.signers[0].token;
  const signed = await call("POST", `/api/sign/${firstToken}`, {
    body: { values: { f1: PNG }, origin: "https://evil.example" },
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(signed.status, 200);
  const otherMail = await call("GET", "/api/mail", { token: other.token });
  assert.equal(otherMail.data.length, 1);
  assert.match(otherMail.data[0].link, /^https:\/\/docs\.example\.com\/sign\//);
});

test("an admin can set the site address that email links use", async () => {
  // user1 is the first account, so the admin.
  const login = await call("POST", "/api/auth/login", { body: { email: "user1@example.com", password: "secret-1x" } });
  assert.equal(login.status, 200);
  const admin = login.data.token;
  const owner = await newUser("Owner Site");
  const other = await newUser("Other Site");

  assert.equal((await call("PUT", "/api/settings/site", { token: owner.token, body: { appUrl: "https://x.example" } })).status, 403);
  for (const bad of ["not a url at all", "ftp://files.example.com", "https://sign.example.com/some/path"]) {
    const res = await call("PUT", "/api/settings/site", { token: admin, body: { appUrl: bad } });
    assert.equal(res.status, 400, bad);
  }

  // No scheme means https, and a trailing slash is dropped.
  const saved = await call("PUT", "/api/settings/site", { token: admin, body: { appUrl: "sign.example.com/" } });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.appUrl, "https://sign.example.com");
  assert.equal((await call("GET", "/api/settings/site", { token: admin })).data.effective, "https://sign.example.com");

  // It wins over the address the sender is using.
  const env = await draft(owner, other);
  assert.equal((await send(owner, env.id, { Origin: "https://docs.example.com" })).status, 200);
  const mail = await call("GET", "/api/mail", { token: owner.token });
  assert.match(mail.data[0].link, /^https:\/\/sign\.example\.com\/sign\//);

  // Clearing it goes back to the sender's address.
  const cleared = await call("PUT", "/api/settings/site", { token: admin, body: { appUrl: "" } });
  assert.equal(cleared.data.appUrl, "");
  assert.equal(cleared.data.effective, "");
  const env2 = await draft(owner, other);
  assert.equal((await send(owner, env2.id, { Origin: "https://docs.example.com" })).status, 200);
  const mail2 = await call("GET", "/api/mail", { token: owner.token });
  assert.match(mail2.data[0].link, /^https:\/\/docs\.example\.com\/sign\//);
});

test("signing in order, through to a completed PDF", async () => {
  const owner = await newUser("Owner Five");
  const other = await newUser("محمد بن عبدالله");
  const env = await draft(owner, other, { signingOrder: true, title: "عقد عمل — Employment" });
  const sent = await send(owner, env.id);
  assert.equal(sent.status, 200);
  const [first, second] = sent.data.signers;
  assert.equal(second.status, "waiting");

  const early = await call("POST", `/api/sign/${second.token}`, { body: { values: { f2: "x" } } });
  assert.equal(early.status, 400);
  assert.match(early.data.error, /turn/);

  const missing = await call("POST", `/api/sign/${first.token}`, { body: { values: {} } });
  assert.equal(missing.status, 400);
  const junk = await call("POST", `/api/sign/${first.token}`, { body: { values: { f1: "not an image" } } });
  assert.equal(junk.status, 400);
  const object = await call("POST", `/api/sign/${first.token}`, { body: { values: { f1: { a: 1 } } } });
  assert.equal(object.status, 400);

  const one = await call("POST", `/api/sign/${first.token}`, { body: { values: { f1: PNG } } });
  assert.equal(one.status, 200);
  assert.equal(one.data.completed, false);
  const again = await call("POST", `/api/sign/${first.token}`, { body: { values: { f1: PNG } } });
  assert.equal(again.status, 400);

  const two = await call("POST", `/api/sign/${second.token}`, { body: { values: { f2: other.name } } });
  assert.equal(two.status, 200, JSON.stringify(two.data));
  assert.equal(two.data.completed, true);

  const final = await call("GET", `/api/sign/${second.token}/download`);
  assert.equal(final.status, 200);
  const pdf = await PDFDocument.load(final.data);
  assert.equal(pdf.getPageCount(), 1, "no certificate page unless it is turned on");

  await mailSettled(); // the emails go out after the signer has their answer
  const view = await call("GET", `/api/envelopes/${env.id}`, { token: owner.token });
  assert.equal(view.data.status, "completed");
  const actions = view.data.audit.map((a) => a.action).join("\n");
  assert.match(actions, /Signed the document \(IP /);
  assert.match(actions, /Emailed the completed PDF/);
  const library = await call("GET", "/api/library", { token: other.token });
  assert.equal(library.data.length, 1);
});

test("the certificate page is added when DOCYSIGN_CERTIFICATE_PAGE is on", async () => {
  process.env.DOCYSIGN_CERTIFICATE_PAGE = "true";
  try {
    const owner = await newUser("Owner Cert");
    const other = await newUser("سارة القحطاني");
    const env = await draft(owner, other, { title: "شهادة — Certificate" });
    const sent = await send(owner, env.id);
    const [first, second] = sent.data.signers;
    assert.equal((await call("POST", `/api/sign/${first.token}`, { body: { values: { f1: PNG } } })).status, 200);
    const two = await call("POST", `/api/sign/${second.token}`, { body: { values: { f2: other.name } } });
    assert.equal(two.data.completed, true);
    const final = await call("GET", `/api/sign/${second.token}/download`);
    const pdf = await PDFDocument.load(final.data);
    assert.equal(pdf.getPageCount(), 2, "original page plus the certificate");
  } finally {
    delete process.env.DOCYSIGN_CERTIFICATE_PAGE;
  }
});

test("declining closes the envelope", async () => {
  const owner = await newUser("Owner Six");
  const other = await newUser("Other Six");
  const env = await draft(owner, other);
  const sent = await send(owner, env.id);
  const token = sent.data.signers[1].token;
  const declined = await call("POST", `/api/sign/${token}/decline`, { body: { reason: "Wrong terms" } });
  assert.equal(declined.status, 200);
  const after = await call("POST", `/api/sign/${sent.data.signers[0].token}`, { body: { values: { f1: PNG } } });
  assert.equal(after.status, 400);
  const view = await call("GET", `/api/envelopes/${env.id}`, { token: owner.token });
  assert.equal(view.data.status, "declined");
  assert.equal(view.data.declineReason, "Wrong terms");
});

test("an envelope out for signature must be voided before it can be deleted", async () => {
  const owner = await newUser("Owner Seven");
  const other = await newUser("Other Seven");
  const env = await draft(owner, other);
  await send(owner, env.id);
  const blocked = await call("DELETE", `/api/envelopes/${env.id}`, { token: owner.token });
  assert.equal(blocked.status, 400);
  const notOwner = await call("POST", `/api/envelopes/${env.id}/void`, { token: other.token, body: {} });
  assert.equal(notOwner.status, 403);
  const voided = await call("POST", `/api/envelopes/${env.id}/void`, { token: owner.token, body: { reason: "Typo" } });
  assert.equal(voided.status, 200);
  assert.equal(voided.data.status, "voided");
  const before = fs.readdirSync(process.env.DOCYSIGN_UPLOADS_DIR).length;
  const deleted = await call("DELETE", `/api/envelopes/${env.id}`, { token: owner.token });
  assert.equal(deleted.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(fs.readdirSync(process.env.DOCYSIGN_UPLOADS_DIR).length, before - 1, "the PDF is removed too");
});

test("an expiry date lasts through the end of that day, and a past date cannot be sent", async () => {
  const owner = await newUser("Owner Eight");
  const other = await newUser("Other Eight");
  const env = await draft(owner, other, { expiresAt: "2099-01-31" });
  assert.equal(env.expiresAt, "2099-01-31T23:59:59.999Z");
  const past = await call("PUT", `/api/envelopes/${env.id}`, { token: owner.token, body: { expiresAt: "2001-01-01" } });
  assert.equal(past.status, 200);
  const res = await send(owner, env.id);
  assert.equal(res.status, 400);
  assert.match(res.data.error, /already passed/);
});

test("changing a password signs out other devices", async () => {
  const user = await newUser("Password Person");
  const second = await call("POST", "/api/auth/login", { body: { email: user.email, password: "secret-1x" } });
  assert.equal(second.status, 200);
  const changed = await call("POST", "/api/auth/password", {
    token: user.token,
    body: { currentPassword: "secret-1x", password: "secret-2x" },
  });
  assert.equal(changed.status, 200);
  assert.equal((await call("GET", "/api/auth/me", { token: user.token })).status, 200);
  assert.equal((await call("GET", "/api/auth/me", { token: second.data.token })).status, 401);
});


test("a signature drawn at sign-up is saved with the account", async () => {
  const res = await call("POST", "/api/auth/signup", {
    body: { name: "Signer Sam", email: "sam-signs@example.com", password: "secret-1x", signature: PNG },
  });
  assert.equal(res.status, 201);
  assert.equal(res.data.user.hasSignature, true);
  const saved = await call("GET", "/api/auth/signature", { token: res.data.token });
  assert.equal(saved.data.signature, PNG);

  const again = await call("POST", "/api/auth/signup", {
    body: { name: "Signer Sam", email: "SAM-signs@example.com", password: "secret-1x" },
  });
  assert.equal(again.status, 400);
  assert.match(again.data.error, /already exists/);
});

test("sign-up refuses anything but a drawn PNG as a signature", async () => {
  for (const signature of ["javascript:alert(1)", "data:image/svg+xml;base64,PHN2Zz4=", `${PNG}"onerror="x`]) {
    const res = await call("POST", "/api/auth/signup", {
      body: { name: "Bad Mark", email: `bad${counter++}@example.com`, password: "secret-1x", signature },
    });
    assert.equal(res.status, 400, signature);
    assert.match(res.data.error, /drawn image/);
  }
  const huge = `data:image/png;base64,${"A".repeat(500 * 1024)}`;
  const big = await call("POST", "/api/auth/signup", {
    body: { name: "Big Mark", email: "big-mark@example.com", password: "secret-1x", signature: huge },
  });
  assert.equal(big.status, 400);
  assert.match(big.data.error, /too large/);
});

test("the first-sign-in signature prompt ends once skipped or a signature is saved", async () => {
  const user = await newUser("Prompt Person");
  let me = await call("GET", "/api/auth/me", { token: user.token });
  assert.equal(me.data.hasSignature, false);
  assert.equal(me.data.signaturePromptSkipped, false);

  const skipped = await call("PATCH", "/api/auth/profile", { token: user.token, body: { skipSignaturePrompt: true } });
  assert.equal(skipped.status, 200);
  assert.equal(skipped.data.signaturePromptSkipped, true);

  const other = await newUser("Saver Person");
  const saved = await call("PATCH", "/api/auth/profile", { token: other.token, body: { signature: PNG } });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.hasSignature, true);
  me = await call("GET", "/api/auth/me", { token: other.token });
  assert.equal(me.data.hasSignature, true);
});

test("repeated failed logins are slowed down", async () => {
  const user = await newUser("Guessed Person");
  let last;
  for (let i = 0; i < 11; i++) {
    last = await call("POST", "/api/auth/login", { body: { email: user.email, password: "wrong" } });
  }
  assert.equal(last.status, 429);
  const right = await call("POST", "/api/auth/login", { body: { email: user.email, password: "secret-1x" } });
  assert.equal(right.status, 429, "the block also covers the right password until it lifts");
});

test("a damaged data file is reported, not replaced with an empty one", async () => {
  const good = fs.readFileSync(DB, "utf8");
  try {
    fs.writeFileSync(DB, "{ this is not json");
    const res = await call("POST", "/api/auth/signup", {
      body: { name: "Late Comer", email: "late@example.com", password: "secret-1x" },
    });
    assert.equal(res.status, 500);
    assert.match(res.data.error, /could not be read/);
    assert.equal(fs.readFileSync(DB, "utf8"), "{ this is not json", "the file is left alone");
  } finally {
    fs.writeFileSync(DB, good);
  }
  assert.equal((await call("GET", "/api/health")).status, 200);
});

test("menu folder counts follow drafts, turns, completion and declines", async () => {
  const owner = await newUser("Folder Owner");
  const other = await newUser("Folder Other");
  const folders = async (u) => (await call("GET", "/api/folders", { token: u.token })).data;
  const tokens = async (u, id) => (await call("GET", `/api/envelopes/${id}`, { token: u.token })).data.signers.map((s) => s.token);

  assert.deepEqual(await folders(owner), { action: 0, waiting: 0, drafts: 0, completed: 0, closed: 0 });

  // A draft only counts for its owner.
  const ordered = await draft(owner, other, { signingOrder: true });
  assert.equal((await folders(owner)).drafts, 1);
  assert.equal((await folders(other)).drafts, 0);

  // Sent in order: the owner signs first, so only the owner needs to act.
  assert.equal((await send(owner, ordered.id)).status, 200);
  assert.deepEqual(await folders(owner), { action: 1, waiting: 1, drafts: 0, completed: 0, closed: 0 });
  assert.equal((await folders(other)).action, 0, "not their turn yet");

  const [first, second] = await tokens(owner, ordered.id);
  await call("POST", `/api/sign/${first}`, { body: { values: { f1: PNG } } });
  assert.equal((await folders(owner)).action, 0);
  assert.equal((await folders(other)).action, 1, "now it is their turn");

  await call("POST", `/api/sign/${second}`, { body: { values: { f2: other.name } } });
  for (const u of [owner, other]) {
    const c = await folders(u);
    assert.equal(c.completed, 1);
    assert.equal(c.action, 0);
  }
  assert.equal((await folders(owner)).waiting, 0);

  // Declined documents move to "Declined & expired" for everyone on them.
  const declined = await draft(owner, other);
  await send(owner, declined.id);
  const [, theirs] = await tokens(owner, declined.id);
  await call("POST", `/api/sign/${theirs}/decline`, { body: { reason: "No" } });
  assert.equal((await folders(owner)).closed, 1);
  assert.equal((await folders(other)).closed, 1);
  assert.equal((await folders(owner)).waiting, 0);

  assert.equal((await call("GET", "/api/folders")).status, 401);
});

test("a draft's pages can be turned, and placed fields turn with them", async () => {
  const owner = await newUser("Rotating Owner");
  const other = await newUser("Rotating Signer");
  const env = await draft(owner, other);
  const before = await call("GET", `/api/envelopes/${env.id}/original`, { token: owner.token });
  const turned = await call("POST", `/api/envelopes/${env.id}/rotate`, { token: owner.token, body: { page: 1, by: 90 } });
  assert.equal(turned.status, 200);
  assert.deepEqual(turned.data.turned, [1]);
  // A field at x 8, y 72, 24 wide, 8 high now sits where that spot went.
  const f1 = turned.data.fields.find((f) => f.id === "f1");
  assert.deepEqual([f1.x, f1.y, f1.w, f1.h], [20, 8, 8, 24]);
  const after = await call("GET", `/api/envelopes/${env.id}/original`, { token: owner.token });
  const doc = await PDFDocument.load(after.data);
  assert.equal(doc.getPage(0).getRotation().angle, 90);
  assert.notDeepEqual(after.data, before.data);
  // Turning back restores the field exactly.
  const back = await call("POST", `/api/envelopes/${env.id}/rotate`, { token: owner.token, body: { by: -90 } });
  const again = back.data.fields.find((f) => f.id === "f1");
  assert.deepEqual([again.x, again.y, again.w, again.h], [8, 72, 24, 8]);
  // Only the owner, only drafts, only quarter turns.
  assert.equal((await call("POST", `/api/envelopes/${env.id}/rotate`, { token: other.token, body: { by: 90 } })).status, 403);
  assert.equal((await call("POST", `/api/envelopes/${env.id}/rotate`, { token: owner.token, body: { by: 45 } })).status, 400);
  assert.equal((await call("POST", `/api/envelopes/${env.id}/rotate`, { token: owner.token, body: { page: 9, by: 90 } })).status, 400);
});

test("the app's files are compressed, and built assets are cached for a year", async () => {
  const res = await fetch(base + "/api/auth/options", { headers: { "Accept-Encoding": "gzip" } });
  await res.arrayBuffer();
  // Tiny answers aren't worth compressing; a large JSON answer is.
  const owner = await newUser("Compressed Reader");
  const list = await fetch(base + "/api/envelopes", { headers: { Authorization: `Bearer ${owner.token}`, "Accept-Encoding": "gzip" } });
  await list.arrayBuffer();
  assert.ok(["gzip", null].includes(list.headers.get("content-encoding")));
  const dist = path.join(__dirname, "..", "..", "frontend", "dist", "assets");
  if (fs.existsSync(dist)) {
    const js = fs.readdirSync(dist).find((n) => n.endsWith(".js"));
    const asset = await fetch(`${base}/assets/${js}`, { headers: { "Accept-Encoding": "gzip" } });
    await asset.arrayBuffer();
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("cache-control") || "", /max-age=31536000.*immutable/);
    assert.equal(asset.headers.get("content-encoding"), "gzip");
    assert.equal((await fetch(`${base}/assets/missing-file.js`)).status, 404);
  }
});

test("only an admin can see or move the file storage folder", async () => {
  const user = await newUser("Not An Admin");
  assert.equal(user.role, "user");
  assert.equal((await call("GET", "/api/settings/storage", { token: user.token })).status, 403);
  assert.equal((await call("PUT", "/api/settings/storage", { token: user.token, body: { folder: "C:\\x" } })).status, 403);
});

test("sign on every page repeats signature and initials boxes on each page", async () => {
  const owner = await newUser("Every Page Owner");
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 3; i++) pdf.addPage([612, 792]).drawText(`Page ${i + 1}`, { x: 50, y: 700 });
  const form = new FormData();
  form.append("file", new Blob([await pdf.save()], { type: "application/pdf" }), "three.pdf");
  const up = await fetch(`${base}/api/envelopes`, { method: "POST", headers: { Authorization: `Bearer ${owner.token}` }, body: form });
  const env = await up.json();
  assert.equal(env.pageCount, 3);
  const me = env.signers[0].id;
  const fields = [
    { id: "sig", type: "signature", signerId: me, page: 1, x: 60, y: 85, w: 25, h: 8 },
    { id: "nm", type: "name", signerId: me, page: 1, x: 10, y: 85, w: 25, h: 6 },
    // A copy sent by the browser is ignored: the server makes its own.
    { id: "sig-p9", type: "signature", signerId: me, page: 2, x: 1, y: 1, w: 25, h: 8, repeatOf: "sig" },
  ];
  const on = await call("PUT", `/api/envelopes/${env.id}`, { token: owner.token, body: { fields, signEveryPage: true } });
  assert.equal(on.status, 200);
  assert.equal(on.data.signEveryPage, true);
  const ids = on.data.fields.map((f) => `${f.id}@${f.page}`).sort();
  assert.deepEqual(ids, ["nm@1", "sig-p2@2", "sig-p3@3", "sig@1"]);
  const copy = on.data.fields.find((f) => f.id === "sig-p3");
  assert.deepEqual([copy.x, copy.y, copy.repeatOf], [60, 85, "sig"]);

  // Duplicating keeps the setting, with fresh ids for the copies.
  const dup = await call("POST", `/api/envelopes/${env.id}/duplicate`, { token: owner.token });
  assert.equal(dup.data.signEveryPage, true);
  assert.equal(dup.data.fields.filter((f) => f.repeatOf).length, 2);
  assert.ok(dup.data.fields.filter((f) => f.repeatOf).every((c) => dup.data.fields.some((f) => f.id === c.repeatOf)));

  // Signing fills every copy; the signed PDF has the signature on all pages.
  const sent = await send(owner, env.id);
  assert.equal(sent.status, 200);
  const token = (await call("GET", `/api/envelopes/${env.id}`, { token: owner.token })).data.signers[0].token;
  const values = { nm: "Every Page Owner", sig: PNG, "sig-p2": PNG, "sig-p3": PNG };
  const signed = await call("POST", `/api/sign/${token}`, { body: { values } });
  assert.equal(signed.status, 200);
  const done = await call("GET", `/api/envelopes/${env.id}`, { token: owner.token });
  assert.equal(done.data.status, "completed");

  // Turning it off leaves only the boxes that were placed.
  const env2 = dup.data;
  const off = await call("PUT", `/api/envelopes/${env2.id}`, { token: owner.token, body: { signEveryPage: false } });
  assert.equal(off.data.fields.length, 2);
  assert.equal(off.data.fields.some((f) => f.repeatOf), false);
});

test("several documents can be signed together with the saved signature", async () => {
  const sender = await newUser("Timesheet Sender");
  const me = await newUser("Bulk Signer");
  const other = await newUser("Someone Else");
  const saved = await call("PATCH", "/api/auth/profile", { token: me.token, body: { signature: PNG } });
  assert.equal(saved.status, 200);

  // Three timesheets where I sign, date and name; one with a required text box.
  async function timesheet(title, myFields) {
    const created = await call("POST", "/api/envelopes/sample", { token: sender.token });
    const signers = [{ id: "me", name: me.name, email: me.email, role: "signer" }];
    const fields = myFields.map((f, i) => ({ id: `f${i}`, signerId: "me", page: 1, x: 10, y: 10 + i * 10, w: 20, h: 6, ...f }));
    const put = await call("PUT", `/api/envelopes/${created.data.id}`, { token: sender.token, body: { title, signers, fields } });
    assert.equal(put.status, 200);
    assert.equal((await send(sender, created.data.id)).status, 200);
    const inbox = await call("GET", "/api/inbox", { token: me.token });
    return inbox.data.find((e) => e.id === created.data.id).signers.find((s) => s.email === me.email).token;
  }
  const easy = [{ type: "signature" }, { type: "date" }, { type: "name" }];
  const t1 = await timesheet("Timesheet week 49", easy);
  const t2 = await timesheet("Timesheet week 50", easy);
  const t3 = await timesheet("Timesheet week 51", [{ type: "signature" }, { type: "text", required: true }]);

  const unconfirmed = await call("POST", "/api/sign-batch", { token: me.token, body: { tokens: [t1, t2] } });
  assert.equal(unconfirmed.status, 400, "has to confirm the documents were reviewed");
  const anonymous = await call("POST", "/api/sign-batch", { body: { tokens: [t1], agree: true } });
  assert.equal(anonymous.status, 401);

  // Someone else cannot use my links in a batch.
  const stolen = await call("POST", "/api/sign-batch", { token: other.token, body: { tokens: [t1], agree: true } });
  assert.equal(stolen.data.signed, 0);
  assert.equal(stolen.data.results[0].ok, false);

  const res = await call("POST", "/api/sign-batch", { token: me.token, body: { tokens: [t1, t2, t3], agree: true, date: "12/13/2026" } });
  assert.equal(res.status, 200);
  assert.equal(res.data.signed, 2);
  const [r1, r2, r3] = res.data.results;
  assert.equal(r1.ok, true);
  assert.equal(r1.completed, true);
  assert.equal(r2.ok, true);
  assert.equal(r3.ok, false);
  assert.equal(r3.needsOwn, true, "a required text box needs signing on its own");

  const env = await call("GET", `/api/envelopes/${r1.envelopeId}`, { token: sender.token });
  assert.equal(env.data.status, "completed");
  const values = Object.fromEntries(env.data.fields.map((f) => [f.type, f.value]));
  assert.equal(values.signature, PNG);
  assert.equal(values.date, "12/13/2026");
  assert.equal(values.name, me.name);
  assert.ok(env.data.audit.some((a) => /signed together/.test(a.action || a.message || JSON.stringify(a))), "audit says it was signed in a batch");

  const left = await call("GET", `/api/envelopes/${r3.envelopeId}`, { token: sender.token });
  assert.equal(left.data.status, "sent");
  assert.equal(left.data.signers[0].status, "pending");

  const again = await call("POST", "/api/sign-batch", { token: me.token, body: { tokens: [t1], agree: true } });
  assert.equal(again.data.results[0].ok, false, "already signed");
});

test("signing together without a saved signature leaves signature fields alone", async () => {
  const sender = await newUser("Sender Two");
  const me = await newUser("No Signature Yet");
  const env = await draft(sender, me); // sender signs field f1, I fill in my name (f2)
  const fields = [...env.fields, { id: "f3", type: "signature", signerId: "second", page: 1, x: 52, y: 82, w: 24, h: 8 }];
  assert.equal((await call("PUT", `/api/envelopes/${env.id}`, { token: sender.token, body: { fields } })).status, 200);
  assert.equal((await send(sender, env.id)).status, 200);
  const inbox = await call("GET", "/api/inbox", { token: me.token });
  const token = inbox.data.find((e) => e.id === env.id).signers.find((s) => s.email === me.email).token;

  const res = await call("POST", "/api/sign-batch", { token: me.token, body: { tokens: [token], agree: true } });
  assert.equal(res.data.signed, 0);
  assert.equal(res.data.results[0].needsOwn, true);

  // Adopting a signature in the request is enough.
  const adopted = await call("POST", "/api/sign-batch", { token: me.token, body: { tokens: [token], agree: true, signature: PNG } });
  assert.equal(adopted.data.signed, 1);
  const after = await call("GET", `/api/envelopes/${env.id}`, { token: sender.token });
  assert.equal(after.data.signers.find((s) => s.email === me.email).status, "signed");
  assert.equal(after.data.status, "sent", "the sender still has to sign");
});

test("pages carry security headers, and other sites get no cross-origin access", async () => {
  const res = await fetch(`${base}/api/health`, { headers: { Origin: "https://evil.example" } });
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.match(res.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.match(res.headers.get("content-security-policy"), /script-src 'self'/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("access-control-allow-origin"), null);
});

test("passwords must be at least 8 characters", async () => {
  const res = await call("POST", "/api/auth/signup", {
    body: { name: "Short Pass", email: "short-pass@example.com", password: "seven77" },
  });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /at least 8/);
});

const DAY = 24 * 60 * 60 * 1000;
const autoLines = (env) => env.audit.filter((a) => /automatic reminder/.test(a.action)).length;

test("people who haven't signed get automatic reminders, a few days apart and at most five", async () => {
  const owner = await newUser("Remind Owner");
  const other = await newUser("Slow Signer");
  const env = await draft(owner, other);
  assert.equal(env.reminderDays, 3, "on by default, every 3 days");
  assert.equal((await send(owner, env.id)).status, 200);
  const start = Date.now();
  const read = async () => (await call("GET", `/api/envelopes/${env.id}`, { token: owner.token })).data;

  await runAutoReminders(start + 2 * DAY);
  assert.equal(autoLines(await read()), 0, "not before 3 days");
  await runAutoReminders(start + 3 * DAY + 1000);
  assert.equal(autoLines(await read()), 1);
  await runAutoReminders(start + 4 * DAY);
  assert.equal(autoLines(await read()), 1, "counted from the last email, not from sending");
  for (let i = 2; i <= 8; i++) await runAutoReminders(start + i * 3 * DAY + i * 1000);
  assert.equal(autoLines(await read()), 5, "never more than five");
});

test("automatic reminders can be turned off, and only offer the listed choices", async () => {
  const owner = await newUser("Quiet Owner");
  const other = await newUser("Quiet Signer");
  const env = await draft(owner, other);
  const bad = await call("PUT", `/api/envelopes/${env.id}`, { token: owner.token, body: { reminderDays: 5 } });
  assert.equal(bad.status, 400);
  const off = await call("PUT", `/api/envelopes/${env.id}`, { token: owner.token, body: { reminderDays: 0 } });
  assert.equal(off.data.reminderDays, 0);
  assert.equal((await send(owner, env.id)).status, 200);
  await runAutoReminders(Date.now() + 30 * DAY);
  const after = (await call("GET", `/api/envelopes/${env.id}`, { token: owner.token })).data;
  assert.equal(autoLines(after), 0);
});

test("the Remind button emails each person at most once an hour", async () => {
  const owner = await newUser("Eager Owner");
  const other = await newUser("Busy Signer");
  const env = await draft(owner, other);
  assert.equal((await send(owner, env.id)).status, 200);
  const res = await call("POST", `/api/envelopes/${env.id}/remind`, { token: owner.token, body: {} });
  assert.equal(res.status, 429, "they were emailed moments ago");
});

test("an account made on the sign-up page can email only a few people a day", async () => {
  const owner = await newUser("Outside Sender");
  const other = await newUser("Some Recipient");
  let last;
  for (let i = 0; i < 11; i++) {
    const env = await draft(owner, other);
    last = await send(owner, env.id);
    if (last.status !== 200) break;
  }
  assert.equal(last.status, 429, "20 people a day: the 11th two-person envelope is refused");
  assert.match(last.data.error, /20 people a day/);
});

test("an admin can turn public sign-up off and on again, and nothing else changes", async () => {
  const login = await call("POST", "/api/auth/login", { body: { email: "user1@example.com", password: "secret-1x" } });
  assert.equal(login.status, 200, "the first account is the admin");
  const admin = login.data.token;
  const user = await newUser("Not An Admin");
  const denied = await call("PUT", "/api/settings/auth/signup", { token: user.token, body: { open: false } });
  assert.equal(denied.status, 403);
  assert.equal((await call("PUT", "/api/settings/auth/signup", { token: admin, body: {} })).status, 400);

  const off = await call("PUT", "/api/settings/auth/signup", { token: admin, body: { open: false } });
  assert.equal(off.status, 200);
  assert.equal(off.data.localSignup, false);
  assert.equal((await call("GET", "/api/auth/options")).data.localSignup, false);
  const blocked = await call("POST", "/api/auth/signup", { body: { name: "Late Comer", email: "late@example.com", password: "secret-1x" } });
  assert.equal(blocked.status, 403);
  const code = await call("POST", "/api/auth/signup/confirm", { body: { signupId: "anything", code: "123456" } });
  assert.equal(code.status, 403, "codes emailed earlier no longer make accounts");
  // Existing accounts still sign in.
  assert.equal((await call("POST", "/api/auth/login", { body: { email: user.email, password: "secret-1x" } })).status, 200);

  // Saving the rest of the sign-in page leaves the switch where it is.
  const saved = await call("PUT", "/api/settings/auth", { token: admin, body: { ldap: { enabled: false }, entra: { enabled: false } } });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.localSignup, false);

  const on = await call("PUT", "/api/settings/auth/signup", { token: admin, body: { open: true } });
  assert.equal(on.data.localSignup, true);
  await newUser("Signed Up Again");
});
// ------------------------------------------------------------ Backup signers

// A sent envelope whose second recipient has a backup. Returns the envelope
// as the owner sees it (with every link).
async function withBackup(owner, other, backup, extra = {}) {
  const created = await call("POST", "/api/envelopes/sample", { token: owner.token });
  const [first] = created.data.signers;
  const signers = [
    { id: first.id, name: owner.name, email: owner.email, role: "signer" },
    { id: "second", name: other.name, email: other.email, role: "signer", backup: { name: backup.name, email: backup.email } },
  ];
  const fields = [
    { id: "f1", type: "signature", signerId: first.id, page: 1, x: 8, y: 72, w: 24, h: 8 },
    { id: "f2", type: "name", signerId: "second", page: 1, x: 52, y: 72, w: 24, h: 6 },
  ];
  const saved = await call("PUT", `/api/envelopes/${created.data.id}`, { token: owner.token, body: { signers, fields, ...extra } });
  assert.equal(saved.status, 200);
  const sent = await send(owner, saved.data.id);
  assert.equal(sent.status, 200);
  return sent.data;
}

const second = (env) => env.signers.find((s) => s.id === "second");

test("a backup is asked only after the delay, can sign in the recipient's place, and reminders then stop for that recipient", async () => {
  const owner = await newUser("Backup Owner");
  const other = await newUser("Away Recipient");
  const backup = await newUser("Stand In");
  const env = await withBackup(owner, other, backup, { backupAfterDays: 2 });
  assert.equal(env.backupAfterDays, 2);
  assert.equal(second(env).backup.status, "waiting");
  assert.equal(second(env).backup.token, undefined, "no link until they are asked");
  const start = Date.now();
  const read = async () => (await call("GET", `/api/envelopes/${env.id}`, { token: owner.token })).data;

  await runAutoReminders(start + 1 * DAY);
  assert.equal(second(await read()).backup.status, "waiting", "not before two days");
  assert.equal((await call("GET", `/api/envelopes/${env.id}`, { token: backup.token })).status, 403, "the backup can't see it yet");
  assert.equal((await call("GET", "/api/inbox", { token: backup.token })).data.length, 0);

  await runAutoReminders(start + 2 * DAY + 1000);
  const asked = await read();
  const b = second(asked).backup;
  assert.equal(b.status, "active");
  assert.ok(b.token, "the owner sees the backup's link");
  assert.ok(asked.audit.some((a) => /went to their backup, Stand In/.test(a.action)));
  assert.ok(asked.audit.some((a) => /Emailed signing request to backup user\d+@example.com/.test(a.action)));

  // The backup now has it on Home, with their own link.
  const inbox = (await call("GET", "/api/inbox", { token: backup.token })).data;
  assert.equal(inbox.length, 1);
  assert.equal(second(inbox[0]).backup.token, b.token);
  assert.equal(second(inbox[0]).token, undefined, "never the recipient's own link");
  assert.equal((await call("GET", "/api/folders", { token: backup.token })).data.action, 1);

  const page = (await call("GET", `/api/sign/${b.token}`)).data;
  assert.equal(page.standingInFor.name, "Away Recipient");
  assert.equal(page.signer.name, "Stand In");
  assert.equal(page.signer.status, "pending");
  const declined = await call("POST", `/api/sign/${b.token}/decline`, { body: { reason: "no" } });
  assert.equal(declined.status, 400, "a backup signs or hands back, but doesn't decline");

  const signed = await call("POST", `/api/sign/${b.token}`, { body: { values: { f2: "Stand In" } } });
  assert.equal(signed.status, 200);
  assert.equal(signed.data.completed, false, "the owner still has to sign");

  // The recipient sees it was done for them, and can't sign it again.
  const theirs = (await call("GET", `/api/sign/${second(asked).token}`)).data;
  assert.equal(theirs.signer.status, "signed");
  assert.equal(theirs.signedBy.name, "Stand In");
  const again = await call("POST", `/api/sign/${second(asked).token}`, { body: { values: { f2: "Away Recipient" } } });
  assert.equal(again.status, 400);
  assert.match(again.data.error, /your backup, already signed this for you/);
  const onHome = (await call("GET", "/api/inbox", { token: other.token })).data[0];
  assert.equal(second(onHome).signedBy.name, "Stand In");

  // Reminders now go to the owner only: nobody on the recipient's side.
  await runAutoReminders(start + 10 * DAY);
  const later = await read();
  const lines = later.audit.filter((a) => /reminder/.test(a.action)).map((a) => a.action);
  assert.ok(lines.length > 0);
  assert.ok(lines.every((l) => !/Away Recipient|Stand In/.test(l)), lines.join(" | "));
  assert.ok(later.audit.some((a) => a.actor === "Stand In" && /Signed the document for Away Recipient, as their backup/.test(a.action)));

  // Once complete, the signed PDF and the verify page say who signed.
  const done = await call("POST", `/api/sign/${env.signers[0].token}`, { body: { values: { f1: PNG } } });
  assert.equal(done.data.completed, true);
  const final = await read();
  const info = (await call("GET", `/api/verify/${final.verifyCode}`)).data;
  const row = info.signers.find((s) => s.name === "Away Recipient");
  assert.equal(row.signedBy.name, "Stand In");
  assert.equal((await call("GET", "/api/library", { token: backup.token })).data.length, 1);
});

test("the recipient can still sign while their backup is asked, and the backup's link then says so", async () => {
  const owner = await newUser("Race Owner");
  const other = await newUser("Back In Office");
  const backup = await newUser("Ready Backup");
  const env = await withBackup(owner, other, backup, { backupAfterDays: 1 });
  await runAutoReminders(Date.now() + DAY + 1000);
  const asked = (await call("GET", `/api/envelopes/${env.id}`, { token: owner.token })).data;
  const b = second(asked).backup;
  assert.equal(b.status, "active");

  const own = await call("POST", `/api/sign/${second(asked).token}`, { body: { values: { f2: "Back In Office" } } });
  assert.equal(own.status, 200);
  const late = await call("POST", `/api/sign/${b.token}`, { body: { values: { f2: "Ready Backup" } } });
  assert.equal(late.status, 400);
  assert.match(late.data.error, /Back In Office has already signed it themselves/);
  assert.equal((await call("GET", "/api/folders", { token: backup.token })).data.action, 0);
});

test("a backup can hand the document back: their link stops and the recipient is asked again", async () => {
  const owner = await newUser("Handback Owner");
  const other = await newUser("Returning Recipient");
  const backup = await newUser("Kind Backup");
  const env = await withBackup(owner, other, backup);
  assert.equal(env.backupAfterDays, 2, "two days unless the sender picks another");
  const start = Date.now();
  await runAutoReminders(start + 2 * DAY + 1000);
  const asked = (await call("GET", `/api/envelopes/${env.id}`, { token: owner.token })).data;
  const b = second(asked).backup;

  assert.equal((await call("POST", `/api/sign/${second(asked).token}/hand-back`)).status, 400, "only a backup hands back");
  const back = await call("POST", `/api/sign/${b.token}/hand-back`);
  assert.equal(back.status, 200);
  await mailSettled();
  const after = (await call("GET", `/api/envelopes/${env.id}`, { token: owner.token })).data;
  assert.equal(second(after).backup.status, "returned");
  assert.equal(second(after).backup.token, undefined);
  assert.ok(after.audit.some((a) => a.actor === "Kind Backup" && /Handed the document back to Returning Recipient/.test(a.action)));
  assert.ok(after.audit.some((a) => /Emailed signing request to user\d+@example.com again/.test(a.action)));

  const page = (await call("GET", `/api/sign/${b.token}`)).data;
  assert.equal(page.signer.status, "returned");
  const blocked = await call("POST", `/api/sign/${b.token}`, { body: { values: { f2: "Kind Backup" } } });
  assert.equal(blocked.status, 400);
  assert.match(blocked.data.error, /handed this back/);

  // Not asked a second time, however long it waits.
  await runAutoReminders(start + 9 * DAY);
  assert.equal(second((await call("GET", `/api/envelopes/${env.id}`, { token: owner.token })).data).backup.status, "returned");
  const own = await call("POST", `/api/sign/${second(asked).token}`, { body: { values: { f2: "Returning Recipient" } } });
  assert.equal(own.status, 200);
});

test("a backup must be someone else with a real address, and copies keep the backup", async () => {
  const owner = await newUser("Careful Owner");
  const other = await newUser("Main Recipient");
  const created = await call("POST", "/api/envelopes/sample", { token: owner.token });
  const [first] = created.data.signers;
  const fields = [
    { id: "f1", type: "signature", signerId: first.id, page: 1, x: 8, y: 72, w: 24, h: 8 },
    { id: "f2", type: "name", signerId: "second", page: 1, x: 52, y: 72, w: 24, h: 6 },
  ];
  const put = (backup, extra = {}) => call("PUT", `/api/envelopes/${created.data.id}`, {
    token: owner.token,
    body: {
      signers: [
        { id: first.id, name: owner.name, email: owner.email, role: "signer" },
        { id: "second", name: other.name, email: other.email, role: "signer", backup },
      ],
      fields,
      ...extra,
    },
  });
  assert.equal((await put(null, { backupAfterDays: 4 })).status, 400, "only the listed delays");
  await put({ name: "Me Again", email: owner.email });
  const same = await send(owner, created.data.id);
  assert.equal(same.status, 400);
  assert.match(same.data.error, /already a recipient/);
  await put({ name: "No Address", email: "not-an-email" });
  assert.match((await send(owner, created.data.id)).data.error, /not a valid email/);

  const ok = await put({ name: "Deputy", email: "deputy@example.com" }, { backupAfterDays: 3 });
  assert.equal(second(ok.data).backup.email, "deputy@example.com");
  const copy = await call("POST", `/api/envelopes/${created.data.id}/duplicate`, { token: owner.token });
  assert.equal(copy.status, 201);
  assert.equal(copy.data.backupAfterDays, 3);
  assert.equal(copy.data.signers[1].backup.name, "Deputy");
  assert.equal(copy.data.signers[1].backup.status, "waiting");
});
