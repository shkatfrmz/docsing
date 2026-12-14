// Tests for signing in through a company directory, against local stand-ins
// for an LDAP server (Active Directory) and Microsoft Entra ID.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const ldap = require("ldapjs");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "docysign-dir-"));
process.env.DOCYSIGN_DATA_DIR = path.join(tmp, "data");
process.env.DOCYSIGN_UPLOADS_DIR = path.join(tmp, "uploads");
for (const key of Object.keys(process.env)) {
  if (/^(LDAP_|ENTRA_|APP_URL$|ALLOW_SIGNUP$)/.test(key)) delete process.env[key];
}

const { app } = require("../server");

const BASE = "dc=corp,dc=example";
const STAFF = `cn=DocySign Users,ou=groups,${BASE}`;
const ADMINS = `cn=DocySign Admins,ou=groups,${BASE}`;
const PEOPLE = {
  [`cn=Huda Admin,ou=people,${BASE}`]: {
    password: "huda-pass",
    attrs: { sAMAccountName: "huda", userPrincipalName: "huda@corp.example", mail: "Huda@Corp.Example", displayName: "Huda Admin", memberOf: [STAFF, ADMINS] },
  },
  [`cn=Omar Staff,ou=people,${BASE}`]: {
    password: "omar-pass",
    attrs: { sAMAccountName: "omar", userPrincipalName: "omar@corp.example", mail: "omar@corp.example", displayName: "Omar Staff", memberOf: [STAFF] },
  },
  [`cn=Nora Outsider,ou=people,${BASE}`]: {
    password: "nora-pass",
    attrs: { sAMAccountName: "nora", userPrincipalName: "nora@corp.example", mail: "nora@corp.example", displayName: "Nora Outsider", memberOf: [] },
  },
  [`cn=Omar Old,ou=people,${BASE}`]: {
    password: "x",
    attrs: { sAMAccountName: "omarold", mail: "omar.old@corp.example", displayName: "Omar Old", userAccountControl: "514", memberOf: [] },
  },
  [`cn=Omar Printer,ou=people,${BASE}`]: {
    password: "x",
    attrs: { sAMAccountName: "printer", displayName: "Omar Printer", memberOf: [] },
  },
};
for (const person of Object.values(PEOPLE)) {
  person.attrs.objectClass = ["top", "person", "user"];
  person.attrs.title = person.attrs.displayName === "Omar Staff" ? "Accountant" : undefined;
  if (!person.attrs.title) delete person.attrs.title;
}
// This stand-in cannot evaluate Active Directory's bitwise rule, so it is
// taken out of the filter and checked here instead.
const DISABLED_RULE = /\(!\(userAccountControl:1\.2\.840\.113556\.1\.4\.803:=2\)\)/i;
function personMatches(filter, attrs) {
  const text = filter.toString();
  if (!DISABLED_RULE.test(text)) return filter.matches(attrs);
  if (Number(attrs.userAccountControl || 0) & 2) return false;
  return ldap.parseFilter(text.replace(DISABLED_RULE, "")).matches(attrs);
}

let api;
let base;
let ldapServer;
let ldapUrl;
let ms;
let graphAllowed = true;
const graphRequests = [];
const GRAPH_PEOPLE = [
  { displayName: "Layla Cloud", mail: "Layla@Corp.Example", userPrincipalName: "layla@corp.example", jobTitle: "Lawyer", department: "Legal" },
  { displayName: "Omar Staff", mail: "omar@corp.example", userPrincipalName: "omar@corp.example", jobTitle: null, department: "Finance" },
  { displayName: "Guest Person", mail: null, userPrincipalName: "guest_x.com#EXT#@corp.onmicrosoft.com" },
];
function graphUsers(req, res) {
  const url = new URL(req.url, "http://x");
  graphRequests.push({ auth: req.headers.authorization, consistency: req.headers.consistencylevel, params: Object.fromEntries(url.searchParams) });
  if (!graphAllowed) {
    res.statusCode = 403;
    return res.end(JSON.stringify({ error: { code: "Authorization_RequestDenied", message: "Insufficient privileges" } }));
  }
  const search = url.searchParams.get("$search") || "";
  const q = (search.match(/displayName:([^"]*)"/) || [])[1] || "";
  const value = GRAPH_PEOPLE.filter((u) => !q || u.displayName.toLowerCase().split(" ").some((w) => w.startsWith(q.toLowerCase())));
  res.end(JSON.stringify({ value }));
}
let msClaims = {};
const binds = [];

function norm(dn) {
  return String(dn).replace(/\s*,\s*/g, ",").toLowerCase();
}

test.before(async () => {
  api = app.listen(0, "127.0.0.1");
  await new Promise((r) => api.once("listening", r));
  base = `http://127.0.0.1:${api.address().port}`;

  ldapServer = ldap.createServer();
  ldapServer.bind(BASE, (req, res, next) => {
    const dn = norm(req.dn.toString());
    binds.push({ dn, empty: !req.credentials });
    if (dn === norm(`cn=svc,${BASE}`)) {
      return req.credentials === "svc-pass" ? res.end() : next(new ldap.InvalidCredentialsError());
    }
    const found = Object.entries(PEOPLE).find(([key]) => norm(key) === dn);
    if (!found || found[1].password !== req.credentials) return next(new ldap.InvalidCredentialsError());
    res.end();
  });
  ldapServer.search(BASE, (req, res) => {
    // Return every attribute: this stand-in's own filtering of requested
    // attribute names is case-sensitive, unlike a real directory.
    res.attributes = [];
    for (const [dn, person] of Object.entries(PEOPLE)) {
      if ((req.scope === "base" || req.scope === 0) && norm(req.dn.toString()) !== norm(dn)) continue;
      let matches = false;
      try { matches = personMatches(req.filter, person.attrs); } catch { matches = false; }
      if (matches) res.send({ dn, attributes: person.attrs });
    }
    res.end();
  });
  await new Promise((r) => ldapServer.listen(0, "127.0.0.1", r));
  ldapUrl = `ldap://127.0.0.1:${ldapServer.address().port}`;

  ms = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", () => {
      const form = new URLSearchParams(Buffer.concat(chunks).toString());
      res.setHeader("Content-Type", "application/json");
      if (req.url.startsWith("/graph/users")) return graphUsers(req, res);
      if (form.get("grant_type") === "client_credentials") {
        if (form.get("client_secret") !== "entra-secret") {
          res.statusCode = 401;
          return res.end(JSON.stringify({ error: "invalid_client" }));
        }
        return res.end(JSON.stringify({ access_token: "app-token", expires_in: 3600 }));
      }
      if (form.get("client_secret") !== "entra-secret" || form.get("code") !== "good-code" || !form.get("code_verifier")) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: "invalid_grant" }));
      }
      const part = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
      res.end(JSON.stringify({ id_token: `${part({ alg: "none" })}.${part(msClaims)}.sig` }));
    });
  });
  await new Promise((r) => ms.listen(0, "127.0.0.1", r));
  process.env.MS_LOGIN_URL = `http://127.0.0.1:${ms.address().port}`;
  process.env.MS_GRAPH_URL = `http://127.0.0.1:${ms.address().port}/graph`;
});

test.after(async () => {
  api.close();
  ms.close();
  await new Promise((r) => ldapServer.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function call(method, url, { token, body, headers, redirect } = {}) {
  const res = await fetch(base + url, {
    method,
    redirect: redirect || "follow",
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(headers || {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (res.headers.get("content-type") || "").includes("json") ? await res.json() : null;
  return { status: res.status, data, location: res.headers.get("location") };
}

const login = (email, password) => call("POST", "/api/auth/login", { body: { email, password } });
let admin;

test("the first local account is the admin and can turn on directory sign-in", async () => {
  const signup = await call("POST", "/api/auth/signup", { body: { name: "Local Admin", email: "root@example.com", password: "secret-1x" } });
  assert.equal(signup.status, 201);
  admin = signup.data.token;
  assert.deepEqual((await call("GET", "/api/auth/options")).data, { localSignup: true, ldap: false, entra: false });

  const bad = await call("PUT", "/api/settings/auth", { token: admin, body: { ldap: { enabled: true, url: "corp.example" } } });
  assert.equal(bad.status, 400);

  const saved = await call("PUT", "/api/settings/auth", {
    token: admin,
    body: {
      localSignup: false,
      ldap: { enabled: true, url: ldapUrl, bindDn: `cn=svc,${BASE}`, bindPassword: "svc-pass", baseDn: BASE, allowedGroup: STAFF, adminGroup: ADMINS },
    },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.ldap.ready, true);
  assert.equal(saved.data.ldap.hasBindPassword, true);
  assert.equal(saved.data.ldap.bindPassword, undefined, "the service password is never sent back");
  assert.deepEqual((await call("GET", "/api/auth/options")).data, { localSignup: false, ldap: true, entra: false });

  const outsider = await call("GET", "/api/settings/auth");
  assert.equal(outsider.status, 401);
});

test("directory users sign in with their username, UPN or email and get an account", async () => {
  for (const name of ["omar", "omar@corp.example"]) {
    const res = await login(name, "omar-pass");
    assert.equal(res.status, 200, name);
    assert.equal(res.data.user.email, "omar@corp.example");
    assert.equal(res.data.user.name, "Omar Staff");
    assert.equal(res.data.user.role, "user");
    assert.equal(res.data.user.authSource, "ldap");
  }
  const users = await call("GET", "/api/admin/users", { token: admin });
  assert.equal(users.data.filter((u) => u.email === "omar@corp.example").length, 1, "one account, not one per sign-in");
});

test("the admin group maps to the admin role, and follows the directory", async () => {
  const huda = await login("huda", "huda-pass");
  assert.equal(huda.status, 200);
  assert.equal(huda.data.user.role, "admin");
  assert.equal(huda.data.user.email, "huda@corp.example");
  assert.equal((await call("GET", "/api/admin/users", { token: huda.data.token })).status, 200);

  PEOPLE[`cn=Huda Admin,ou=people,${BASE}`].attrs.memberOf = [STAFF];
  const later = await login("huda", "huda-pass");
  assert.equal(later.data.user.role, "user", "removed from the group, so no longer an admin");
});

test("wrong passwords, empty passwords, unknown users and outsiders are refused", async () => {
  assert.equal((await login("omar", "wrong")).status, 401);
  assert.equal((await login("nobody", "whatever")).status, 401);

  binds.length = 0;
  assert.equal((await login("omar", "")).status, 401);
  assert.equal(binds.length, 0, "an empty password never reaches the directory");

  const injected = await login("*)(mail=*", "omar-pass");
  assert.equal(injected.status, 401, "filter characters in a username are escaped");

  const nora = await login("nora", "nora-pass");
  assert.equal(nora.status, 403);
  assert.match(nora.data.error, /not in the group/);
});

test("local accounts keep working, sign-up is closed, directory users cannot set a local password", async () => {
  assert.equal((await login("root@example.com", "secret-1x")).status, 200);
  const signup = await call("POST", "/api/auth/signup", { body: { name: "Walk In", email: "walkin@example.com", password: "secret-1x" } });
  assert.equal(signup.status, 403);
  const omar = await login("omar", "omar-pass");
  const change = await call("POST", "/api/auth/password", { token: omar.data.token, body: { currentPassword: "omar-pass", password: "newpass1" } });
  assert.equal(change.status, 400);
  assert.match(change.data.error, /company directory/);
});

test("sign-up sends company emails to their company account", async () => {
  const current = (await call("GET", "/api/settings/auth", { token: admin })).data;
  await call("PUT", "/api/settings/auth", { token: admin, body: { ...current, localSignup: true } });
  try {
    // Nora is in Active Directory (though not in the DocySign group), by mail and by UPN.
    for (const email of ["nora@corp.example", "NORA@corp.example"]) {
      const res = await call("POST", "/api/auth/signup", { body: { name: "Nora", email, password: "secret-1x" } });
      assert.equal(res.status, 409, email);
      assert.equal(res.data.company, true);
      assert.match(res.data.error, /company account/);
    }
    // Outside signers are welcome.
    const guest = await call("POST", "/api/auth/signup", { body: { name: "Guest Signer", email: "guest@outside.example", password: "secret-1x" } });
    assert.equal(guest.status, 201);
    // ...but they can't look through the company directory or the staff list.
    const found = await call("GET", "/api/people?q=om", { token: guest.data.token });
    assert.equal(found.status, 200);
    assert.deepEqual(found.data.people.filter((p) => p.source !== "contact"), []);
  } finally {
    await call("PUT", "/api/settings/auth", { token: admin, body: { ...current, localSignup: false } });
  }
});

test("the admin test button reports what the directory returned", async () => {
  const ok = await call("POST", "/api/settings/auth/ldap/test", { token: admin, body: { username: "omar", password: "omar-pass" } });
  assert.equal(ok.status, 200);
  assert.deepEqual({ email: ok.data.email, name: ok.data.name, admin: ok.data.admin }, { email: "omar@corp.example", name: "Omar Staff", admin: false });
  const no = await call("POST", "/api/settings/auth/ldap/test", { token: admin, body: { username: "omar", password: "nope" } });
  assert.equal(no.status, 400);
});

test("an unreachable directory is reported as such, not as a wrong password", async () => {
  const current = (await call("GET", "/api/settings/auth", { token: admin })).data;
  await call("PUT", "/api/settings/auth", { token: admin, body: { ...current, ldap: { ...current.ldap, url: "ldap://127.0.0.1:1" } } });
  const res = await login("omar", "omar-pass");
  assert.equal(res.status, 502);
  assert.match(res.data.error, /Could not reach the directory/);
  assert.equal((await login("root@example.com", "secret-1x")).status, 200, "local admin can still get in to fix it");
  await call("PUT", "/api/settings/auth", { token: admin, body: { ...current, ldap: { ...current.ldap, url: ldapUrl } } });
  assert.equal((await login("omar", "omar-pass")).status, 200, "the saved service password was kept");
});

const TENANT = "11111111-2222-3333-4444-555555555555";
const CLIENT = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const GROUP_USERS = "99999999-0000-0000-0000-000000000001";
const GROUP_ADMINS = "99999999-0000-0000-0000-000000000002";

async function microsoftSignIn(claims, { code = "good-code", next } = {}) {
  const start = await call("GET", `/api/auth/entra/start${next ? `?next=${encodeURIComponent(next)}` : ""}`, {
    redirect: "manual",
    headers: { Referer: "https://sign.corp.example/login" },
  });
  assert.equal(start.status, 302);
  const authorize = new URL(start.location);
  msClaims = { aud: CLIENT, tid: TENANT, exp: Math.floor(Date.now() / 1000) + 600, nonce: authorize.searchParams.get("nonce"), ...claims };
  const back = await call("GET", `/api/auth/entra/callback?code=${code}&state=${authorize.searchParams.get("state")}`, { redirect: "manual" });
  return { authorize, back: new URL(back.location), state: authorize.searchParams.get("state") };
}

test("Sign in with Microsoft: full round trip, group mapping and one-time handoff", async () => {
  const current = (await call("GET", "/api/settings/auth", { token: admin })).data;
  const saved = await call("PUT", "/api/settings/auth", {
    token: admin,
    body: { ...current, entra: { enabled: true, tenantId: TENANT, clientId: CLIENT, clientSecret: "entra-secret", allowedGroup: GROUP_USERS, adminGroup: GROUP_ADMINS } },
  });
  assert.equal(saved.data.entra.ready, true);
  assert.equal((await call("GET", "/api/auth/options")).data.entra, true);

  const { authorize, back, state } = await microsoftSignIn(
    { preferred_username: "Layla@Corp.Example", name: "Layla Cloud", groups: [GROUP_USERS, GROUP_ADMINS] },
    { next: "/envelope/abc" }
  );
  assert.equal(authorize.pathname, `/${TENANT}/oauth2/v2.0/authorize`);
  assert.equal(authorize.searchParams.get("client_id"), CLIENT);
  assert.equal(authorize.searchParams.get("redirect_uri"), "https://sign.corp.example/api/auth/entra/callback");
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  assert.equal(back.origin + back.pathname, "https://sign.corp.example/auth/callback");
  assert.equal(back.searchParams.get("next"), "/envelope/abc");
  assert.equal(back.searchParams.get("token"), null, "the session is not put in the address");

  const code = back.searchParams.get("code");
  const session = await call("POST", "/api/auth/exchange", { body: { code } });
  assert.equal(session.status, 200);
  assert.equal(session.data.user.email, "layla@corp.example");
  assert.equal(session.data.user.role, "admin");
  assert.equal(session.data.user.authSource, "entra");
  assert.equal((await call("GET", "/api/auth/me", { token: session.data.token })).status, 200);
  assert.equal((await call("POST", "/api/auth/exchange", { body: { code } })).status, 400, "the handoff code works once");

  const replay = await call("GET", `/api/auth/entra/callback?code=good-code&state=${state}`, { redirect: "manual" });
  assert.match(new URL(replay.location).searchParams.get("error"), /took too long or was already used/);
});

test("Sign in with Microsoft: refusals", async () => {
  const error = (r) => r.back.searchParams.get("error") || "";
  assert.match(error(await microsoftSignIn({ preferred_username: "x@corp.example", groups: [] })), /not in the group/);
  assert.match(error(await microsoftSignIn({ preferred_username: "x@corp.example" })), /groups claim/);
  assert.match(error(await microsoftSignIn({ preferred_username: "x@corp.example", hasgroups: true })), /too many groups/);
  assert.match(error(await microsoftSignIn({ preferred_username: "x@other.example", groups: [GROUP_USERS], tid: "00000000-0000-0000-0000-000000000000" })), /different organisation/);
  assert.match(error(await microsoftSignIn({ preferred_username: "x@corp.example", groups: [GROUP_USERS], aud: "someone-else" })), /different application/);
  assert.match(error(await microsoftSignIn({ preferred_username: "x@corp.example", groups: [GROUP_USERS], nonce: "forged" })), /could not be verified/);
  assert.match(error(await microsoftSignIn({ preferred_username: "x@corp.example", groups: [GROUP_USERS] }, { code: "bad-code" })), /could not complete/);

  const outside = await microsoftSignIn({ preferred_username: "x@corp.example", groups: [GROUP_USERS] }, { next: "//evil.example" });
  assert.equal(outside.back.searchParams.get("next"), null, "only paths inside the app are followed");
});

test("Microsoft sign-in can't be opened to every organisation", async () => {
  for (const tenantId of ["common", "organizations", "Consumers"]) {
    const res = await call("PUT", "/api/settings/auth", {
      token: admin,
      body: { entra: { enabled: true, tenantId, clientId: "client-1", clientSecret: "entra-secret" } },
    });
    assert.equal(res.status, 400, tenantId);
    assert.match(res.data.error, /own tenant ID/);
  }
});

test("the recipient picker suggests people from Active Directory, Entra ID, DocySign and contacts", async () => {
  const people = async (q, token = admin) => (await call("GET", `/api/people?q=${encodeURIComponent(q)}`, { token })).data;

  // Microsoft is not set up in this file until the Entra tests, so turn it on here.
  const saved = await call("PUT", "/api/settings/auth", {
    token: admin,
    body: { entra: { enabled: true, tenantId: "tenant-1", clientId: "client-1", clientSecret: "entra-secret" } },
  });
  assert.equal(saved.status, 200);
  assert.equal((await call("POST", "/api/contacts", { token: admin, body: { name: "Omar Contractor", email: "omar@contractor.example", company: "Acme" } })).status, 201);

  const omar = await people("om");
  assert.deepEqual(omar.problems, []);
  const byEmail = Object.fromEntries(omar.people.map((p) => [p.email, p]));
  assert.ok(byEmail["omar@corp.example"], "found in the directory");
  assert.equal(byEmail["omar@corp.example"].detail, "Finance", "first source with details wins");
  assert.equal(omar.people.filter((p) => p.email === "omar@corp.example").length, 1, "the same person only once");
  assert.equal(byEmail["omar@contractor.example"].source, "contact");
  assert.ok(!byEmail["omar.old@corp.example"], "disabled AD accounts are left out");
  assert.ok(!omar.people.some((p) => p.name === "Omar Printer"), "entries without an email are left out");

  const layla = await people("lay");
  assert.deepEqual(layla.people.map((p) => [p.name, p.email, p.detail, p.source]), [["Layla Cloud", "layla@corp.example", "Lawyer · Legal", "entra"]]);
  const last = graphRequests.at(-1);
  assert.equal(last.auth, "Bearer app-token");
  assert.equal(last.consistency, "eventual");
  assert.match(last.params.$search, /"displayName:lay"/);

  // An empty box lists the address book (Entra ID and contacts), without guests.
  const book = await people("");
  assert.ok(book.people.some((p) => p.email === "layla@corp.example"));
  assert.ok(!book.people.some((p) => /EXT/i.test(p.email)));
  assert.match(graphRequests.at(-1).params.$orderby, /displayName/);

  // Quotes cannot break out of Microsoft's search syntax, nor stars out of LDAP's.
  await people('a" OR "mail:*');
  assert.doesNotMatch(graphRequests.at(-1).params.$search, /a" OR/);
  assert.deepEqual((await people("*")).people.filter((p) => p.source === "ldap"), []);

  // A missing Graph permission is explained to admins, hidden from everyone else.
  graphAllowed = false;
  const denied = await people("lay");
  assert.match(denied.problems.join(" "), /User\.Read\.All/);
  assert.equal((await call("POST", "/api/admin/users", { token: admin, body: { name: "Plain User", email: "plain@example.com", password: "secret-1x", role: "user" } })).status, 201);
  const user = (await login("plain@example.com", "secret-1x")).data.token;
  const forUser = await people("om", user);
  assert.deepEqual(forUser.problems, []);
  assert.ok(forUser.people.some((p) => p.email === "omar@corp.example"), "Active Directory still answers");
  assert.ok(!forUser.people.some((p) => p.source === "contact"), "contacts are private to their owner");
  graphAllowed = true;

  assert.equal((await call("GET", "/api/people?q=om")).status, 401);
  await call("PUT", "/api/settings/auth", { token: admin, body: { entra: { enabled: false } } });
});

const LDAP_SETTINGS = {
  enabled: true,
  url: "",
  bindDn: `cn=svc,${BASE}`,
  bindPassword: "svc-pass",
  baseDn: BASE,
  allowedGroup: STAFF,
  adminGroup: ADMINS,
  syncHours: 6,
};
const SAMI = `cn=Sami New,ou=people,${BASE}`;
const sync = (token = admin) => call("POST", "/api/settings/auth/ldap/sync", { token });
const accounts = async () => Object.fromEntries((await call("GET", "/api/admin/users", { token: admin })).data.map((u) => [u.email, u]));

test("syncing from Active Directory adds people, follows the admin group and skips the rest", async () => {
  const saved = await call("PUT", "/api/settings/auth", { token: admin, body: { ldap: { ...LDAP_SETTINGS, url: ldapUrl } } });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.ldap.syncHours, 6);

  PEOPLE[`cn=Huda Admin,ou=people,${BASE}`].attrs.memberOf = [STAFF, ADMINS];
  PEOPLE[SAMI] = {
    password: "sami-pass",
    attrs: { objectClass: ["top", "person", "user"], sAMAccountName: "sami", mail: "Sami@Corp.Example", displayName: "Sami New", memberOf: [STAFF, ADMINS] },
  };
  const before = await accounts();
  assert.ok(!before["sami@corp.example"]);
  assert.equal(before["huda@corp.example"].role, "user");

  const res = await sync();
  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  assert.equal(res.data.found, 5, "everyone with an email address; the printer has none");
  assert.equal(res.data.created, 1);
  assert.equal(res.data.disabled, 0);

  const after = await accounts();
  assert.equal(after["sami@corp.example"].name, "Sami New");
  assert.equal(after["sami@corp.example"].authSource, "ldap");
  assert.equal(after["sami@corp.example"].role, "admin", "in the admin group");
  assert.equal(after["sami@corp.example"].lastLoginAt, null, "added by the sync, not by signing in");
  assert.equal(after["huda@corp.example"].role, "admin", "added back to the admin group");
  assert.ok(!after["nora@corp.example"], "outside the allowed group");
  assert.ok(!after["omar.old@corp.example"], "disabled in the directory");

  // A synced person signs in to the account the sync made.
  const sami = await login("sami", "sami-pass");
  assert.equal(sami.status, 200);
  assert.equal(sami.data.user.id, after["sami@corp.example"].id);

  const settings = await call("GET", "/api/settings/auth", { token: admin });
  assert.equal(settings.data.sync.created, 1, "the last result is shown in Admin");
});

test("a sync disables accounts that left the directory or the group, and turns them back on", async () => {
  const omar = await login("omar", "omar-pass");
  assert.equal(omar.status, 200);
  const omarEntry = PEOPLE[`cn=Omar Staff,ou=people,${BASE}`];
  omarEntry.attrs.memberOf = [];
  const samiEntry = PEOPLE[SAMI];
  delete PEOPLE[SAMI];

  const res = await sync();
  assert.equal(res.status, 200);
  assert.equal(res.data.disabled, 2);
  const list = await accounts();
  assert.equal(list["omar@corp.example"].disabled, true, "left the allowed group");
  assert.equal(list["sami@corp.example"].disabled, true, "deleted from the directory");
  assert.equal(list["root@example.com"].disabled, false, "DocySign accounts are never touched");
  assert.equal(list["plain@example.com"].disabled, false);
  assert.equal(list["layla@corp.example"].disabled, false, "Microsoft accounts of people not in AD are never touched");

  assert.equal((await call("GET", "/api/auth/me", { token: omar.data.token })).status, 401, "signed out everywhere");
  assert.equal((await login("omar", "omar-pass")).status, 403);
  const picker = (await call("GET", "/api/people?q=sami", { token: admin })).data.people;
  assert.ok(!picker.some((p) => p.email === "sami@corp.example"), "disabled accounts are not suggested");

  omarEntry.attrs.memberOf = [STAFF];
  const back = await sync();
  assert.equal(back.data.enabled, 1);
  assert.equal((await accounts())["omar@corp.example"].disabled, false);
  assert.equal((await login("omar", "omar-pass")).status, 200);

  // Signing in through the directory also turns an account back on.
  PEOPLE[SAMI] = samiEntry;
  const sami = await login("sami", "sami-pass");
  assert.equal(sami.status, 200);
  assert.equal(sami.data.user.disabled, false);
});

test("Active Directory stays in charge of its accounts when people sign in with Microsoft", async () => {
  // The Admin form saves every section at once, so keep the AD settings.
  const current = (await call("GET", "/api/settings/auth", { token: admin })).data;
  const both = await call("PUT", "/api/settings/auth", {
    token: admin,
    body: { ...current, entra: { enabled: true, tenantId: TENANT, clientId: CLIENT, clientSecret: "entra-secret", allowedGroup: GROUP_USERS, adminGroup: GROUP_ADMINS } },
  });
  assert.equal(both.data.ldap.ready, true);
  assert.equal(both.data.entra.ready, true);
  const signIn = async (email, groups) => {
    const { back } = await microsoftSignIn({ preferred_username: email, name: "From Microsoft", groups });
    const code = back.searchParams.get("code");
    if (!code) return { error: back.searchParams.get("error") };
    return (await call("POST", "/api/auth/exchange", { body: { code } })).data;
  };
  const omarEntry = PEOPLE[`cn=Omar Staff,ou=people,${BASE}`];
  const omarId = (await accounts())["omar@corp.example"].id;

  // Omar, an Active Directory account, signs in with Microsoft. Microsoft's
  // admin group does not promote him: Active Directory's groups decide roles.
  const first = await signIn("omar@corp.example", [GROUP_USERS, GROUP_ADMINS]);
  assert.equal(first.user.id, omarId, "the same account");
  assert.equal(first.user.authSource, "ldap", "still managed by Active Directory");
  assert.equal(first.user.lastSignInSource, "entra");
  assert.equal(first.user.role, "user");

  // Removed from the group in AD: the sync turns him off and Microsoft cannot turn him back on.
  omarEntry.attrs.memberOf = [];
  assert.equal((await sync()).data.disabled, 1);
  assert.equal((await call("GET", "/api/auth/me", { token: first.token })).status, 401);
  const refused = await signIn("omar@corp.example", [GROUP_USERS]);
  assert.match(refused.error, /turned off because Active Directory/);
  assert.equal((await accounts())["omar@corp.example"].disabled, true);
  omarEntry.attrs.memberOf = [STAFF];
  assert.equal((await sync()).data.enabled, 1);

  // Zaid is in AD but signs in with Microsoft before any sync: the next sync takes the account over.
  const ZAID = `cn=Zaid Early,ou=people,${BASE}`;
  PEOPLE[ZAID] = {
    password: "zaid-pass",
    attrs: { objectClass: ["top", "person", "user"], sAMAccountName: "zaid", mail: "zaid@corp.example", displayName: "Zaid Early", memberOf: [STAFF] },
  };
  try {
    const zaid = await signIn("zaid@corp.example", [GROUP_USERS]);
    assert.equal(zaid.user.authSource, "entra", "nothing knew him yet");
    const res = await sync();
    assert.equal(res.data.created, 0, "his existing account is used");
    const taken = (await accounts())["zaid@corp.example"];
    assert.equal(taken.id, zaid.user.id);
    assert.equal(taken.authSource, "ldap");
    PEOPLE[ZAID].attrs.memberOf = [];
    await sync();
    assert.equal((await accounts())["zaid@corp.example"].disabled, true, "removing him in AD now works");

    // Microsoft accounts of people who are not in AD are still left alone.
    assert.equal((await accounts())["layla@corp.example"].authSource, "entra");
    assert.equal((await accounts())["layla@corp.example"].disabled, false);
  } finally {
    delete PEOPLE[ZAID];
    await call("PUT", "/api/settings/auth", { token: admin, body: { ...current, entra: { enabled: false } } });
  }
});

test("a sync that finds nobody changes nothing, and only admins can sync", async () => {
  const before = await accounts();
  const current = (await call("GET", "/api/settings/auth", { token: admin })).data;
  await call("PUT", "/api/settings/auth", {
    token: admin,
    body: { ldap: { ...LDAP_SETTINGS, url: ldapUrl, allowedGroup: `cn=Nobody,ou=groups,${BASE}` } },
  });
  const res = await sync();
  assert.equal(res.status, 409);
  assert.match(res.data.error, /Nothing was changed/);
  assert.deepEqual(
    Object.values(await accounts()).map((u) => [u.email, u.disabled]),
    Object.values(before).map((u) => [u.email, u.disabled]),
    "nobody was disabled"
  );
  const status = (await call("GET", "/api/settings/auth", { token: admin })).data.sync;
  assert.equal(status.ok, false);
  assert.ok(status.lastSuccessAt, "the last sync that worked is still known");

  await call("PUT", "/api/settings/auth", { token: admin, body: { ldap: { ...LDAP_SETTINGS, url: ldapUrl } } });
  assert.equal(current.ldap.hasBindPassword, true);

  const user = (await login("plain@example.com", "secret-1x")).data.token;
  assert.equal((await sync(user)).status, 403);
  assert.equal((await call("POST", "/api/settings/auth/ldap/sync")).status, 401);

  // Without a service account there is nobody to read the directory as.
  await call("PUT", "/api/settings/auth", { token: admin, body: { ldap: { ...LDAP_SETTINGS, url: ldapUrl, bindDn: "" } } });
  const noService = await sync();
  assert.equal(noService.status, 400);
  assert.match(noService.data.error, /service account/);
});
