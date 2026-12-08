// Tests for serving DocySign over HTTPS with a certificate uploaded in Admin.
// Uses the throwaway self-signed certificates in fixtures/tls.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const net = require("net");
const tls = require("tls");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "docysign-cert-"));
process.env.DOCYSIGN_DATA_DIR = path.join(tmp, "data");
process.env.DOCYSIGN_UPLOADS_DIR = path.join(tmp, "uploads");
delete process.env.DOCYSIGN_SQL_CONNECTION;
delete process.env.DOCYSIGN_TLS_DIR;

const { app } = require("../server");
const certificate = require("../certificate");

const FIX = path.join(__dirname, "fixtures", "tls");
const fixture = (name) => fs.readFileSync(path.join(FIX, name));
const TLS_DIR = path.join(tmp, "data", "tls");

let server;
let base;
let admin;
let member;
let httpsPort;

function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function signup(name, email) {
  const res = await fetch(`${base}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, email, password: "test-pass-1" }),
  });
  return (await res.json()).token;
}

async function apply(token, fields, files = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
  for (const [k, [name, data]] of Object.entries(files)) form.append(k, new Blob([data]), name);
  const res = await fetch(`${base}/api/settings/certificate`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  return { status: res.status, data: await res.json() };
}

async function getStatus() {
  const res = await fetch(`${base}/api/settings/certificate`, { headers: { Authorization: `Bearer ${admin}` } });
  return res.json();
}

// The certificate a browser would be shown on the HTTPS port.
function peerCertificate(port) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: "127.0.0.1", port, rejectUnauthorized: false }, () => {
      const cert = socket.getPeerCertificate();
      socket.end();
      resolve(cert);
    });
    socket.once("error", reject);
  });
}

// A real HTTPS request that trusts only the given test certificate.
function httpsGet(port, url, ca) {
  return new Promise((resolve, reject) => {
    const req = require("https").get({ host: "127.0.0.1", port, path: url, ca }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.once("error", reject);
  });
}

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await signup("Admin", "admin@example.com");
  member = await signup("Member", "member@example.com");
  httpsPort = await freePort();
});

test.after(async () => {
  await certificate.stop();
  server.close();
});

test("only admins can see or change the certificate", async () => {
  const anon = await apply(null, { kind: "pfx" }, { pfx: ["cert.pfx", fixture("cert.pfx")] });
  assert.equal(anon.status, 401);
  const notAdmin = await apply(member, { kind: "pfx", passphrase: "test-pfx-pass", port: httpsPort }, { pfx: ["cert.pfx", fixture("cert.pfx")] });
  assert.equal(notAdmin.status, 403);
  const res = await fetch(`${base}/api/settings/certificate`, { headers: { Authorization: `Bearer ${member}` } });
  assert.equal(res.status, 403);
});

test("refuses certificates that cannot work, without changing anything", async () => {
  const cases = [
    [{ kind: "pfx", passphrase: "wrong", port: httpsPort }, { pfx: ["cert.pfx", fixture("cert.pfx")] }, /password is wrong/],
    [{ kind: "pem", port: httpsPort }, { cert: ["cert.pem", fixture("cert.pem")], key: ["other.pem", fixture("other-key.pem")] }, /does not belong/],
    [{ kind: "pem", port: httpsPort }, { cert: ["old.pem", fixture("expired-cert.pem")], key: ["old.key", fixture("expired-key.pem")] }, /expired on 2021-01-01/],
    [{ kind: "pem", port: httpsPort }, { cert: ["x.pem", Buffer.from("not a cert")], key: ["y.pem", Buffer.from("nope")] }, /not a certificate/],
    [{ kind: "pem", port: httpsPort }, { cert: ["cert.pem", fixture("cert.pem")] }, /both the certificate and its private key/],
    [{ kind: "pfx", passphrase: "test-pfx-pass", port: 70000 }, { pfx: ["cert.pfx", fixture("cert.pfx")] }, /1 to 65535/],
    [{ port: httpsPort }, {}, /Upload a certificate first/],
  ];
  for (const [fields, files, message] of cases) {
    const res = await apply(admin, fields, files);
    assert.equal(res.status, 400, `${message}: ${JSON.stringify(res.data)}`);
    assert.match(res.data.error, message);
  }
  const status = await getStatus();
  assert.equal(status.configured, false);
  assert.equal(status.running, false);
  assert.equal(fs.existsSync(TLS_DIR) && fs.readdirSync(TLS_DIR).length, false);
});

test("a .pfx turns on HTTPS, survives a restart, and can send HTTP visitors to HTTPS", async () => {
  const res = await apply(admin, { kind: "pfx", passphrase: "test-pfx-pass", port: httpsPort, redirectHttp: "false" }, { pfx: ["cert.pfx", fixture("cert.pfx")] });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.running, true);
  assert.equal(res.data.port, httpsPort);
  assert.equal(res.data.kind, "pfx");
  assert.match(res.data.info.subject, /CN=docysign\.test/);
  assert.deepEqual(res.data.info.names, ["docysign.test", "localhost", "127.0.0.1"]);
  assert.equal(res.data.info.selfSigned, true);
  assert.equal(JSON.stringify(res.data).includes("test-pfx-pass"), false, "the password is never sent back");

  // A browser that trusts the certificate gets the app over HTTPS.
  const page = await httpsGet(httpsPort, "/api/auth/options", fixture("cert.pem"));
  assert.equal(page.status, 200);
  assert.ok(fs.existsSync(path.join(TLS_DIR, "certificate.pfx")));

  // Plain HTTP keeps working until the redirect is turned on.
  assert.equal((await fetch(`${base}/api/auth/options`, { redirect: "manual" })).status, 200);
  const options = await apply(admin, { redirectHttp: "true" });
  assert.equal(options.status, 200, JSON.stringify(options.data));
  assert.equal(options.data.redirectHttp, true);
  assert.equal(options.data.port, httpsPort, "the saved port is kept");
  const redirected = await fetch(`${base}/api/auth/options?x=1`, { redirect: "manual" });
  assert.equal(redirected.status, 308);
  assert.equal(redirected.headers.get("location"), `https://127.0.0.1:${httpsPort}/api/auth/options?x=1`);

  // After a restart the saved certificate is used again.
  await certificate.stop();
  await certificate.start();
  assert.equal((await httpsGet(httpsPort, "/api/auth/options", fixture("cert.pem"))).status, 200);
  // Plain HTTP requests, including this test's, now go to HTTPS: turn it off directly.
  const off = await certificate.apply({ redirectHttp: false });
  assert.equal(off.redirectHttp, false);
  assert.equal((await fetch(`${base}/api/auth/options`, { redirect: "manual" })).status, 200);
});

test("a new certificate replaces the old one on the same port", async () => {
  const res = await apply(admin, { kind: "pem", port: httpsPort }, {
    cert: ["second.crt", fixture("second-cert.pem")],
    key: ["second.key", fixture("second-key.pem")],
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.kind, "pem");
  assert.equal((await peerCertificate(httpsPort)).subject.CN, "second.docysign.test");
  assert.ok(fs.existsSync(path.join(TLS_DIR, "certificate.pem")));
  assert.equal(fs.existsSync(path.join(TLS_DIR, "certificate.pfx")), false, "the old file is gone");
});

test("a port that is taken is refused and HTTPS keeps running where it was", async () => {
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, "0.0.0.0", resolve));
  const taken = blocker.address().port;
  try {
    const res = await apply(admin, { port: taken });
    assert.equal(res.status, 400);
    assert.match(res.data.error, /already used by another program/);
    assert.equal((await getStatus()).port, httpsPort);
    assert.equal((await peerCertificate(httpsPort)).subject.CN, "second.docysign.test");
  } finally {
    blocker.close();
  }
});

test("removing the certificate stops HTTPS and deletes the files", async () => {
  const res = await fetch(`${base}/api/settings/certificate`, { method: "DELETE", headers: { Authorization: `Bearer ${admin}` } });
  assert.equal(res.status, 200);
  const status = await res.json();
  assert.equal(status.configured, false);
  assert.equal(status.running, false);
  await assert.rejects(peerCertificate(httpsPort));
  assert.deepEqual(fs.readdirSync(TLS_DIR), []);
  assert.equal((await fetch(`${base}/api/auth/options`, { redirect: "manual" })).status, 200);
});
