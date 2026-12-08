// Serves DocySign over HTTPS with a certificate an admin uploads in
// Admin > Certificate. The plain HTTP port keeps working alongside it, and can
// send visitors on to HTTPS instead.
//
// A certificate is checked before anything changes: it must open, its private
// key must match, it must not have expired, and a real TLS handshake must work
// on the chosen port. Only then are the files saved and the old certificate
// replaced. A certificate on the same port is swapped without dropping
// connections.

const fs = require("fs");
const path = require("path");
const tls = require("tls");
const https = require("https");
const crypto = require("crypto");
const store = require("./store");

const DATA_DIR = process.env.DOCYSIGN_DATA_DIR || path.join(__dirname, "data");
const TLS_DIR = process.env.DOCYSIGN_TLS_DIR || path.join(DATA_DIR, "tls");
const FILES = { pfx: "certificate.pfx", cert: "certificate.pem", key: "private-key.pem" };
const DEFAULT_PORT = 443;
const MAX_FILE = 256 * 1024;

let app = null;
let server = null; // the running HTTPS server
let runningPort = null;
let lastError = null;
let redirectHttp = false;
let busy = false;

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function cleanPort(value) {
  if (value === undefined || value === null || value === "") return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw httpError(400, "The HTTPS port must be a whole number from 1 to 65535.");
  }
  return port;
}

// Turns OpenSSL's messages into ones an admin can act on.
function readableTlsError(err) {
  const text = `${err.code || ""} ${err.message || ""}`;
  if (/mac verify failure|bad decrypt|BAD_DECRYPT|maybe wrong password|PKCS12/i.test(text)) {
    return "The certificate password is wrong, or the file is damaged.";
  }
  if (/KEY_VALUES_MISMATCH|key values mismatch/i.test(text)) {
    return "The private key does not belong to this certificate.";
  }
  if (/NO_START_LINE|no start line|bad base64|header too long|nested asn1|wrong tag|unsupported|DECODER/i.test(text)) {
    return "That file is not a certificate DocySign can read. Upload a .pfx/.p12 file, or a PEM certificate and its private key.";
  }
  return `The certificate could not be used: ${err.message}`;
}

function material(kind, files, passphrase) {
  if (kind === "pfx") {
    return { pfx: files.pfx, passphrase: passphrase || undefined };
  }
  const cert = files.chain ? Buffer.concat([files.cert, Buffer.from("\n"), files.chain]) : files.cert;
  return { cert, key: files.key, passphrase: passphrase || undefined };
}

function namesFrom(x509) {
  const names = [];
  for (const part of String(x509.subjectAltName || "").split(/,\s*/)) {
    const m = /^(DNS|IP Address):(.+)$/.exec(part.trim());
    if (m) names.push(m[2]);
  }
  if (!names.length) {
    const cn = /(?:^|\n)CN=([^\n]+)/.exec(x509.subject || "");
    if (cn) names.push(cn[1]);
  }
  return names;
}

// What the certificate in these options says about itself.
function describe(options) {
  let context;
  try {
    context = tls.createSecureContext(options);
  } catch (err) {
    throw httpError(400, readableTlsError(err));
  }
  const socket = new tls.TLSSocket(null, { isServer: true, secureContext: context });
  const own = socket.getCertificate();
  socket.destroy();
  if (!own || !own.raw) throw httpError(400, "The file has no certificate in it.");
  const x509 = new crypto.X509Certificate(own.raw);
  const line = (dn) => String(dn || "").split("\n").filter(Boolean).join(", ");
  return {
    subject: line(x509.subject),
    issuer: line(x509.issuer),
    names: namesFrom(x509),
    validFrom: new Date(x509.validFrom).toISOString(),
    validTo: new Date(x509.validTo).toISOString(),
    fingerprint: x509.fingerprint256,
    selfSigned: x509.subject === x509.issuer,
  };
}

function check(options) {
  const info = describe(options);
  if (new Date(info.validTo).getTime() < Date.now()) {
    throw httpError(400, `This certificate expired on ${info.validTo.slice(0, 10)}. Upload a current one.`);
  }
  return info;
}

function listen(port, options) {
  return new Promise((resolve, reject) => {
    const next = https.createServer(options, app);
    const fail = (err) => {
      next.close();
      if (err.code === "EADDRINUSE") reject(httpError(400, `Port ${port} is already used by another program on this server. Pick another HTTPS port.`));
      else if (err.code === "EACCES") reject(httpError(400, `DocySign is not allowed to use port ${port} on this server.`));
      else reject(httpError(400, `Could not start HTTPS on port ${port}: ${err.message}`));
    };
    next.once("error", fail);
    next.listen(port, "0.0.0.0", () => {
      next.off("error", fail);
      next.on("error", (err) => { lastError = err.message; });
      resolve(next);
    });
  });
}

// Connects to the HTTPS port the way a browser would, to prove it works.
function handshake(port) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: "127.0.0.1", port, rejectUnauthorized: false, servername: "localhost" }, () => {
      socket.end();
      resolve();
    });
    socket.setTimeout(5000, () => socket.destroy(new Error("timed out")));
    socket.once("error", (err) => reject(httpError(400, `HTTPS did not answer on port ${port}: ${err.message}`)));
  });
}

function closeServer(target) {
  if (!target) return Promise.resolve();
  return new Promise((resolve) => {
    target.close(() => resolve());
    if (target.closeIdleConnections) target.closeIdleConnections();
  });
}

// Puts this certificate on the given port: swaps it in place when HTTPS is
// already running there, otherwise opens the new port and closes the old one.
async function serve(port, options) {
  if (server && runningPort === port) {
    const previous = server._docysignOptions;
    server.setSecureContext(options);
    try {
      await handshake(port);
    } catch (err) {
      if (previous) server.setSecureContext(previous);
      throw err;
    }
    server._docysignOptions = options;
    return;
  }
  const next = await listen(port, options);
  try {
    await handshake(port);
  } catch (err) {
    await closeServer(next);
    throw err;
  }
  next._docysignOptions = options;
  const old = server;
  server = next;
  runningPort = port;
  await closeServer(old);
}

function savedFiles(kind) {
  const read = (name) => fs.readFileSync(path.join(TLS_DIR, name));
  return kind === "pfx" ? { pfx: read(FILES.pfx) } : { cert: read(FILES.cert), key: read(FILES.key) };
}

function writeFiles(kind, options) {
  fs.mkdirSync(TLS_DIR, { recursive: true });
  const put = (name, data) => {
    const target = path.join(TLS_DIR, name);
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    fs.renameSync(tmp, target);
  };
  if (kind === "pfx") {
    put(FILES.pfx, options.pfx);
    fs.rmSync(path.join(TLS_DIR, FILES.cert), { force: true });
    fs.rmSync(path.join(TLS_DIR, FILES.key), { force: true });
  } else {
    put(FILES.cert, options.cert);
    put(FILES.key, options.key);
    fs.rmSync(path.join(TLS_DIR, FILES.pfx), { force: true });
  }
}

function uploadedFiles(kind, files) {
  const pick = (name) => {
    const file = files && files[name] && files[name][0];
    if (!file) return null;
    if (file.size > MAX_FILE) throw httpError(400, "Certificate files are at most 256 KB.");
    return file.buffer;
  };
  if (kind === "pfx") {
    const pfx = pick("pfx");
    if (!pfx) throw httpError(400, "Choose the .pfx or .p12 file.");
    return { pfx };
  }
  const cert = pick("cert");
  const key = pick("key");
  if (!cert || !key) throw httpError(400, "Choose both the certificate and its private key.");
  return { cert, key, chain: pick("chain") };
}

function status() {
  const saved = store.getCertificateSettings();
  return {
    configured: !!saved,
    running: !!server,
    port: saved ? saved.port : DEFAULT_PORT,
    redirectHttp: !!(saved && saved.redirectHttp),
    kind: saved ? saved.kind : null,
    appliedAt: saved ? saved.appliedAt : null,
    info: saved ? saved.info : null,
    error: lastError,
  };
}

async function exclusive(task) {
  if (busy) throw httpError(409, "A certificate change is already in progress. Try again in a moment.");
  busy = true;
  try {
    return await task();
  } finally {
    busy = false;
  }
}

/**
 * Applies an uploaded certificate, or new options for the saved one when no
 * files are given. { kind: "pfx" | "pem", files, passphrase, port, redirectHttp }
 */
function apply({ kind, files, passphrase, port, redirectHttp: redirect }) {
  return exclusive(async () => {
    if (!app) throw httpError(500, "HTTPS is not available in this process.");
    const saved = store.getCertificateSettings();
    const hasUpload = files && Object.keys(files).length > 0;
    if (!hasUpload && !saved) throw httpError(400, "Upload a certificate first.");
    const useKind = hasUpload ? (kind === "pem" ? "pem" : "pfx") : saved.kind;
    const usePass = hasUpload ? String(passphrase || "") : saved.passphrase || "";
    const options = material(useKind, hasUpload ? uploadedFiles(useKind, files) : savedFiles(useKind), usePass);
    const info = check(options);
    const usePort = cleanPort(port === undefined ? saved && saved.port : port);
    if (String(usePort) === String(process.env.PORT || 3001)) {
      throw httpError(400, `Port ${usePort} is DocySign's plain HTTP port. Pick another port for HTTPS, such as 443.`);
    }
    await serve(usePort, options);
    if (hasUpload) writeFiles(useKind, options);
    store.saveCertificateSettings({
      kind: useKind,
      passphrase: usePass,
      port: usePort,
      redirectHttp: !!redirect,
      appliedAt: hasUpload || !saved ? new Date().toISOString() : saved.appliedAt,
      info,
    });
    redirectHttp = !!redirect;
    lastError = null;
    return status();
  });
}

/** Stops HTTPS and deletes the certificate files. */
function remove() {
  return exclusive(async () => {
    const old = server;
    server = null;
    runningPort = null;
    redirectHttp = false;
    lastError = null;
    await closeServer(old);
    for (const name of Object.values(FILES)) fs.rmSync(path.join(TLS_DIR, name), { force: true });
    store.saveCertificateSettings(null);
    return status();
  });
}

/** Starts HTTPS with the saved certificate, if there is one. Never throws. */
async function start() {
  const saved = store.getCertificateSettings();
  if (!saved || !app) return;
  try {
    const options = material(saved.kind, savedFiles(saved.kind), saved.passphrase);
    check(options);
    await serve(saved.port, options);
    redirectHttp = !!saved.redirectHttp;
    lastError = null;
    console.log(`DocySign HTTPS listening on ${saved.port}`);
  } catch (err) {
    lastError = err.message;
    console.error(`DocySign: HTTPS not started: ${err.message}`);
  }
}

async function stop() {
  const old = server;
  server = null;
  runningPort = null;
  await closeServer(old);
}

/** Lets the HTTPS server serve this Express app. */
function attach(expressApp) {
  app = expressApp;
}

/** Sends plain HTTP requests to HTTPS when that option is on. */
function redirect(req, res, next) {
  if (!redirectHttp || !server || req.secure) return next();
  const host = String(req.hostname || "localhost").replace(/[^\w.\-:[\]]/g, "");
  const port = runningPort === 443 ? "" : `:${runningPort}`;
  res.redirect(308, `https://${host}${port}${req.originalUrl}`);
}

module.exports = { attach, apply, remove, start, stop, status, redirect, describe, TLS_DIR };
