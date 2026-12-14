// Document verification: the code and QR seal on completed documents, the
// public check, and copy requests with an emailed code. Mail goes to a fake
// SMTP server so the codes can be read back.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { SMTPServer } = require("smtp-server");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "docysign-verify-"));
process.env.DOCYSIGN_DATA_DIR = path.join(tmp, "data");
process.env.DOCYSIGN_UPLOADS_DIR = path.join(tmp, "uploads");
delete process.env.APP_URL;
delete process.env.SMTP_USER;

const received = [];
const mail = new SMTPServer({
  disabledCommands: ["STARTTLS"],
  authOptional: true,
  onData(stream, session, cb) {
    let raw = "";
    stream.on("data", (d) => { raw += d; });
    stream.on("end", () => {
      received.push({ raw, to: session.envelope.rcptTo.map((r) => r.address) });
      cb();
    });
  },
});

let server;
let base;
const { app } = (() => {
  process.env.SMTP_HOST = "127.0.0.1";
  process.env.SMTP_NO_AUTH = "true";
  process.env.SMTP_FROM = "docs@example.com";
  return require("../server");
})();
const { normalizeCode, maskEmail } = require("../verify");

test.before(async () => {
  await new Promise((resolve) => mail.listen(0, "127.0.0.1", resolve));
  process.env.SMTP_PORT = String(mail.server.address().port);
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server.close();
  mail.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(method, url, { token, body, from } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      // Visitors' addresses come through the proxy, as they do behind Cloudflare.
      ...(from ? { "X-Forwarded-For": from } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get("content-type") || "";
  const data = type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, data };
}

let counter = 0;
async function newUser(name) {
  counter += 1;
  const email = `person${counter}@example.com`;
  // Each from its own address, so sign-up limits don't get in the way.
  const from = `198.51.100.${counter}`;
  let res = await call("POST", "/api/auth/signup", { body: { name, email, password: "secret-1x" }, from });
  if (res.status === 202) {
    // Email is set up here, so the address is confirmed with an emailed code.
    res = await call("POST", "/api/auth/signup/confirm", { body: { signupId: res.data.signupId, code: signupCodeFor(email) }, from });
  }
  assert.equal(res.status, 201);
  const user = { token: res.data.token, email, name };
  if (!admin) admin = user; // the first account is the admin
  return user;
}
let admin = null;

// A one-signer document, sent and signed by its owner.
async function completed(owner, extra = {}) {
  const created = await call("POST", "/api/envelopes/sample", { token: owner.token });
  const [first] = created.data.signers;
  const saved = await call("PUT", `/api/envelopes/${created.data.id}`, {
    token: owner.token,
    body: {
      signers: [{ id: first.id, name: owner.name, email: owner.email, role: "signer" }],
      fields: [{ id: "n1", type: "name", signerId: first.id, page: 1, x: 8, y: 72, w: 24, h: 6 }],
      ...extra,
    },
  });
  assert.equal(saved.status, 200);
  const sent = await call("POST", `/api/envelopes/${created.data.id}/send`, { token: owner.token, body: {} });
  assert.equal(sent.status, 200);
  const token = sent.data.signers[0].token;
  const signed = await call("POST", `/api/sign/${token}`, { token: owner.token, body: { values: { n1: owner.name } } });
  assert.equal(signed.status, 200);
  assert.equal(signed.data.completed, true);
  const env = await call("GET", `/api/envelopes/${created.data.id}`, { token: owner.token });
  return env.data;
}

function lastCodeFor(email) {
  const msg = [...received].reverse().find((m) => m.to.includes(email) && /confirmation code is \d{6}/.test(m.raw));
  return msg && msg.raw.match(/confirmation code is (\d{6})/)[1];
}

function signupCodeFor(email) {
  const msg = [...received].reverse().find((m) => m.to.includes(email) && /DocySign code is \d{6}/.test(m.raw));
  return msg && msg.raw.match(/DocySign code is (\d{6})/)[1];
}

test("a new account must confirm its email before it can see documents sent to it", async () => {
  const owner = admin || (await newUser("First Admin"));
  // The account someone tries to take over has a document waiting.
  const created = await call("POST", "/api/envelopes/sample", { token: owner.token });
  const [first] = created.data.signers;
  await call("PUT", `/api/envelopes/${created.data.id}`, {
    token: owner.token,
    body: {
      signers: [{ id: first.id, name: "Real Person", email: "real.person@example.com", role: "signer" }],
      fields: [{ id: "s1", type: "name", signerId: first.id, page: 1, x: 8, y: 72, w: 24, h: 6 }],
    },
  });
  assert.equal((await call("POST", `/api/envelopes/${created.data.id}/send`, { token: owner.token, body: {} })).status, 200);

  const from = "203.0.113.7";
  const start = await call("POST", "/api/auth/signup", {
    body: { name: "Not Them", email: "Real.Person@example.com", password: "long-enough-1" },
    from,
  });
  assert.equal(start.status, 202, "no account and no session until the code is typed");
  assert.equal(start.data.token, undefined);
  assert.equal((await call("POST", "/api/auth/login", { body: { email: "real.person@example.com", password: "long-enough-1" }, from })).status, 401);

  const code = signupCodeFor("real.person@example.com");
  assert.match(code, /^\d{6}$/, "the code goes to the address being claimed");
  const wrong = await call("POST", "/api/auth/signup/confirm", { body: { signupId: start.data.signupId, code: code === "000000" ? "111111" : "000000" }, from });
  assert.equal(wrong.status, 400);
  for (let i = 0; i < 4; i++) {
    await call("POST", "/api/auth/signup/confirm", { body: { signupId: start.data.signupId, code: "999999" === code ? "888888" : "999999" }, from });
  }
  const late = await call("POST", "/api/auth/signup/confirm", { body: { signupId: start.data.signupId, code }, from });
  assert.equal(late.status, 400, "five wrong codes end the attempt");
  assert.match(late.data.error, /start again/i);

  // The real owner of the address gets in with the code from their inbox.
  const again = await call("POST", "/api/auth/signup", {
    body: { name: "Real Person", email: "real.person@example.com", password: "long-enough-1" },
    from,
  });
  assert.equal(again.status, 202);
  const done = await call("POST", "/api/auth/signup/confirm", {
    body: { signupId: again.data.signupId, code: signupCodeFor("real.person@example.com") },
    from,
  });
  assert.equal(done.status, 201);
  const inbox = await call("GET", "/api/inbox", { token: done.data.token });
  assert.equal(inbox.data.length, 1);
});

test("sign-up doesn't reveal which addresses already have an account", async () => {
  const taken = await newUser("Already Here");
  const from = "203.0.113.9";
  const res = await call("POST", "/api/auth/signup", {
    body: { name: "Curious Stranger", email: taken.email, password: "long-enough-1" },
    from,
  });
  assert.equal(res.status, 202, "answers just like a new address");
  // Only whoever reads that inbox learns the account exists.
  const done = await call("POST", "/api/auth/signup/confirm", {
    body: { signupId: res.data.signupId, code: signupCodeFor(taken.email) },
    from,
  });
  assert.equal(done.status, 400);
  assert.match(done.data.error, /already exists/);
});

test("a signer who signs up from their signing link needs no code", async () => {
  const owner = admin || (await newUser("First Admin"));
  const created = await call("POST", "/api/envelopes/sample", { token: owner.token });
  const [first] = created.data.signers;
  await call("PUT", `/api/envelopes/${created.data.id}`, {
    token: owner.token,
    body: {
      signers: [{ id: first.id, name: "Link Holder", email: "link.holder@example.com", role: "signer" }],
      fields: [{ id: "s1", type: "name", signerId: first.id, page: 1, x: 8, y: 72, w: 24, h: 6 }],
    },
  });
  const sent = await call("POST", `/api/envelopes/${created.data.id}/send`, { token: owner.token, body: {} });
  const signToken = sent.data.signers[0].token;

  // Someone else's link proves nothing about this address.
  const other = await call("POST", "/api/auth/signup", {
    body: { name: "Other", email: "other.person@example.com", password: "long-enough-1", signToken },
    from: "203.0.113.8",
  });
  assert.equal(other.status, 202);

  const res = await call("POST", "/api/auth/signup", {
    body: { name: "Link Holder", email: "link.holder@example.com", password: "long-enough-1", signToken },
    from: "203.0.113.8",
  });
  assert.equal(res.status, 201);
  assert.ok(res.data.token);
});

test("codes are read however they are typed, emails are masked", () => {
  assert.equal(normalizeCode("ds-7k4p 92xm-qh3t"), "DS-7K4P-92XM-QH3T");
  assert.equal(normalizeCode("7K4P92XMQH3T"), "DS-7K4P-92XM-QH3T");
  assert.equal(normalizeCode("DS-7K4P-92XM"), "");
  assert.equal(normalizeCode("DS-0000-0000-0000"), "", "no 0 in the alphabet");
  assert.equal(maskEmail("khalid@labnet.local"), "kh***@labnet.local");
});

test("a completed document gets a verification code, and anyone can check it", async () => {
  const owner = await newUser("Sara Owner");
  const env = await completed(owner);
  assert.match(env.verifyCode, /^DS-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(env.verifyCopies, "manual", "copies need the sender's approval unless they choose otherwise");

  const info = await call("GET", `/api/verify/${env.verifyCode.toLowerCase()}`);
  assert.equal(info.status, 200);
  assert.equal(info.data.title, env.title);
  assert.equal(info.data.status, "completed");
  assert.equal(info.data.signers[0].email, maskEmail(owner.email), "email addresses are never shown in full");
  assert.equal(info.data.signers[0].via, "local", "signed while signed in to their DocySign account");
  assert.equal(JSON.stringify(info.data).includes(owner.email), false);

  const pdf = await call("GET", `/api/envelopes/${env.id}/download`, { token: owner.token });
  assert.equal(pdf.status, 200);
  const hash = crypto.createHash("sha256").update(pdf.data).digest("hex");
  assert.equal(info.data.fingerprint, hash, "the fingerprint is of the signed PDF people receive");

  const same = await call("POST", `/api/verify/${env.verifyCode}/check`, { body: { sha256: hash } });
  assert.equal(same.data.match, true);
  const changed = await call("POST", `/api/verify/${env.verifyCode}/check`, { body: { sha256: "0".repeat(64) } });
  assert.equal(changed.data.match, false);

  const form = new FormData();
  form.append("file", new Blob([Buffer.concat([pdf.data, Buffer.from(" ")])]), "copy.pdf");
  const uploaded = await (await fetch(`${base}/api/verify/${env.verifyCode}/check`, { method: "POST", body: form })).json();
  assert.equal(uploaded.match, false, "one extra byte is a different document");

  assert.equal((await call("GET", "/api/verify/DS-2222-2222-2222")).status, 404);
});

test("manual copies: the requester confirms their email, then the sender approves", async () => {
  const owner = await newUser("Manual Owner");
  const env = await completed(owner);

  const bad = await call("POST", `/api/verify/${env.verifyCode}/requests`, { body: { name: "A", email: "nope" } });
  assert.equal(bad.status, 400);

  const asked = await call("POST", `/api/verify/${env.verifyCode}/requests`, {
    body: { name: "Rami Auditor", email: "rami@audit.example", company: "Audit Co", reason: "Due diligence" },
  });
  assert.equal(asked.status, 201);
  const code = lastCodeFor("rami@audit.example");
  assert.ok(code, "the 6-digit code was emailed");

  const before = await call("GET", `/api/envelopes/${env.id}/verification`, { token: owner.token });
  assert.equal(before.data.requests.length, 0, "unconfirmed requests don't bother the sender");

  const wrong = await call("POST", `/api/verify/${env.verifyCode}/requests/${asked.data.requestId}/confirm`, {
    body: { code: code === "000000" ? "111111" : "000000" },
  });
  assert.equal(wrong.status, 400);

  const ok = await call("POST", `/api/verify/${env.verifyCode}/requests/${asked.data.requestId}/confirm`, { body: { code } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.status, "pending");
  assert.equal(ok.data.download, undefined);

  const again = await call("POST", `/api/verify/${env.verifyCode}/requests/${asked.data.requestId}/confirm`, { body: { code } });
  assert.equal(again.status, 400, "a code works once");

  const list = await call("GET", `/api/envelopes/${env.id}/verification`, { token: owner.token });
  assert.equal(list.data.requests.length, 1);
  assert.equal(list.data.requests[0].company, "Audit Co");
  assert.equal(list.data.requests[0].status, "pending");

  const stranger = await newUser("Not The Owner");
  const denied = await call("POST", `/api/envelopes/${env.id}/verification/requests/${list.data.requests[0].id}/approve`, { token: stranger.token });
  assert.equal(denied.status, 403);

  const mailsBefore = received.length;
  const approved = await call("POST", `/api/envelopes/${env.id}/verification/requests/${list.data.requests[0].id}/approve`, { token: owner.token });
  assert.equal(approved.status, 200);
  assert.equal(approved.data.emailed, true);
  const copy = received.slice(mailsBefore).find((m) => m.to.includes("rami@audit.example"));
  assert.ok(copy, "the requester got the verified copy");
  assert.match(copy.raw, /application\/pdf/);

  const after = await call("GET", `/api/envelopes/${env.id}`, { token: owner.token });
  const trail = after.data.audit.map((a) => a.action).join("\n");
  assert.match(trail, /Asked for a verified copy \(Audit Co\)\. Reason: Due diligence/);
  assert.match(trail, /Approved and sent a verified copy to Rami Auditor/);
});

test("automatic copies go out as soon as the email is confirmed", async () => {
  const owner = await newUser("Auto Owner");
  const env = await completed(owner, { verifyCopies: "auto" });
  assert.equal(env.verifyCopies, "auto");

  const asked = await call("POST", `/api/verify/${env.verifyCode}/requests`, { body: { name: "Lina Bank", email: "lina@bank.example" } });
  const ok = await call("POST", `/api/verify/${env.verifyCode}/requests/${asked.data.requestId}/confirm`, {
    body: { code: lastCodeFor("lina@bank.example") },
  });
  assert.equal(ok.data.status, "approved");
  assert.equal(ok.data.emailed, true);

  const link = new URL(ok.data.download);
  const file = await call("GET", link.pathname);
  assert.equal(file.status, 200);
  assert.equal(file.data.subarray(0, 5).toString(), "%PDF-");
  assert.equal((await call("GET", `/api/verify/download/${"a".repeat(48)}`)).status, 404);
});

test("the sender can stop sharing copies at any time", async () => {
  const owner = await newUser("Private Owner");
  const env = await completed(owner);
  const set = await call("PUT", `/api/envelopes/${env.id}/verification`, { token: owner.token, body: { copies: "none" } });
  assert.equal(set.status, 200);

  const info = await call("GET", `/api/verify/${env.verifyCode}`);
  assert.equal(info.data.copies, "none");
  const asked = await call("POST", `/api/verify/${env.verifyCode}/requests`, { body: { name: "Someone Else", email: "x@y.example" } });
  assert.equal(asked.status, 403);
  assert.equal((await call("PUT", `/api/envelopes/${env.id}/verification`, { token: owner.token, body: { copies: "maybe" } })).status, 400);
});

test("QR codes and copy links use the public verification address when one is set", async () => {
  const owner = await newUser("Public Owner");
  const notAdmin = await call("PUT", "/api/settings/site", { token: owner.token, body: { verifyUrl: "https://x.example.com" } });
  assert.equal(notAdmin.status, 403);

  const bad = await call("PUT", "/api/settings/site", { token: admin.token, body: { verifyUrl: "https://docysign.mydomain.com/verify" } });
  assert.equal(bad.status, 400, "only the address, without a path");

  const set = await call("PUT", "/api/settings/site", { token: admin.token, body: { verifyUrl: "docysign.mydomain.com" } });
  assert.equal(set.status, 200);
  assert.equal(set.data.verifyUrl, "https://docysign.mydomain.com");
  assert.equal(set.data.appUrl, "", "the site address is left alone");

  const env = await completed(owner, { verifyCopies: "auto" });
  const info = await call("GET", `/api/envelopes/${env.id}/verification`, { token: owner.token });
  assert.equal(info.data.url, `https://docysign.mydomain.com/verify/${env.verifyCode}`);

  const asked = await call("POST", `/api/verify/${env.verifyCode}/requests`, { body: { name: "Outside Person", email: "out@side.example" } });
  const ok = await call("POST", `/api/verify/${env.verifyCode}/requests/${asked.data.requestId}/confirm`, {
    body: { code: lastCodeFor("out@side.example") },
  });
  assert.ok(ok.data.download.startsWith("https://docysign.mydomain.com/api/verify/download/"), ok.data.download);

  const cleared = await call("PUT", "/api/settings/site", { token: admin.token, body: { verifyUrl: "" } });
  assert.equal(cleared.data.verifyUrl, "");
});

const OUTSIDE = "203.0.113.7";

test("each approved copy is stamped for its requester, recognised when checked, and can be sent again", async () => {
  const owner = await newUser("Stamp Owner");
  const env = await completed(owner, { verifyCopies: "auto" });
  const original = await call("GET", `/api/envelopes/${env.id}/download`, { token: owner.token });

  const asked = await call("POST", `/api/verify/${env.verifyCode}/requests`, { from: OUTSIDE, body: { name: "Atif Rameez", email: "atif@outside.example" } });
  const ok = await call("POST", `/api/verify/${env.verifyCode}/requests/${asked.data.requestId}/confirm`, {
    from: OUTSIDE,
    body: { code: lastCodeFor("atif@outside.example") },
  });
  assert.equal(ok.data.status, "approved");
  const first = await call("GET", new URL(ok.data.download).pathname);
  assert.equal(first.status, 200);
  assert.notDeepEqual(first.data, original.data, "the requester gets a stamped copy, not the original");

  const hash = crypto.createHash("sha256").update(first.data).digest("hex");
  const checked = await call("POST", `/api/verify/${env.verifyCode}/check`, { body: { sha256: hash } });
  assert.equal(checked.data.match, true);
  assert.equal(checked.data.kind, "copy");
  assert.equal(checked.data.issuedTo, "Atif Rameez");
  assert.match(checked.data.ref, /^VC-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const orig = await call("POST", `/api/verify/${env.verifyCode}/check`, {
    body: { sha256: crypto.createHash("sha256").update(original.data).digest("hex") },
  });
  assert.equal(orig.data.kind, "original");

  // Send it again: same answer for a stranger, a new link for the requester.
  const before = received.length;
  const stranger = await call("POST", `/api/verify/${env.verifyCode}/resend`, { from: OUTSIDE, body: { email: "nobody@else.example" } });
  const mine = await call("POST", `/api/verify/${env.verifyCode}/resend`, { from: OUTSIDE, body: { email: "ATIF@outside.example" } });
  assert.equal(stranger.status, 200);
  assert.equal(mine.status, 200);
  assert.equal(stranger.data.message.replace("nobody@else.example", "x"), mine.data.message.replace("atif@outside.example", "x"),
    "the answer doesn't reveal who asked for a copy");
  const again = received.slice(before);
  assert.equal(again.length, 1);
  assert.deepEqual(again[0].to, ["atif@outside.example"]);
  assert.match(again[0].raw, /application\/pdf/);

  assert.equal((await call("GET", new URL(ok.data.download).pathname)).status, 404, "the old link stops working");
  const panel = await call("GET", `/api/envelopes/${env.id}/verification`, { token: owner.token });
  assert.equal(panel.data.requests[0].resends, 1);
  assert.equal(panel.data.requests[0].ref, checked.data.ref);
});
