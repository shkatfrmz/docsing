const express = require("express");
const compression = require("compression");
const cors = require("cors");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { randomUUID: uuid } = crypto;
const store = require("./store");
const { createStorage } = require("./storage");
const { stampEnvelope, createSampleContract, inspectPdf, sha256, rotatePages, rotateField } = require("./pdf");
const verification = require("./verify");
const { requestEmail, completedEmail, reminderEmail, declinedEmail, voidedEmail, ccEmail } = require("./mail");
const smtp = require("./smtp");
const directory = require("./directory");
const people = require("./people");
const adsync = require("./adsync");
const certificate = require("./certificate");

function loadEnvFile() {
  // Tests set up their own environment; this machine's .env must not leak in.
  if (process.env.NODE_TEST_CONTEXT) return;
  const envPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}
loadEnvFile();

const app = express();
const PORT = process.env.PORT || 3001;
// The folder for PDF files: DOCYSIGN_UPLOADS_DIR, else Admin > File storage,
// else backend/uploads. Looked up each time, so a move takes effect at once.
const storage = createStorage({
  store,
  defaultDir: path.join(__dirname, "uploads"),
  envDir: process.env.DOCYSIGN_UPLOADS_DIR || "",
});
const uploadsDir = () => storage.ensure();
const FRONTEND_DIST = path.join(__dirname, "..", "frontend", "dist");
// Public address of the app, used for links in emails. When unset, the
// address the sender was using when they sent the envelope is used instead.
// An admin can set it in Admin, which wins over APP_URL in .env.
const ENV_APP_URL = cleanOrigin(process.env.APP_URL);
let savedAppUrl; // cached; undefined until first read, reset when an admin saves
function appUrl() {
  if (savedAppUrl === undefined) savedAppUrl = cleanOrigin(store.getSiteSettings().appUrl);
  return savedAppUrl || ENV_APP_URL;
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;


function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function cleanOrigin(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.origin;
  } catch {
    return "";
  }
}

// Browsers send multipart filenames as UTF-8 but they are decoded as latin1,
// which garbles non-English names. Undo that when it round-trips cleanly.
function decodeFileName(name) {
  const raw = String(name || "document.pdf");
  const utf8 = Buffer.from(raw, "latin1").toString("utf8");
  const fixed = utf8.includes("\uFFFD") ? raw : utf8;
  return path.basename(fixed.replace(/\\/g, "/")).slice(0, 200) || "document.pdf";
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, storage.ensure()),
    filename: (_req, _file, cb) => cb(null, `${uuid()}.pdf`),
  }),
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === "application/pdf" || file.originalname.toLowerCase().endsWith(".pdf")) {
      cb(null, true);
    } else {
      cb(httpError(400, "Only PDF files are allowed"));
    }
  },
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
});

// Trust X-Forwarded-For only from a proxy on this machine (the Vite dev
// server or a local reverse proxy), so audit entries record the real client.
app.set("trust proxy", process.env.TRUST_PROXY || "loopback");
app.disable("x-powered-by");
// The app and its API share one address, so other sites get no cross-origin
// access. CORS_ORIGINS (comma-separated) allows named ones, e.g. for a
// frontend served from elsewhere during development.
const CORS_ORIGINS = String(process.env.CORS_ORIGINS || "").split(",").map((o) => cleanOrigin(o.trim())).filter(Boolean);
if (CORS_ORIGINS.length) app.use(cors({ origin: CORS_ORIGINS }));
// Text responses (the app's scripts, styles and API answers) go out
// compressed: the PDF viewer's script alone shrinks from 1.4 MB to ~400 KB.
app.use(compression());

// What pages may load and who may show them. Scripts come only from this
// address; no other site may show DocySign in a frame, so a signing page
// can't be hidden under someone else's buttons.
const CONTENT_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  // Print opens the PDF in a hidden frame from a blob: address.
  "frame-src 'self' blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Security-Policy", CONTENT_POLICY);
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  // Browsers that reached DocySign over HTTPS keep using HTTPS. Behind a
  // tunnel the request may arrive as plain HTTP, so an https:// site address
  // counts too (browsers ignore this header on plain HTTP).
  if (req.secure || /^https:\/\//i.test(appUrl() || "")) {
    res.setHeader("Strict-Transport-Security", "max-age=15552000");
  }
  next();
});
certificate.attach(app);
app.use(certificate.redirect);
app.use(express.json({ limit: "12mb" }));

// Express 4 does not catch rejected promises from async handlers.
function wrap(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function removeUpload(name) {
  if (!name) return;
  const target = path.join(uploadsDir(), path.basename(name));
  fs.rm(target, { force: true }, () => {});
}

function addAudit(envelope, actor, action) {
  envelope.audit = envelope.audit || [];
  envelope.audit.push({
    id: uuid(),
    at: new Date().toISOString(),
    actor,
    action,
  });
}

function currentSigner(env) {
  if (!env.signingOrder) return null;
  const ordered = [...env.signers].sort((a, b) => (a.order || 0) - (b.order || 0));
  return ordered.find((s) => s.status === "pending") || null;
}

// ------------------------------------------------------------ Backup signers
// A recipient can have a backup, chosen when the envelope is prepared. If the
// recipient hasn't signed within backupAfterDays of being asked (they may be
// out of office), the backup gets their own link and can sign in their place.
// Until one of them signs, both can: whoever signs first completes that
// recipient's part, and the other's link then says it is done. The backup can
// also hand the document back, which asks the recipient again.
// backup.status: "waiting" (not asked yet), "active" (asked), "returned".
const BACKUP_CHOICES = [1, 2, 3, 5];
const DEFAULT_BACKUP_DAYS = 2;

// The backup as kept on a draft or a copy: who, and not asked yet.
function freshBackup(b) {
  if (!b || typeof b !== "object") return null;
  const email = String(b.email || "").trim().toLowerCase().slice(0, 254);
  const name = String(b.name || "").trim().slice(0, 200);
  if (!email && !name) return null;
  return { name, email, status: "waiting" };
}

function backupDays(env) {
  return BACKUP_CHOICES.includes(env.backupAfterDays) ? env.backupAfterDays : DEFAULT_BACKUP_DAYS;
}

// Has this backup been brought in, so they may see and act on the document?
function backupInvolved(b) {
  return !!(b && b.email && b.status && b.status !== "waiting");
}

// The person acting through a signing link: the recipient, or their backup.
function actorOf(found) {
  const b = found.asBackup ? found.signer.backup : null;
  return b ? { name: b.name, email: b.email } : { name: found.signer.name, email: found.signer.email };
}

// A recipient-shaped entry for emailing a backup: their name, address and
// link, for the recipient's part of the document.
function backupRecipient(signer) {
  const b = signer.backup;
  return { id: signer.id, name: b.name, email: b.email, role: signer.role, status: "pending", token: b.token };
}

// The envelope as a backup's emails show it: the sender's message, with a
// line first saying why they are getting it.
function forBackup(env, signer) {
  const note = `${signer.backup.name}, you are ${signer.name}'s backup for this document. ${signer.name} hasn't signed it yet, so you can sign it for them, or hand it back if they are available.`;
  return { ...env, message: env.message ? `${note}\n\n${env.message}` : note };
}

// Is this email address on the envelope as a recipient, or as a backup who
// has been brought in?
function onEnvelope(env, email) {
  const e = String(email || "").toLowerCase();
  return env.signers.some((s) => s.email.toLowerCase() === e || (backupInvolved(s.backup) && s.backup.email.toLowerCase() === e));
}

function expireIfNeeded(env) {
  if (!env || env.status !== "sent" || !env.expiresAt) return env;
  if (new Date(env.expiresAt).getTime() > Date.now()) return env;
  env.status = "expired";
  env.expiredAt = new Date().toISOString();
  addAudit(env, "DocySign", `Envelope expired on ${new Date(env.expiresAt).toLocaleDateString()}`);
  store.saveEnvelope(env);
  return env;
}

function publicEnvelope(env, { includeTokens = false, viewerEmail = "" } = {}) {
  const viewer = String(viewerEmail || "").toLowerCase();
  const turn = currentSigner(env);
  return {
    id: env.id,
    ownerId: env.ownerId,
    title: env.title,
    status: env.status,
    fileName: env.fileName,
    createdAt: env.createdAt,
    updatedAt: env.updatedAt,
    completedAt: env.completedAt,
    declinedAt: env.declinedAt,
    sentAt: env.sentAt,
    voidedAt: env.voidedAt || null,
    expiredAt: env.expiredAt || null,
    expiresAt: env.expiresAt || null,
    message: env.message,
    declineReason: env.declineReason || "",
    voidReason: env.voidReason || "",
    lastRemindedAt: env.lastRemindedAt || null,
    reminderDays: env.reminderDays || 0,
    signingOrder: !!env.signingOrder,
    currentSignerId: turn ? turn.id : null,
    verifyCopies: verification.copyMode(env.verifyCopies),
    signEveryPage: !!env.signEveryPage,
    pageCount: env.pageCount || null,
    verifyCode: env.verify ? env.verify.code : null,
    cc: (env.cc || []).map((c) => ({
      id: c.id,
      name: c.name,
      email: c.email,
    })),
    backupAfterDays: backupDays(env),
    signers: env.signers.map((s) => {
      const showToken = includeTokens || s.email.toLowerCase() === viewer;
      const waitingOnPrior = !!(env.signingOrder && turn && s.id !== turn.id && s.status === "pending");
      const b = s.backup;
      const backup = b && b.email ? {
        name: b.name,
        email: b.email,
        status: b.status,
        activatedAt: b.activatedAt || null,
        returnedAt: b.returnedAt || null,
        // Their link only while it works, and only for the sender or the backup.
        token: b.status === "active" && b.token && (includeTokens || b.email.toLowerCase() === viewer) ? b.token : undefined,
      } : null;
      return {
        backup,
        signedBy: s.signedBy || null,
        id: s.id,
        name: s.name,
        email: s.email,
        role: s.role,
        status: waitingOnPrior ? "waiting" : s.status,
        order: s.order,
        viewedAt: s.viewedAt || null,
        signedAt: s.signedAt,
        declinedAt: s.declinedAt,
        lastRemindedAt: s.lastRemindedAt,
        token: showToken ? s.token : undefined,
      };
    }),
    fields: env.fields,
    audit: env.audit,
  };
}

function readToken(req) {
  const header = req.headers.authorization || "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

// The signed-in person on a route that does not require signing in.
function signedInUser(req) {
  const session = store.getSession(readToken(req));
  const user = session && store.getUser(session.userId);
  return user && !user.disabled ? user : null;
}

function auth(req, res, next) {
  const session = store.getSession(readToken(req));
  if (!session) return res.status(401).json({ error: "Please log in" });
  const user = store.getUser(session.userId);
  if (!user || user.disabled) return res.status(401).json({ error: "Please log in" });
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (!store.isAdmin(req.user)) return res.status(403).json({ error: "Admin only" });
  next();
}

function canView(env, user) {
  if (!user) return false;
  if (env.ownerId === user.id) return true;
  // A draft is the sender's until it is sent.
  if (env.status === "draft") return false;
  const email = user.email.toLowerCase();
  if (onEnvelope(env, email)) return true;
  return (env.cc || []).some((c) => String(c.email || "").toLowerCase() === email);
}

// Where the person making this request is using the app from.
function requestOrigin(req) {
  return (
    appUrl() ||
    cleanOrigin(req.headers.origin) ||
    cleanOrigin(req.headers.referer) ||
    cleanOrigin(`${req.protocol}://${req.get("host")}`) ||
    "http://localhost:5173"
  );
}

// Links in emails about an envelope always point at the address its sender
// used. Signing requests are unauthenticated, so the address must never come
// from the person signing.
function appOrigin(req, env) {
  return appUrl() || (env && cleanOrigin(env.origin)) || requestOrigin(req);
}

function activeSmtp() {
  const saved = store.getSmtp();
  if (smtp.isConfigured(saved)) return saved;
  return smtp.envSettings() || saved;
}

function smtpAuditLine(results, fallback) {
  if (!results || !results.length) return fallback;
  if (results.every((r) => r.skipped)) {
    return `${fallback}. Email is not set up, so nothing was sent to real inboxes. An admin can add a mail service in Admin.`;
  }
  const sent = results.filter((r) => r.sent).map((r) => r.email);
  const failed = results.filter((r) => !r.sent && !r.skipped);
  if (failed.length) {
    return `Email sent to ${sent.join(", ") || "nobody"}. Failed: ${failed.map((f) => `${f.email} (${f.error})`).join("; ")}`;
  }
  return fallback;
}

function recipientsToNotify(env) {
  if (!env.signingOrder) return env.signers.filter((s) => s.status === "pending");
  const next = currentSigner(env);
  return next ? [next] : [];
}

// Sending mail can take seconds, and someone may sign in the meantime. The
// caller saves the envelope first; the outcome is then recorded on the latest
// copy so nothing saved in between is overwritten.
function recordNotice(env, line) {
  const fresh = store.getEnvelope(env.id);
  if (!fresh) return env;
  addAudit(fresh, "DocySign", line);
  return store.saveEnvelope(fresh);
}

async function deliver(env, line, send) {
  let results = [];
  try {
    results = await send(activeSmtp());
  } catch (err) {
    results = [{ email: "smtp", sent: false, error: err.message }];
  }
  return recordNotice(env, smtpAuditLine(results, line));
}

// Emails that follow a signature or a decline go out after the person has
// their answer, a few at a time, so signing (one document or fifty) never
// waits on the mail server. Each one still records how it went in the
// envelope's audit trail.
const MAIL_AT_ONCE = 3;
const mailQueue = [];
let mailRunning = 0;
let mailWaiters = [];

function sendLater(label, task) {
  mailQueue.push({ label, task });
  pumpMail();
}

function pumpMail() {
  while (mailRunning < MAIL_AT_ONCE && mailQueue.length) {
    const { label, task } = mailQueue.shift();
    mailRunning += 1;
    Promise.resolve()
      .then(task)
      .catch((err) => console.error(`${label} failed:`, err.message))
      .finally(() => {
        mailRunning -= 1;
        pumpMail();
        if (!mailRunning && !mailQueue.length) {
          const waiters = mailWaiters;
          mailWaiters = [];
          waiters.forEach((done) => done());
        }
      });
  }
}

// Resolves once every queued email has been sent (or has failed).
function mailSettled() {
  if (!mailRunning && !mailQueue.length) return Promise.resolve();
  return new Promise((resolve) => mailWaiters.push(resolve));
}

// What the emails need from the request once it has been answered: the site's
// address. Never the signed-in person, who is the signer here, not the sender.
function mailRequest(req) {
  return { headers: { ...req.headers }, protocol: req.protocol, get: (name) => req.get(name) };
}

function senderOf(req, env) {
  const owner = store.getUser(env.ownerId);
  return {
    senderName: (req.user && req.user.name) || (owner && owner.name) || "DocySign",
    senderEmail: (req.user && req.user.email) || (owner && owner.email) || "docs@docysign.app",
  };
}

async function notifySend(req, env, signers) {
  const origin = appOrigin(req, env);
  const targets = signers && signers.length ? signers : recipientsToNotify(env);
  if (!targets.length) return env;
  const { senderName, senderEmail } = senderOf(req, env);
  // When each person was asked, so automatic reminders count from then.
  const now = new Date().toISOString();
  const ids = new Set(targets.map((s) => s.id));
  env.signers.forEach((s) => { if (ids.has(s.id)) s.notifiedAt = now; });
  store.saveEnvelope(env);
  store.addMail(targets.map((signer) =>
    requestEmail({ senderName, senderEmail, signer, envelope: env, origin })
  ));
  return deliver(
    env,
    `Emailed signing request to ${targets.map((s) => s.email).join(", ")}`,
    (settings) => smtp.sendRequestEmails(settings, { senderName, senderEmail, envelope: env, origin, signers: targets })
  );
}

async function notifyCc(req, env) {
  const origin = appOrigin(req, env);
  const copies = env.cc || [];
  if (!copies.length) return env;
  store.addMail(copies.map((recipient) => ccEmail({ recipient, envelope: env, origin })));
  return deliver(
    env,
    `Copied ${copies.map((c) => c.email).join(", ")} on this envelope`,
    (settings) => smtp.sendCcEmails(settings, { envelope: env, origin, copies })
  );
}

function envelopeParties(env) {
  const owner = store.getUser(env.ownerId);
  const recipients = [];
  const seen = new Set();
  for (const s of env.signers) {
    const key = s.email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    recipients.push({ name: s.name, email: s.email });
  }
  for (const s of env.signers) {
    const b = s.backup;
    const asked = (b && b.status === "active") || (s.signedBy && s.signedBy.backup);
    const key = asked && b && b.email ? b.email.toLowerCase() : "";
    if (!key || seen.has(key)) continue;
    seen.add(key);
    recipients.push({ name: b.name, email: b.email });
  }
  for (const c of env.cc || []) {
    const key = String(c.email || "").toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    recipients.push({ name: c.name, email: c.email });
  }
  if (owner && owner.email && !seen.has(owner.email.toLowerCase())) {
    recipients.push({ name: owner.name, email: owner.email });
  }
  return { owner, recipients };
}

function normalizeCc(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const c of list.slice(0, 50)) {
    const email = String((c && c.email) || "").trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    if (!EMAIL_RE.test(email)) continue;
    seen.add(email);
    out.push({
      id: safeId(c.id),
      name: String(c.name || "").trim().slice(0, 200) || email,
      email,
    });
  }
  return out;
}

async function notifyRemind(req, env, signers) {
  const origin = appOrigin(req, env);
  const targets = signers.filter((s) => s.status === "pending");
  if (!targets.length) return env;
  const { senderName, senderEmail } = senderOf(req, env);
  store.addMail(targets.map((signer) =>
    reminderEmail({ senderName, senderEmail, signer, envelope: env, origin })
  ));
  return deliver(
    env,
    `Sent a reminder to ${targets.map((s) => s.email).join(", ")}`,
    (settings) => smtp.sendReminderEmails(settings, { senderName, senderEmail, envelope: env, origin, signers: targets })
  );
}

async function notifyDeclined(req, env, signer, reason) {
  const origin = appOrigin(req, env);
  const { owner, recipients } = envelopeParties(env);
  store.addMail(recipients.map((recipient) =>
    declinedEmail({ recipient, envelope: env, signer, reason, origin })
  ));
  return deliver(
    env,
    `Emailed decline notice to ${recipients.map((r) => r.email).join(", ")}`,
    (settings) => smtp.sendDeclinedEmails(settings, { envelope: env, origin, signer, reason, owner })
  );
}

async function notifyVoided(req, env, reason) {
  const origin = appOrigin(req, env);
  const { owner, recipients } = envelopeParties(env);
  store.addMail(recipients.map((recipient) =>
    voidedEmail({ recipient, envelope: env, reason, origin, actorName: req.user.name })
  ));
  return deliver(
    env,
    `Emailed void notice to ${recipients.map((r) => r.email).join(", ")}`,
    (settings) => smtp.sendVoidedEmails(settings, { envelope: env, origin, reason, owner, actorName: req.user.name })
  );
}

async function notifyCompleted(req, env) {
  const origin = appOrigin(req, env);
  const { owner, recipients } = envelopeParties(env);
  store.addMail(recipients.map((recipient) => completedEmail({ recipient, envelope: env, origin })));
  const pdfPath = env.signedFile ? path.join(uploadsDir(), env.signedFile) : null;
  return deliver(
    env,
    `Emailed the completed PDF to ${recipients.map((r) => r.email).join(", ")}`,
    (settings) => smtp.sendCompletedEmails(settings, { envelope: env, origin, pdfPath, owner })
  );
}

// Ids arrive from the browser while a draft is edited. Keep short plain ones
// so fields stay linked to their recipient, and replace anything else.
function safeId(value) {
  return typeof value === "string" && /^[\w-]{1,64}$/.test(value) ? value : uuid();
}

// At most `max` uses per key within `windowMs`. Returns false once used up.
function limiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length >= max) {
      hits.set(key, list);
      return false;
    }
    list.push(now);
    hits.set(key, list);
    if (hits.size > 10000) {
      for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
    }
    return true;
  };
}

// New documents (uploads, samples, copies) per account, so one account can't
// fill the server's disk.
const draftLimiter = limiter(Number(process.env.DRAFTS_PER_HOUR) || 60, 60 * 60 * 1000);
function limitDrafts(req, res, next) {
  if (store.isAdmin(req.user) || draftLimiter(req.user.id)) return next();
  res.status(429).json({ error: "You've added a lot of documents in the last hour. Wait a while and try again." });
}

// How many people an account may email signing requests to in 24 hours.
// DocySign mails from the company's own address, so an account made on the
// sign-up page (someone outside the company) gets a small allowance: enough
// to send back a signed form, not enough to use DocySign to mail strangers.
const SEND_LIMIT = Number(process.env.SEND_LIMIT_PER_DAY) || 300;
const SEND_LIMIT_SELF_SIGNUP = Number(process.env.SEND_LIMIT_SELF_SIGNUP_PER_DAY) || 20;

function sendAllowance(user) {
  if (store.isAdmin(user)) return Infinity;
  const linked = ["ldap", "entra"].includes(user.linkedSource);
  return user.selfSignup && !linked ? SEND_LIMIT_SELF_SIGNUP : SEND_LIMIT;
}

function recipientsSentToday(userId, now = Date.now()) {
  return store.listEnvelopes()
    .filter((e) => e.ownerId === userId && e.sentAt && now - new Date(e.sentAt).getTime() < 24 * 60 * 60 * 1000)
    .reduce((n, e) => n + e.signers.length + (e.cc || []).length, 0);
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Sign-ups waiting for the code emailed to their address. Kept in memory: a
// restart only means asking for a new code.
const SIGNUP_CODE_TTL_MS = 15 * 60 * 1000;
const SIGNUP_CODE_TRIES = 5;
const pendingSignups = new Map();
const signupLimiter = limiter(5, 60 * 60 * 1000);
const signupConfirmLimiter = limiter(30, 15 * 60 * 1000);

function signupBlockedAnswer(blocked) {
  return blocked === "company"
    ? { error: "This email belongs to a company account. Sign in with your company username and password instead.", company: true }
    : { error: "An account with this email already exists. Sign in instead." };
}

function sweepPendingSignups() {
  const now = Date.now();
  for (const [id, p] of pendingSignups) if (now - p.at > SIGNUP_CODE_TTL_MS) pendingSignups.delete(id);
}

// Failed logins per address and email, to slow down password guessing, and
// per address alone, so one address can't try many accounts.
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const LOGIN_MAX_FAILURES_PER_IP = 50;
const loginFailures = new Map();

function loginKey(req, email) {
  return `${req.ip}|${String(email).toLowerCase()}`;
}

function loginBlocked(key, max = LOGIN_MAX_FAILURES) {
  const entry = loginFailures.get(key);
  if (!entry) return false;
  if (Date.now() - entry.first > LOGIN_WINDOW_MS) {
    loginFailures.delete(key);
    return false;
  }
  return entry.count >= max;
}

function noteLoginFailure(key) {
  const entry = loginFailures.get(key);
  if (!entry || Date.now() - entry.first > LOGIN_WINDOW_MS) {
    loginFailures.set(key, { first: Date.now(), count: 1 });
  } else {
    entry.count += 1;
  }
  if (loginFailures.size > 5000) {
    for (const [k, v] of loginFailures) {
      if (Date.now() - v.first > LOGIN_WINDOW_MS) loginFailures.delete(k);
    }
  }
}

app.get("/api/health", (_req, res) => res.json({ ok: true }));

app.get("/api/auth/options", (_req, res) => {
  res.json(directory.publicOptions());
});

app.post("/api/auth/signup", wrap(async (req, res) => {
  if (!directory.publicOptions().localSignup) {
    return res.status(403).json({ error: "Sign-up is turned off. Sign in with your company account instead." });
  }
  const name = String(req.body.name || "").trim();
  const email = String(req.body.email || "").trim();
  const password = String(req.body.password || "");
  if (name.length < 2 || name.length > 200) return res.status(400).json({ error: "Enter your full name" });
  if (!EMAIL_RE.test(email) || email.length > 254) {
    return res.status(400).json({ error: "Enter a valid email" });
  }
  if (password.length < MIN_PASSWORD) return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD} characters` });
  if (password.length > 1000) return res.status(400).json({ error: "Password is too long" });
  // Staff already have a company account: a second, password-only one would
  // not follow Active Directory.
  const blocked = store.getUserByEmail(email) ? "existing" : (await directory.ldapHasEmail(email)) ? "company" : "";
  // An optional signature drawn while signing up, saved for reuse.
  const signature = store.cleanMark(req.body.signature, "Signature") || undefined;

  // Documents are shared by email address, so an account must prove it owns
  // its address before it can see them. A signing link for this address is
  // proof (it was emailed there); otherwise a code is emailed. The very first
  // account, which sets DocySign up, and a DocySign that can't send email yet
  // need no code.
  const link = req.body.signToken ? store.getByToken(String(req.body.signToken)) : null;
  const proven = !!(link && actorOf(link).email.toLowerCase() === email.toLowerCase());
  if (proven || store.countUsers() === 0 || !smtp.isConfigured(activeSmtp())) {
    if (blocked) return res.status(blocked === "company" ? 409 : 400).json(signupBlockedAnswer(blocked));
    const user = store.createUser({ name, email, password, signature, selfSignup: true });
    const session = store.createSession(user.id);
    return res.status(201).json({ token: session.token, user: store.publicUser(user) });
  }

  if (!signupLimiter(req.ip) || !signupLimiter(`email:${email.toLowerCase()}`)) {
    return res.status(429).json({ error: "Too many sign-up attempts. Wait a few minutes and try again." });
  }
  sweepPendingSignups();
  const id = uuid();
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  const salt = crypto.randomBytes(16).toString("hex");
  pendingSignups.set(id, {
    at: Date.now(),
    name,
    email: email.toLowerCase(),
    signature: signature || undefined,
    hashed: { salt, passwordHash: store.hashPassword(password, salt) },
    codeHash: crypto.createHash("sha256").update(`${id}:${code}`).digest("hex"),
    attempts: 0,
    // An address that already has an account answers like any other here, so
    // the sign-up page can't be used to find out who has one. Only the person
    // who can read that inbox learns it, when they type the code.
    blocked,
  });
  let sent;
  try {
    sent = await smtp.sendMail(activeSmtp(), {
      to: email.toLowerCase(),
      toName: name,
      subject: `Your DocySign code is ${code}`,
      html: smtp.wrapHtml({
        intro: "Confirm your email address",
        title: `Your DocySign code is ${code}`,
        greeting: `Hello ${escapeHtml(name)},`,
        body: "Type this code on the sign-up page to finish creating your DocySign account. It works for 15 minutes. There is no link to click.",
        details: [],
        ctaLabel: "",
        ctaHref: "",
        footer: "If you didn't try to create a DocySign account, ignore this email. Nothing happens without the code.",
      }),
      text: `Your DocySign code is ${code}. Type it on the sign-up page. It works for 15 minutes.`,
    });
  } catch (err) {
    sent = { sent: false, error: err.message };
  }
  if (!sent || !sent.sent) {
    pendingSignups.delete(id);
    return res.status(502).json({ error: "The code could not be emailed. Check the address, or try again later." });
  }
  res.status(202).json({ verify: true, signupId: id, email: email.toLowerCase() });
}));

// Step 2 of signing up: the emailed code. Creates the account and signs in.
app.post("/api/auth/signup/confirm", (req, res) => {
  if (!signupConfirmLimiter(req.ip)) {
    return res.status(429).json({ error: "Too many attempts. Wait a few minutes and try again." });
  }
  const id = String((req.body && req.body.signupId) || "");
  // Codes emailed before an admin closed sign-up no longer make accounts.
  if (!directory.publicOptions().localSignup) {
    pendingSignups.delete(id);
    return res.status(403).json({ error: "Sign-up is turned off. Sign in with your company account instead." });
  }
  const typed = String((req.body && req.body.code) || "").replace(/\D/g, "");
  const pending = pendingSignups.get(id);
  if (!pending || Date.now() - pending.at > SIGNUP_CODE_TTL_MS) {
    pendingSignups.delete(id);
    return res.status(400).json({ error: "This code has expired. Start again to get a new one." });
  }
  const hash = crypto.createHash("sha256").update(`${id}:${typed}`).digest("hex");
  if (hash !== pending.codeHash) {
    pending.attempts += 1;
    if (pending.attempts >= SIGNUP_CODE_TRIES) {
      pendingSignups.delete(id);
      return res.status(400).json({ error: "Too many wrong codes. Start again to get a new one." });
    }
    return res.status(400).json({ error: "That code isn't right. Check the email and try again." });
  }
  pendingSignups.delete(id);
  if (pending.blocked) return res.status(pending.blocked === "company" ? 409 : 400).json(signupBlockedAnswer(pending.blocked));
  try {
    const user = store.createUser({ name: pending.name, email: pending.email, hashed: pending.hashed, signature: pending.signature, selfSignup: true });
    const session = store.createSession(user.id);
    res.status(201).json({ token: session.token, user: store.publicUser(user) });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.post("/api/auth/login", wrap(async (req, res) => {
  const email = String(req.body.email || "").trim();
  const password = String(req.body.password || "");
  const key = loginKey(req, email);
  const ipKey = `ip|${req.ip}`;
  if (loginBlocked(key) || loginBlocked(ipKey, LOGIN_MAX_FAILURES_PER_IP)) {
    return res.status(429).json({ error: "Too many failed attempts. Wait 15 minutes and try again." });
  }
  // DocySign's own accounts first, then the company directory.
  let user = store.verifyUser(email, password);
  if (user && user.disabled) user = null;
  const settings = directory.getSettings();
  if (!user && directory.ldapReady(settings)) {
    const person = await directory.ldapAuthenticate(email, password);
    if (person) user = store.upsertDirectoryUser({ ...person, source: "ldap" });
  }
  if (!user) {
    noteLoginFailure(key);
    noteLoginFailure(ipKey);
    return res.status(401).json({
      error: directory.ldapReady(settings) ? "Invalid username or password" : "Invalid email or password",
    });
  }
  loginFailures.delete(key);
  const session = store.createSession(user.id);
  res.json({ token: session.token, user: store.publicUser(user) });
}));

// "Sign in with Microsoft": send the browser to Microsoft, then come back.
app.get("/api/auth/entra/start", (req, res) => {
  const origin = requestOrigin(req);
  if (!directory.entraReady(directory.getSettings())) {
    return res.redirect(`${origin}/login?error=${encodeURIComponent("Microsoft sign-in is not set up.")}`);
  }
  const next = String(req.query.next || "");
  res.redirect(directory.entraStart({ origin, next: /^\/(?![\/\\])/.test(next) ? next : "" }));
});

app.get("/api/auth/entra/callback", wrap(async (req, res) => {
  // This request arrives from Microsoft, so its Referer is not ours: work out
  // our own address from where the request landed.
  const fallback = appUrl() || cleanOrigin(`${req.protocol}://${req.get("x-forwarded-host") || req.get("host")}`) || requestOrigin(req);
  const back = (origin, message) => res.redirect(`${origin}/login?error=${encodeURIComponent(message)}`);
  if (req.query.error) {
    return back(fallback, req.query.error === "access_denied" ? "Sign-in was cancelled." : "Microsoft could not sign you in.");
  }
  try {
    const result = await directory.entraFinish({ code: req.query.code, state: req.query.state });
    const settings = directory.getSettings();
    const user = store.upsertDirectoryUser({
      ...result.person,
      source: "entra",
      // While the Active Directory sync runs, it decides who has access.
      adManaged: directory.ldapReady(settings) && !!settings.ldap.bindDn,
    });
    const session = store.createSession(user.id);
    const query = new URLSearchParams({ code: directory.createHandoff(session.token) });
    if (result.next) query.set("next", result.next);
    res.redirect(`${result.origin}/auth/callback?${query}`);
  } catch (err) {
    if (!err.status) console.error(err);
    back(err.origin || fallback, err.status ? err.message : "Microsoft sign-in failed.");
  }
}));

app.post("/api/auth/exchange", (req, res) => {
  const token = directory.redeemHandoff(req.body && req.body.code);
  const session = store.getSession(token);
  const user = session && store.getUser(session.userId);
  if (!user) return res.status(400).json({ error: "That sign-in has expired. Please try again." });
  res.json({ token, user: store.publicUser(user) });
});

app.get("/api/settings/auth", auth, requireAdmin, (_req, res) => {
  res.json({ ...directory.adminView(), defaultUserFilter: directory.DEFAULT_USER_FILTER, sync: store.getDirectorySync() });
});

app.put("/api/settings/auth", auth, requireAdmin, (req, res) => {
  res.json({ ...directory.saveSettings(req.body), defaultUserFilter: directory.DEFAULT_USER_FILTER, sync: store.getDirectorySync() });
});

// The Admin switch for public sign-up. Existing accounts keep working either way.
app.put("/api/settings/auth/signup", auth, requireAdmin, (req, res) => {
  const open = req.body && req.body.open;
  if (typeof open !== "boolean") return res.status(400).json({ error: "Say whether sign-up is open" });
  const view = directory.setLocalSignup(open);
  console.log(`DocySign: public sign-up turned ${open ? "on" : "off"} by ${req.user.email}`);
  res.json({ ...view, defaultUserFilter: directory.DEFAULT_USER_FILTER, sync: store.getDirectorySync() });
});

// Creates, updates and disables accounts to match Active Directory.
app.post("/api/settings/auth/ldap/sync", auth, requireAdmin, wrap(async (_req, res) => {
  res.json(await adsync.runSync());
}));

// Lets an admin check the saved directory settings with a real account.
app.post("/api/settings/auth/ldap/test", auth, requireAdmin, wrap(async (req, res) => {
  const cfg = directory.getSettings().ldap;
  if (!cfg.url || !cfg.baseDn) return res.status(400).json({ error: "Save the directory server and search base first" });
  const person = await directory.ldapAuthenticate(req.body.username, String(req.body.password || ""), cfg);
  if (!person) return res.status(400).json({ error: "The directory did not accept that username and password." });
  res.json({ ok: true, ...person });
}));

app.post("/api/auth/logout", auth, (req, res) => {
  store.deleteSession(readToken(req));
  res.json({ ok: true });
});

app.get("/api/auth/me", auth, (req, res) => {
  res.json(store.publicUser(req.user));
});

app.post("/api/auth/password", auth, (req, res) => {
  try {
    const current = String(req.body.currentPassword || "");
    const next = String(req.body.password || "");
    if ((req.user.authSource || "local") !== "local") {
      return res.status(400).json({ error: "Your password is managed by your company directory. Change it there." });
    }
    if (!current) return res.status(400).json({ error: "Enter your current password" });
    store.changePassword(req.user.id, current, next);
    // Sign out every other device; keep the one that made the change.
    store.deleteUserSessions(req.user.id, readToken(req));
    res.json({ ok: true });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.patch("/api/auth/profile", auth, (req, res) => {
  try {
    const user = store.updateProfile(req.user.id, {
      name: req.body.name,
      signature: req.body.signature,
      initials: req.body.initials,
      skipSignaturePrompt: req.body.skipSignaturePrompt === true,
    });
    res.json(store.publicUser(user));
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.get("/api/auth/signature", auth, (req, res) => {
  res.json(store.getSignature(req.user.id));
});

// Recipient picker: contacts, DocySign accounts and the company directory.
// Directory errors are only shown to admins, who can fix them.
app.get("/api/people", auth, async (req, res, next) => {
  try {
    const result = await people.searchPeople(req.user, req.query.q);
    res.json({ people: result.people, problems: store.isAdmin(req.user) ? result.problems : [] });
  } catch (err) {
    next(err);
  }
});

app.get("/api/contacts", auth, (req, res) => {
  res.json(store.listContacts(req.user.id));
});

app.post("/api/contacts", auth, (req, res) => {
  try {
    const contact = store.createContact(req.user.id, {
      name: req.body.name,
      email: req.body.email,
      company: req.body.company,
    });
    res.status(201).json(contact);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.delete("/api/contacts/:id", auth, (req, res) => {
  const ok = store.deleteContact(req.user.id, req.params.id);
  if (!ok) return res.status(404).json({ error: "Contact not found" });
  res.json({ ok: true });
});

app.get("/api/templates", auth, (req, res) => {
  res.json(store.listTemplates(req.user.id).map((t) => ({
    id: t.id,
    title: t.title,
    fileName: t.fileName,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    signerCount: (t.signers || []).length,
    fieldCount: (t.fields || []).length,
  })));
});

app.delete("/api/templates/:id", auth, (req, res) => {
  const removed = store.deleteTemplate(req.user.id, req.params.id);
  if (!removed) return res.status(404).json({ error: "Template not found" });
  removeUpload(removed.file);
  res.json({ ok: true });
});

app.get("/api/envelopes", auth, (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase();
  const mine = store.listEnvelopes()
    .map(expireIfNeeded)
    .filter((e) => e.ownerId === req.user.id)
    .filter((e) => {
      if (!q) return true;
      return e.title.toLowerCase().includes(q)
        || e.fileName.toLowerCase().includes(q)
        || e.signers.some((s) => s.name.toLowerCase().includes(q) || s.email.toLowerCase().includes(q));
    });
  res.json(mine.map((e) => publicEnvelope(e, { includeTokens: true, viewerEmail: req.user.email })));
});

app.get("/api/inbox", auth, (req, res) => {
  const email = req.user.email;
  const items = store.listEnvelopes()
    .map(expireIfNeeded)
    .filter((e) => e.status !== "draft" && onEnvelope(e, email));
  // The sender's name lets Home group documents whose titles differ only by it.
  res.json(items.map((e) => {
    const owner = store.getUser(e.ownerId);
    return { ...publicEnvelope(e, { viewerEmail: email }), senderName: owner ? owner.name : "" };
  }));
});

app.get("/api/library", auth, (req, res) => {
  const email = req.user.email;
  const items = store.listEnvelopes().filter((e) => {
    if (e.status !== "completed") return false;
    return e.ownerId === req.user.id
      || onEnvelope(e, email)
      || (e.cc || []).some((c) => String(c.email || "").toLowerCase() === email);
  });
  res.json(items.map((e) => publicEnvelope(e, {
    includeTokens: e.ownerId === req.user.id,
    viewerEmail: email,
  })));
});

// Counts for the folders in the left menu. They follow the same rules as the
// lists on Home, so a count always matches what the folder shows.
app.get("/api/folders", auth, (req, res) => {
  const email = req.user.email.toLowerCase();
  const counts = { action: 0, waiting: 0, drafts: 0, completed: 0, closed: 0 };
  for (const raw of store.listEnvelopes()) {
    const e = expireIfNeeded(raw);
    const mine = e.ownerId === req.user.id;
    const signer = onEnvelope(e, email);
    const copied = (e.cc || []).some((c) => String(c.email || "").toLowerCase() === email);
    if (mine && e.status === "draft") counts.drafts += 1;
    if (mine && e.status === "sent") counts.waiting += 1;
    if (e.status === "completed" && (mine || signer || copied)) counts.completed += 1;
    if (["declined", "voided", "expired"].includes(e.status) && (mine || signer)) counts.closed += 1;
    if (signer && e.status === "sent") {
      // Only when it is this person's turn, exactly as the Sign button shows.
      const me = publicEnvelope(e, { viewerEmail: email }).signers
        .find((s) => s.status === "pending" && (
          (s.email.toLowerCase() === email && s.token)
          || (s.backup && s.backup.token && s.backup.email.toLowerCase() === email)
        ));
      if (me) counts.action += 1;
    }
  }
  res.json(counts);
});

app.get("/api/stats", auth, (req, res) => {
  const email = req.user.email;
  const all = store.listEnvelopes();
  const related = all.filter((e) =>
    e.ownerId === req.user.id
    || onEnvelope(e, email)
    || (e.cc || []).some((c) => String(c.email || "").toLowerCase() === email)
  );
  const signedByMe = all.filter((e) =>
    e.signers.some((s) => s.status === "signed" && (s.signedBy ? s.signedBy.email : s.email).toLowerCase() === email)
  );
  res.json({
    signedCount: signedByMe.length,
    pendingCount: related.filter((e) =>
      e.status === "sent" && e.signers.some((s) => s.email.toLowerCase() === email && s.status === "pending")
    ).length,
    completedCount: related.filter((e) => e.status === "completed").length,
    sentCount: all.filter((e) => e.ownerId === req.user.id).length,
  });
});

// The address people use to reach DocySign, used in every emailed link, and
// the address in QR codes on signed PDFs (blank: the same as the site's).
function siteView() {
  const site = store.getSiteSettings();
  const saved = cleanOrigin(site.appUrl);
  const verifyUrl = cleanOrigin(site.verifyUrl);
  return {
    appUrl: saved,
    envAppUrl: ENV_APP_URL,
    effective: saved || ENV_APP_URL,
    verifyUrl,
    verifyEffective: verifyUrl || saved || ENV_APP_URL,
  };
}

// Reads an address typed in Admin: "" clears it, null means it isn't valid.
function addressFrom(value) {
  let raw = String(value || "").trim();
  if (!raw) return "";
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  const origin = cleanOrigin(raw);
  if (!origin || new URL(raw).pathname.replace(/\/+$/, "")) return null;
  return origin;
}

// Where QR codes and verification emails point: the public verification
// address if one is set, otherwise the site's own address.
function verifyOrigin(req, env) {
  return cleanOrigin(store.getSiteSettings().verifyUrl) || appOrigin(req, env);
}

// Admin > File storage: where the PDF files are kept on this machine.
app.get("/api/settings/storage", auth, requireAdmin, (_req, res) => {
  res.json(storage.status());
});

// Moves every PDF file to another folder, then uses that folder.
app.put("/api/settings/storage", auth, requireAdmin, (req, res) => {
  const body = req.body || {};
  const result = storage.moveTo(body.folder, { removeOld: body.removeOld === true });
  console.log(`DocySign files moved by ${req.user.email}: ${result.previousFolder} -> ${result.folder} (${result.moved} files, ${result.removed} removed from the old folder)`);
  res.json(result);
});

app.get("/api/settings/site", auth, requireAdmin, (_req, res) => {
  res.json(siteView());
});

app.put("/api/settings/site", auth, requireAdmin, (req, res) => {
  const body = req.body || {};
  const patch = {};
  for (const key of ["appUrl", "verifyUrl"]) {
    if (body[key] === undefined) continue;
    const origin = addressFrom(body[key]);
    if (origin === null) {
      return res.status(400).json({ error: "Enter only the address, without a path, for example https://docysign.example.com" });
    }
    patch[key] = origin;
  }
  store.saveSiteSettings(patch);
  savedAppUrl = undefined;
  res.json(siteView());
});

// HTTPS certificate. Files are read into memory, checked, and only written to
// disk once DocySign is serving HTTPS with them.
const certUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 256 * 1024, files: 3, fields: 10 },
}).fields([{ name: "pfx", maxCount: 1 }, { name: "cert", maxCount: 1 }, { name: "key", maxCount: 1 }, { name: "chain", maxCount: 1 }]);

app.get("/api/settings/certificate", auth, requireAdmin, (_req, res) => {
  res.json(certificate.status());
});

app.post("/api/settings/certificate", auth, requireAdmin, certUpload, wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await certificate.apply({
    kind: b.kind,
    files: req.files,
    passphrase: b.passphrase,
    port: b.port,
    redirectHttp: b.redirectHttp === true || b.redirectHttp === "true",
  }));
}));

app.delete("/api/settings/certificate", auth, requireAdmin, wrap(async (_req, res) => {
  res.json(await certificate.remove());
}));

app.get("/api/settings/smtp", auth, requireAdmin, (_req, res) => {
  res.json(smtp.publicSettings(activeSmtp()));
});

app.put("/api/settings/smtp", auth, requireAdmin, (req, res) => {
  const b = req.body || {};
  const saved = store.saveSmtp({
    provider: b.provider,
    preset: b.preset,
    host: b.host,
    port: b.port,
    secure: b.secure,
    noAuth: b.noAuth,
    allowSelfSigned: b.allowSelfSigned,
    user: b.user,
    pass: b.pass,
    tenantId: b.tenantId,
    clientId: b.clientId,
    clientSecret: b.clientSecret,
    fromName: b.fromName,
    fromEmail: b.fromEmail,
  });
  res.json(smtp.publicSettings(saved));
});

app.post("/api/settings/smtp/test", auth, requireAdmin, wrap(async (req, res) => {
  const settings = activeSmtp();
  if (!smtp.isConfigured(settings)) {
    return res.status(400).json({ error: "Save your email settings first" });
  }
  const to = String(req.body.to || req.user.email || "").trim();
  if (!to) return res.status(400).json({ error: "Enter an address to test" });
  try {
    await smtp.sendTestEmail(settings, to);
    res.json({ ok: true, to });
  } catch (err) {
    res.status(400).json({ error: err.message || "The test email could not be sent" });
  }
}));

app.get("/api/admin/stats", auth, requireAdmin, (_req, res) => {
  const users = store.listUsers();
  const envelopes = store.listEnvelopes();
  const signatures = envelopes.reduce(
    (n, e) => n + e.signers.filter((s) => s.status === "signed").length,
    0
  );
  res.json({
    users: users.length,
    admins: users.filter((u) => u.role === "admin").length,
    envelopes: envelopes.length,
    drafts: envelopes.filter((e) => e.status === "draft").length,
    sent: envelopes.filter((e) => e.status === "sent").length,
    completed: envelopes.filter((e) => e.status === "completed").length,
    declined: envelopes.filter((e) => e.status === "declined").length,
    voided: envelopes.filter((e) => e.status === "voided").length,
    expired: envelopes.filter((e) => e.status === "expired").length,
    pdfsSigned: signatures,
    pdfsDelivered: envelopes.filter((e) => e.status === "completed").length,
    waiting: envelopes.filter((e) => e.status === "sent").length,
    mailSent: store.listMailAll().length,
    smtpReady: smtp.isConfigured(activeSmtp()),
  });
});

app.get("/api/admin/users", auth, requireAdmin, (_req, res) => {
  res.json(store.listUsers());
});

app.post("/api/admin/users", auth, requireAdmin, (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    const email = String(req.body.email || "").trim();
    const password = String(req.body.password || "");
    const role = req.body.role === "admin" ? "admin" : "user";
    if (name.length < 2) return res.status(400).json({ error: "Enter a full name" });
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ error: "Enter a valid email" });
    }
    if (password.length < MIN_PASSWORD) return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD} characters` });
    const user = store.createUser({ name, email, password, role });
    res.status(201).json(store.publicUser(user));
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.patch("/api/admin/users/:id", auth, requireAdmin, (req, res) => {
  try {
    const user = store.setUserRole(req.params.id, req.body.role);
    if (!user) return res.status(404).json({ error: "User not found" });
    res.json(store.publicUser(user));
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.delete("/api/admin/users/:id", auth, requireAdmin, (req, res) => {
  try {
    const ok = store.deleteUser(req.params.id, req.user.id);
    if (!ok) return res.status(404).json({ error: "User not found" });
    res.json({ ok: true });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.post("/api/admin/users/:id/password", auth, requireAdmin, (req, res) => {
  try {
    const user = store.setPassword(req.params.id, req.body.password);
    if (!user) return res.status(404).json({ error: "User not found" });
    store.deleteUserSessions(user.id, user.id === req.user.id ? readToken(req) : null);
    res.json({ ok: true });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.get("/api/admin/envelopes", auth, requireAdmin, (_req, res) => {
  const items = store.listEnvelopes().map((e) => ({
    id: e.id,
    title: e.title,
    status: e.status,
    ownerId: e.ownerId,
    fileName: e.fileName,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
    completedAt: e.completedAt,
    sentAt: e.sentAt,
    signers: e.signers.map((s) => ({
      name: s.name,
      email: s.email,
      status: s.status,
      role: s.role,
    })),
  }));
  res.json(items);
});

app.get("/api/mail", auth, (req, res) => {
  res.json(store.listMail(req.user.email));
});

app.get("/api/mail/:id", auth, (req, res) => {
  const msg = store.getMail(req.params.id);
  if (!msg || msg.to !== req.user.email) return res.status(404).json({ error: "Message not found" });
  store.markMailRead(msg.id);
  res.json({ ...msg, read: true });
});

app.post("/api/mail/:id/read", auth, (req, res) => {
  const msg = store.getMail(req.params.id);
  if (!msg || msg.to !== req.user.email) return res.status(404).json({ error: "Message not found" });
  store.markMailRead(msg.id);
  res.json({ ok: true });
});

app.get("/api/envelopes/:id", auth, (req, res) => {
  let env = store.getEnvelope(req.params.id);
  if (!env) return res.status(404).json({ error: "Envelope not found" });
  env = expireIfNeeded(env);
  if (!canView(env, req.user)) return res.status(403).json({ error: "Not allowed" });
  const owner = store.getUser(env.ownerId);
  res.json({
    ...publicEnvelope(env, {
      includeTokens: env.ownerId === req.user.id,
      viewerEmail: req.user.email,
    }),
    ownerName: owner ? owner.name : "",
  });
});

function sendPdf(res, filePath) {
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: "File missing" });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("Cache-Control", "private, no-store");
  res.sendFile(filePath);
}

app.get("/api/envelopes/:id/file", auth, (req, res) => {
  const env = store.getEnvelope(req.params.id);
  if (!env) return res.status(404).json({ error: "Envelope not found" });
  if (!canView(env, req.user)) return res.status(403).json({ error: "Not allowed" });
  const filePath = env.status === "completed" && env.signedFile
    ? path.join(uploadsDir(), env.signedFile)
    : path.join(uploadsDir(), env.file);
  sendPdf(res, filePath);
});

app.get("/api/envelopes/:id/original", auth, (req, res) => {
  const env = store.getEnvelope(req.params.id);
  if (!env) return res.status(404).json({ error: "Envelope not found" });
  if (!canView(env, req.user)) return res.status(403).json({ error: "Not allowed" });
  sendPdf(res, path.join(uploadsDir(), env.file));
});

// Turns pages of a draft, e.g. a landscape page that shows sideways. Fields
// already on those pages move with them. Body: { page } (1-based; leave it
// out for every page) and { by } (90 clockwise, -90 anticlockwise, or 180).
app.post("/api/envelopes/:id/rotate", auth, wrap(async (req, res) => {
  const env = store.getEnvelope(req.params.id);
  if (!env) return res.status(404).json({ error: "Envelope not found" });
  if (env.ownerId !== req.user.id) return res.status(403).json({ error: "Not allowed" });
  if (env.status !== "draft") return res.status(400).json({ error: "Only pages of a draft can be turned." });
  const by = Number(req.body && req.body.by);
  if (![90, -90, 180, 270].includes(by)) return res.status(400).json({ error: "Turn pages by 90, -90 or 180 degrees." });
  const page = req.body && req.body.page != null ? Number(req.body.page) : null;
  if (page !== null && !(Number.isInteger(page) && page >= 1)) return res.status(400).json({ error: "Invalid page number." });
  const next = `${uuid()}.pdf`;
  let turned;
  try {
    turned = await rotatePages(path.join(uploadsDir(), env.file), path.join(uploadsDir(), next), page ? [page] : [], by);
  } catch (err) {
    removeUpload(next);
    return res.status(400).json({ error: `The pages could not be turned: ${err.message}` });
  }
  if (!turned.length) {
    removeUpload(next);
    return res.status(400).json({ error: "The document has no such page." });
  }
  const previous = env.file;
  env.file = next;
  env.fields = (env.fields || []).map((f) => (turned.includes(f.page) ? rotateField(f, by) : f));
  env.updatedAt = new Date().toISOString();
  store.saveEnvelope(env);
  removeUpload(previous);
  res.json({ file: env.file, fields: env.fields, turned });
}));

function downloadName(env) {
  const base = String(env.title || "document").replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || "document";
  return base + (env.status === "completed" && env.signedFile ? "_signed.pdf" : ".pdf");
}

app.get("/api/envelopes/:id/download", auth, (req, res) => {
  const env = store.getEnvelope(req.params.id);
  if (!env) return res.status(404).json({ error: "Envelope not found" });
  if (!canView(env, req.user)) return res.status(403).json({ error: "Not allowed" });
  const fileName = env.status === "completed" && env.signedFile ? env.signedFile : env.file;
  const filePath = path.join(uploadsDir(), fileName);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: "File missing" });
  res.download(filePath, downloadName(env));
});

function copyPdf(filename) {
  const ext = path.extname(filename) || ".pdf";
  const next = `${uuid()}${ext}`;
  fs.copyFileSync(path.join(uploadsDir(), filename), path.join(uploadsDir(), next));
  return next;
}

function newEnvelope(req, { title, file, fileName, message }) {
  const envelope = {
    id: uuid(),
    ownerId: req.user.id,
    title,
    file,
    fileName,
    status: "draft",
    message: message || "",
    signingOrder: false,
    reminderDays: DEFAULT_REMINDER_DAYS,
    expiresAt: null,
    cc: [],
    signers: [{
      id: uuid(),
      name: req.user.name,
      email: req.user.email,
      role: "signer",
      order: 1,
      status: "pending",
      token: uuid(),
      signedAt: null,
    }],
    fields: [],
    audit: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  return envelope;
}

app.post("/api/envelopes/sample", auth, limitDrafts, wrap(async (req, res) => {
  const bytes = await createSampleContract();
  const filename = `${uuid()}.pdf`;
  fs.writeFileSync(path.join(uploadsDir(), filename), bytes);
  const envelope = newEnvelope(req, {
    title: "Mutual Non-Disclosure Agreement",
    file: filename,
    fileName: "mutual-nda.pdf",
    message: "Please review the NDA and sign in the fields assigned to you.",
  });
  envelope.pageCount = 1;
  envelope.signers.push({
    id: uuid(),
    name: "",
    email: "",
    role: "approver",
    order: 2,
    status: "pending",
    token: uuid(),
    signedAt: null,
  });
  addAudit(envelope, req.user.name, "Created envelope from sample NDA");
  store.saveEnvelope(envelope);
  res.status(201).json(publicEnvelope(envelope, { includeTokens: true, viewerEmail: req.user.email }));
}));

app.post("/api/envelopes", auth, limitDrafts, upload.single("file"), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "PDF file is required" });
  let info;
  try {
    // Reject files that could not be stamped later, before anyone signs them.
    info = await inspectPdf(req.file.path);
  } catch (err) {
    removeUpload(req.file.filename);
    return res.status(400).json({ error: err.message });
  }
  const fileName = decodeFileName(req.file.originalname);
  const title = String(req.body.title || fileName.replace(/\.pdf$/i, "")).trim().slice(0, 200) || "Untitled";
  const envelope = newEnvelope(req, {
    title,
    file: req.file.filename,
    fileName,
  });
  envelope.pageCount = info.pageCount;
  addAudit(envelope, req.user.name, "Created envelope and uploaded document");
  store.saveEnvelope(envelope);
  res.status(201).json(publicEnvelope(envelope, { includeTokens: true, viewerEmail: req.user.email }));
}));

const FIELD_TYPES = ["signature", "initials", "name", "date", "text", "checkbox"];
const MAX_FIELDS = 500;
const MAX_SIGNERS = 50;

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// Keeps only fields that belong to a recipient on this envelope and sit
// inside the page, so nothing can be stamped off-page or onto a missing page.
function normalizeFields(fields, signers, pageCount) {
  const signerIds = new Set(signers.map((s) => s.id));
  const seen = new Set();
  const maxPage = pageCount > 0 ? pageCount : 10000;
  return fields
    .filter((f) => f && typeof f === "object" && signerIds.has(f.signerId))
    .slice(0, MAX_FIELDS)
    .map((f) => {
      const type = FIELD_TYPES.includes(f.type) ? f.type : "signature";
      const w = clamp(f.w, 1, 100, type === "checkbox" ? 4 : 22);
      const h = clamp(f.h, 1, 100, type === "checkbox" ? 4 : 8);
      let id = safeId(f.id);
      if (seen.has(id)) id = uuid();
      seen.add(id);
      return {
        id,
        type,
        signerId: f.signerId,
        page: Math.round(clamp(f.page, 1, maxPage, 1)),
        x: clamp(f.x, 0, 100 - w, 0),
        y: clamp(f.y, 0, 100 - h, 0),
        w,
        h,
        required: f.required !== false,
        value: "",
        ...(typeof f.repeatOf === "string" && /^[\w-]{1,64}$/.test(f.repeatOf) ? { repeatOf: f.repeatOf } : {}),
      };
    });
}

// "Sign on every page": each signature and initials box is repeated on every
// other page in the same spot. The copies are made here from the boxes the
// sender placed, have ids "<box id>-p<page>" and point back with repeatOf;
// the signing page fills a box and its copies in one go.
const EVERY_PAGE_TYPES = ["signature", "initials"];
function applyEveryPage(env) {
  const placed = (env.fields || []).filter((f) => !f.repeatOf);
  const pages = Number(env.pageCount) || 1;
  if (!env.signEveryPage || pages < 2) {
    env.fields = placed;
    return env;
  }
  const out = [];
  for (const f of placed) {
    out.push(f);
    if (!EVERY_PAGE_TYPES.includes(f.type)) continue;
    for (let page = 1; page <= pages; page++) {
      if (page !== f.page) out.push({ ...f, id: `${f.id}-p${page}`, page, repeatOf: f.id, value: "" });
    }
  }
  env.fields = out.slice(0, MAX_FIELDS);
  return env;
}

function normalizeSigners(signers, existing) {
  const known = new Map((existing || []).map((s) => [s.id, s]));
  const seen = new Set();
  return signers
    .filter((s) => s && typeof s === "object")
    .slice(0, MAX_SIGNERS)
    .map((s, i) => {
      let id = safeId(s.id);
      if (seen.has(id)) id = uuid();
      seen.add(id);
      const previous = known.get(id);
      return {
        id,
        name: String(s.name || "").trim().slice(0, 200),
        email: String(s.email || "").trim().toLowerCase().slice(0, 254),
        role: s.role === "approver" ? "approver" : "signer",
        order: Number.isFinite(s.order) ? s.order : i + 1,
        status: "pending",
        // Signing links are secrets: they are only ever generated here.
        token: previous ? previous.token : uuid(),
        signedAt: null,
        backup: freshBackup(s.backup),
      };
    });
}

// A date picked in the browser means "through the end of that day".
function parseExpiry(value) {
  const text = String(value).trim();
  const d = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T23:59:59.999Z`) : new Date(text);
  return Number.isNaN(d.getTime()) ? null : d;
}

app.put("/api/envelopes/:id", auth, (req, res) => {
  const env = store.getEnvelope(req.params.id);
  if (!env) return res.status(404).json({ error: "Envelope not found" });
  if (env.ownerId !== req.user.id) return res.status(403).json({ error: "Not allowed" });
  if (env.status !== "draft") {
    return res.status(400).json({ error: "Only draft envelopes can be edited" });
  }
  const { title, message, signers, fields, signingOrder, expiresAt, cc, verifyCopies, signEveryPage, reminderDays, backupAfterDays } = req.body || {};
  if (backupAfterDays !== undefined) {
    if (!BACKUP_CHOICES.includes(backupAfterDays)) return res.status(400).json({ error: "Choose when the backup signer is asked" });
    env.backupAfterDays = backupAfterDays;
  }
  if (typeof signEveryPage === "boolean") env.signEveryPage = signEveryPage;
  if (reminderDays !== undefined) {
    if (!REMINDER_CHOICES.includes(reminderDays)) return res.status(400).json({ error: "Choose how often to send reminders" });
    env.reminderDays = reminderDays;
  }
  if (typeof title === "string") env.title = title.trim().slice(0, 200) || env.title;
  if (typeof message === "string") env.message = message.slice(0, 5000);
  if (typeof signingOrder === "boolean") env.signingOrder = signingOrder;
  if (verification.COPY_MODES.includes(verifyCopies)) env.verifyCopies = verifyCopies;
  if (expiresAt === null || expiresAt === "") env.expiresAt = null;
  else if (typeof expiresAt === "string") {
    const d = parseExpiry(expiresAt);
    if (!d) return res.status(400).json({ error: "Invalid expiration date" });
    env.expiresAt = d.toISOString();
  }
  if (cc !== undefined) env.cc = normalizeCc(cc);
  if (Array.isArray(signers)) {
    env.signers = normalizeSigners(signers, env.signers);
    // Fields of removed recipients go with them.
    env.fields = normalizeFields(env.fields || [], env.signers, env.pageCount);
  }
  // Copies for "sign on every page" are made here, not taken from the browser.
  if (Array.isArray(fields)) env.fields = normalizeFields(fields.filter((f) => !(f && f.repeatOf)), env.signers, env.pageCount);
  applyEveryPage(env);
  const last = (env.audit || [])[env.audit.length - 1];
  const action = "Updated recipients and fields";
  if (last && last.actor === req.user.name && last.action === action) last.at = new Date().toISOString();
  else addAudit(env, req.user.name, action);
  store.saveEnvelope(env);
  res.json(publicEnvelope(env, { includeTokens: true, viewerEmail: req.user.email }));
});

function sendProblem(env) {
  if (!env.signers.length) return "Add at least one signer";
  if (env.signers.some((s) => !s.name || !s.email)) return "Every signer needs a name and email";
  const bad = env.signers.find((s) => !EMAIL_RE.test(s.email));
  if (bad) return `${bad.email} is not a valid email address`;
  const emails = env.signers.map((s) => s.email.toLowerCase());
  const repeated = emails.find((e, i) => emails.indexOf(e) !== i);
  if (repeated) return `${repeated} is listed more than once. Each recipient needs their own email address.`;
  for (const s of env.signers) {
    const b = s.backup;
    if (!b) continue;
    if (!b.name || !b.email) return `${s.name || s.email}'s backup needs a name and email`;
    if (!EMAIL_RE.test(b.email)) return `${b.email} is not a valid email address`;
    if (emails.includes(b.email.toLowerCase())) {
      return `${b.email} is already a recipient, so they can't also be a backup. Choose someone else as ${s.name}'s backup.`;
    }
  }
  if (!env.fields.length) return "Place at least one field";
  const idle = env.signers.find((s) => s.role !== "approver" && !env.fields.some((f) => f.signerId === s.id));
  if (idle) return `${idle.name} has nothing to sign. Place a field for them or change them to an approver.`;
  if (env.expiresAt && new Date(env.expiresAt).getTime() <= Date.now()) {
    return "The expiration date has already passed";
  }
  return "";
}

app.post("/api/envelopes/:id/send", auth, wrap(async (req, res) => {
  let env = store.getEnvelope(req.params.id);
  if (!env) return res.status(404).json({ error: "Envelope not found" });
  if (env.ownerId !== req.user.id) return res.status(403).json({ error: "Not allowed" });
  if (env.status !== "draft") return res.status(400).json({ error: "Already sent" });
  const problem = sendProblem(env);
  if (problem) return res.status(400).json({ error: problem });
  const allowance = sendAllowance(req.user);
  const adding = env.signers.length + (env.cc || []).length;
  if (recipientsSentToday(req.user.id) + adding > allowance) {
    return res.status(429).json({
      error: `You can send to ${allowance} people a day from this account, and this would go over. Try again tomorrow, or ask an admin.`,
    });
  }
  env.status = "sent";
  env.sentAt = new Date().toISOString();
  env.origin = requestOrigin(req);
  addAudit(env, req.user.name, `Sent for signature to ${env.signers.map((s) => s.name).join(", ")}`);
  store.saveEnvelope(env);
  env = await notifySend(req, env, recipientsToNotify(env));
  if ((env.cc || []).length) env = await notifyCc(req, env);
  res.json(publicEnvelope(env, { includeTokens: true, viewerEmail: req.user.email }));
}));

app.post("/api/envelopes/:id/void", auth, wrap(async (req, res) => {
  let env = store.getEnvelope(req.params.id);
  if (!env) return res.status(404).json({ error: "Envelope not found" });
  if (env.ownerId !== req.user.id) return res.status(403).json({ error: "Not allowed" });
  expireIfNeeded(env);
  if (env.status !== "sent") return res.status(400).json({ error: "Only in-flight envelopes can be voided" });
  const reason = String((req.body && req.body.reason) || "").trim().slice(0, 500);
  env.status = "voided";
  env.voidedAt = new Date().toISOString();
  env.voidReason = reason;
  addAudit(env, req.user.name, reason ? `Voided the envelope. Reason: ${reason}` : "Voided the envelope");
  store.saveEnvelope(env);
  env = await notifyVoided(req, env, reason);
  res.json(publicEnvelope(env, { includeTokens: true, viewerEmail: req.user.email }));
}));

app.post("/api/envelopes/:id/duplicate", auth, limitDrafts, (req, res) => {
  const env = store.getEnvelope(req.params.id);
  if (!env) return res.status(404).json({ error: "Envelope not found" });
  if (!canView(env, req.user)) return res.status(403).json({ error: "Not allowed" });
  if (env.ownerId !== req.user.id) return res.status(403).json({ error: "Only the sender can duplicate" });
  const copy = {
    id: uuid(),
    ownerId: req.user.id,
    title: `${env.title} (copy)`.slice(0, 200),
    file: copyPdf(env.file),
    fileName: env.fileName,
    pageCount: env.pageCount,
    status: "draft",
    message: env.message || "",
    signingOrder: !!env.signingOrder,
    verifyCopies: verification.copyMode(env.verifyCopies),
    signEveryPage: !!env.signEveryPage,
    reminderDays: REMINDER_CHOICES.includes(env.reminderDays) ? env.reminderDays : DEFAULT_REMINDER_DAYS,
    expiresAt: null,
    cc: (env.cc || []).map((c) => ({ ...c, id: uuid() })),
    signers: env.signers.map((s, i) => ({
      id: uuid(),
      name: s.name,
      email: s.email,
      role: s.role,
      order: s.order || i + 1,
      status: "pending",
      token: uuid(),
      signedAt: null,
      backup: freshBackup(s.backup),
    })),
    backupAfterDays: backupDays(env),
    fields: [],
    audit: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const idMap = {};
  env.signers.forEach((s, i) => { idMap[s.id] = copy.signers[i].id; });
  copy.fields = (env.fields || []).map((f) => ({
    ...f,
    id: uuid(),
    signerId: idMap[f.signerId] || copy.signers[0].id,
    value: "",
  }));
  applyEveryPage(copy);
  addAudit(copy, req.user.name, `Duplicated from “${env.title}”`);
  store.saveEnvelope(copy);
  res.status(201).json(publicEnvelope(copy, { includeTokens: true, viewerEmail: req.user.email }));
});

app.post("/api/envelopes/:id/template", auth, (req, res) => {
  const env = store.getEnvelope(req.params.id);
  if (!env) return res.status(404).json({ error: "Envelope not found" });
  if (env.ownerId !== req.user.id) return res.status(403).json({ error: "Not allowed" });
  const title = String((req.body && req.body.title) || env.title || "Untitled template").trim().slice(0, 200);
  const template = {
    id: uuid(),
    ownerId: req.user.id,
    title,
    file: copyPdf(env.file),
    fileName: env.fileName,
    pageCount: env.pageCount,
    message: env.message || "",
    signingOrder: !!env.signingOrder,
    signEveryPage: !!env.signEveryPage,
    reminderDays: REMINDER_CHOICES.includes(env.reminderDays) ? env.reminderDays : DEFAULT_REMINDER_DAYS,
    cc: (env.cc || []).map((c) => ({ name: c.name, email: c.email })),
    backupAfterDays: backupDays(env),
    signers: env.signers.map((s, i) => ({
      name: s.name,
      email: s.email,
      role: s.role,
      order: s.order || i + 1,
      backup: freshBackup(s.backup),
    })),
    fields: (env.fields || []).filter((f) => !f.repeatOf).map((f) => ({
      type: f.type,
      signerIndex: Math.max(0, env.signers.findIndex((s) => s.id === f.signerId)),
      page: f.page,
      x: f.x,
      y: f.y,
      w: f.w,
      h: f.h,
      required: f.required !== false,
    })),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  store.saveTemplate(template);
  res.status(201).json({
    id: template.id,
    title: template.title,
    fileName: template.fileName,
    createdAt: template.createdAt,
    updatedAt: template.updatedAt,
    signerCount: template.signers.length,
    fieldCount: template.fields.length,
  });
});

app.post("/api/templates/:id/use", auth, limitDrafts, (req, res) => {
  const tpl = store.getTemplate(req.params.id);
  if (!tpl || tpl.ownerId !== req.user.id) return res.status(404).json({ error: "Template not found" });
  const envelope = newEnvelope(req, {
    title: tpl.title,
    file: copyPdf(tpl.file),
    fileName: tpl.fileName,
    message: tpl.message,
  });
  envelope.pageCount = tpl.pageCount;
  envelope.signingOrder = !!tpl.signingOrder;
  envelope.signEveryPage = !!tpl.signEveryPage;
  envelope.reminderDays = REMINDER_CHOICES.includes(tpl.reminderDays) ? tpl.reminderDays : DEFAULT_REMINDER_DAYS;
  envelope.cc = (tpl.cc || []).map((c) => ({ id: uuid(), name: c.name, email: c.email }));
  envelope.signers = (tpl.signers || []).map((s, i) => ({
    id: uuid(),
    name: s.name,
    email: s.email,
    role: s.role === "approver" ? "approver" : "signer",
    order: s.order || i + 1,
    status: "pending",
    token: uuid(),
    signedAt: null,
    backup: freshBackup(s.backup),
  }));
  envelope.backupAfterDays = backupDays(tpl);
  if (!envelope.signers.length) {
    envelope.signers = [{
      id: uuid(),
      name: req.user.name,
      email: req.user.email,
      role: "signer",
      order: 1,
      status: "pending",
      token: uuid(),
      signedAt: null,
    }];
  }
  envelope.fields = normalizeFields(
    (tpl.fields || []).map((f) => ({
      ...f,
      id: uuid(),
      signerId: envelope.signers[Math.min(f.signerIndex || 0, envelope.signers.length - 1)].id,
    })),
    envelope.signers,
    envelope.pageCount
  );
  applyEveryPage(envelope);
  addAudit(envelope, req.user.name, `Started envelope from template “${tpl.title}”`);
  store.saveEnvelope(envelope);
  res.status(201).json(publicEnvelope(envelope, { includeTokens: true, viewerEmail: req.user.email }));
});

app.delete("/api/envelopes/:id", auth, (req, res) => {
  const env = store.getEnvelope(req.params.id);
  if (!env) return res.status(404).json({ error: "Envelope not found" });
  if (env.ownerId !== req.user.id) return res.status(403).json({ error: "Not allowed" });
  expireIfNeeded(env);
  if (env.status === "sent") {
    // Deleting would leave recipients with dead links and no explanation.
    return res.status(400).json({ error: "This envelope is out for signature. Void it first, then delete it." });
  }
  store.deleteEnvelope(env.id);
  removeUpload(env.file);
  removeUpload(env.signedFile);
  // Verified copies stamped for people who asked for one.
  for (const r of (env.verify && env.verify.requests) || []) removeUpload(r.copyFile);
  res.json({ ok: true });
});

function clientInfo(req) {
  return {
    ip: String(req.ip || "").replace(/^::ffff:/, "") || "unknown",
    userAgent: String(req.headers["user-agent"] || "").slice(0, 300),
  };
}

app.get("/api/sign/:token", (req, res) => {
  const found = store.getByToken(req.params.token);
  if (!found) return res.status(404).json({ error: "Signing link is invalid" });
  const envelope = expireIfNeeded(found.envelope);
  const signer = found.signer;
  if (envelope.status === "draft") {
    return res.status(400).json({ error: "This envelope has not been sent yet" });
  }
  const turn = currentSigner(envelope);
  const waitingOnPrior = !!(envelope.signingOrder && envelope.status === "sent" && turn && turn.id !== signer.id && signer.status === "pending");
  const actor = actorOf(found);
  // The one opening it: the recipient, or their backup.
  const seen = found.asBackup ? signer.backup : signer;
  const live = !found.asBackup || signer.backup.status === "active";
  if (envelope.status === "sent" && signer.status === "pending" && !waitingOnPrior && live && !seen.viewedAt) {
    seen.viewedAt = new Date().toISOString();
    addAudit(envelope, actor.name, `Opened the document${found.asBackup ? ` as ${signer.name}'s backup` : ""} (IP ${clientInfo(req).ip})`);
    store.saveEnvelope(envelope);
  }
  const b = signer.backup;
  let shownStatus = waitingOnPrior ? "waiting" : signer.status;
  if (found.asBackup && signer.status === "pending" && b.status === "returned") shownStatus = "returned";
  const owner = store.getUser(envelope.ownerId);
  res.json({
    envelopeId: envelope.id,
    title: envelope.title,
    senderName: owner ? owner.name : "",
    message: envelope.message,
    status: envelope.status,
    fileName: envelope.fileName,
    signingOrder: !!envelope.signingOrder,
    waitingOnPrior,
    currentSigner: turn ? { id: turn.id, name: turn.name } : null,
    expiresAt: envelope.expiresAt || null,
    hasAccount: !!store.getUserByEmail(actor.email),
    declineReason: envelope.declineReason || "",
    voidReason: envelope.voidReason || "",
    signer: {
      id: signer.id,
      name: actor.name,
      email: actor.email,
      role: signer.role,
      status: shownStatus,
      signedAt: signer.signedAt,
    },
    // Set when this link is a backup's: whose place they are signing in.
    standingInFor: found.asBackup ? { name: signer.name, email: signer.email } : null,
    // Who signed this part, when it was the recipient's backup.
    signedBy: signer.signedBy || null,
    // The recipient's backup, so the recipient can see who it is and whether
    // they have been asked.
    backup: !found.asBackup && b && b.email ? { name: b.name, status: b.status, activatedAt: b.activatedAt || null } : null,
    fields: envelope.fields.filter((f) => f.signerId === signer.id),
    allSigners: envelope.signers.map((s) => ({
      id: s.id,
      name: s.name,
      role: s.role,
      status: s.status,
      order: s.order,
    })),
  });
});

function signingFile(env) {
  return env.status === "completed" && env.signedFile ? env.signedFile : env.file;
}

app.get("/api/sign/:token/file", (req, res) => {
  const found = store.getByToken(req.params.token);
  if (!found || found.envelope.status === "draft") {
    return res.status(404).json({ error: "Signing link is invalid" });
  }
  sendPdf(res, path.join(uploadsDir(), signingFile(found.envelope)));
});

app.get("/api/sign/:token/download", (req, res) => {
  const found = store.getByToken(req.params.token);
  if (!found || found.envelope.status === "draft") {
    return res.status(404).json({ error: "Signing link is invalid" });
  }
  const env = found.envelope;
  const filePath = path.join(uploadsDir(), signingFile(env));
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: "File missing" });
  res.download(filePath, downloadName(env));
});

app.post("/api/envelopes/:id/remind", auth, wrap(async (req, res) => {
  let env = store.getEnvelope(req.params.id);
  if (!env) return res.status(404).json({ error: "Envelope not found" });
  if (env.ownerId !== req.user.id) return res.status(403).json({ error: "Not allowed" });
  expireIfNeeded(env);
  if (env.status !== "sent") return res.status(400).json({ error: "Reminders are only for envelopes still waiting on signatures" });
  const signerId = req.body && req.body.signerId ? String(req.body.signerId) : "";
  const turn = currentSigner(env);
  const pending = env.signers.filter((s) => {
    if (s.status !== "pending") return false;
    if (signerId && s.id !== signerId) return false;
    if (env.signingOrder && turn && s.id !== turn.id) return false;
    return true;
  });
  if (!pending.length) return res.status(400).json({ error: "No pending recipients to remind" });
  // One reminder an hour per person, however often the button is pressed.
  const fresh = pending.filter((s) => Date.now() - lastEmailedAt(env, s) >= MANUAL_REMINDER_GAP_MS);
  if (!fresh.length) {
    return res.status(429).json({ error: "They were emailed less than an hour ago. Try again later." });
  }
  pending.splice(0, pending.length, ...fresh);
  const now = new Date().toISOString();
  env.lastRemindedAt = now;
  pending.forEach((s) => { s.lastRemindedAt = now; });
  const backups = pending.filter((s) => s.backup && s.backup.status === "active" && s.backup.token);
  backups.forEach((s) => { s.backup.lastRemindedAt = now; });
  const names = [...pending.map((s) => s.name || s.email), ...backups.map((s) => `${s.backup.name} (backup)`)];
  addAudit(env, req.user.name, `Sent a reminder to ${names.join(", ")}`);
  store.saveEnvelope(env);
  env = await notifyRemind(req, env, pending);
  if (backups.length) env = await notifyBackups(req, env, env.signers.filter((s) => backups.some((x) => x.id === s.id)), "reminder");
  res.json(publicEnvelope(env, { includeTokens: true, viewerEmail: req.user.email }));
}));

// ---------------------------------------------------------- Automatic reminders
// A sent envelope can remind whoever still has to sign every N days (the
// sender picks N, or turns it off). Counted from the last email that person
// got, whether the request, a reminder from the sender or an earlier
// automatic one, so nobody gets two close together. Each person gets at most
// AUTO_REMINDER_MAX of them, so a forgotten envelope can't mail someone forever.
const DAY_MS = 24 * 60 * 60 * 1000;
const REMINDER_CHOICES = [0, 1, 2, 3, 7];
const DEFAULT_REMINDER_DAYS = 3;
const AUTO_REMINDER_MAX = 5;
const REMINDER_CHECK_MS = 60 * 60 * 1000;
const MANUAL_REMINDER_GAP_MS = 60 * 60 * 1000;

function lastEmailedAt(env, signer) {
  const times = [signer.lastRemindedAt, signer.notifiedAt, env.sentAt]
    .map((t) => (t ? new Date(t).getTime() : 0));
  return Math.max(...times);
}

function remindersDue(env, now) {
  if (env.status !== "sent" || !env.reminderDays) return [];
  // No reminders once the envelope has passed its expiry date.
  if (env.expiresAt && new Date(env.expiresAt).getTime() <= now) return [];
  return recipientsToNotify(env).filter((s) =>
    s.status === "pending"
    && (s.autoReminders || 0) < AUTO_REMINDER_MAX
    && now - lastEmailedAt(env, s) >= env.reminderDays * DAY_MS
  );
}

let remindersRunning = false;
async function runAutoReminders(now = Date.now()) {
  if (remindersRunning) return { sent: 0 };
  remindersRunning = true;
  let sent = 0;
  try {
    for (const listed of store.listEnvelopes()) {
      let env = expireIfNeeded(store.getEnvelope(listed.id));
      if (!env) continue;
      // Links in the email need the site's address; without one, wait.
      if (!appUrl() && !cleanOrigin(env.origin)) continue;
      // Backups first: a recipient who is away gets their backup asked.
      await runHandOvers(env, now);
      env = store.getEnvelope(listed.id);
      if (!env) continue;
      const at = new Date(now).toISOString();
      const backups = backupRemindersDue(env, now);
      if (backups.length) {
        backups.forEach((s) => {
          s.backup.lastRemindedAt = at;
          s.backup.autoReminders = (s.backup.autoReminders || 0) + 1;
        });
        addAudit(env, "DocySign", `Sent an automatic reminder to backup ${backups.map((s) => s.backup.name || s.backup.email).join(", ")}`);
        store.saveEnvelope(env);
        try {
          await notifyBackups({}, env, backups, "reminder");
        } catch (err) {
          console.error("Automatic reminder to a backup failed:", err.message);
        }
        sent += backups.length;
        env = store.getEnvelope(listed.id);
      }
      const due = remindersDue(env, now);
      if (!due.length) continue;
      const ids = new Set(due.map((s) => s.id));
      env.signers.forEach((s) => {
        if (!ids.has(s.id)) return;
        s.lastRemindedAt = at;
        s.autoReminders = (s.autoReminders || 0) + 1;
      });
      env.lastRemindedAt = at;
      addAudit(env, "DocySign", `Sent an automatic reminder to ${due.map((s) => s.name || s.email).join(", ")}`);
      store.saveEnvelope(env);
      try {
        await notifyRemind({}, env, env.signers.filter((s) => ids.has(s.id)));
      } catch (err) {
        console.error("Automatic reminder failed:", err.message);
      }
      sent += due.length;
    }
  } catch (err) {
    console.error("Automatic reminders stopped:", err.message);
  } finally {
    remindersRunning = false;
  }
  return { sent };
}

function startReminderSchedule() {
  const timer = setInterval(() => { runAutoReminders(); }, REMINDER_CHECK_MS);
  timer.unref();
  // A first check shortly after start, so a restart doesn't delay them an hour.
  setTimeout(() => { runAutoReminders(); }, 60 * 1000).unref();
}

// Why this recipient (or their backup) cannot act on the envelope right now, or "".
function closedReason(envelope, signer, asBackup = false) {
  expireIfNeeded(envelope);
  if (envelope.status === "completed") return "Document is already completed";
  if (envelope.status === "declined") return "This envelope was declined and is closed";
  if (envelope.status === "expired") return "This envelope has expired";
  if (envelope.status === "voided") return "This envelope was voided";
  if (envelope.status !== "sent") return "Document is not awaiting signatures";
  const byBackup = !!(signer.signedBy && signer.signedBy.backup);
  if (signer.status === "signed") {
    if (asBackup) return byBackup ? "You already signed this document" : `${signer.name} has already signed it themselves`;
    return byBackup ? `${signer.signedBy.name}, your backup, already signed this for you` : "You already signed this document";
  }
  if (signer.status === "declined") return "You declined this document";
  if (asBackup && (!signer.backup || signer.backup.status !== "active")) return `You handed this back to ${signer.name}`;
  return "";
}

// ------------------------------------------------- Bringing in backup signers
// When each recipient was first asked: the request email, or the sending.
function askedAt(env, signer) {
  return new Date(signer.notifiedAt || env.sentAt || 0).getTime();
}

// Recipients whose backup should be asked now: it is their turn, they haven't
// signed within the envelope's backup delay, and the backup hasn't been asked.
function handOversDue(env, now) {
  if (env.status !== "sent") return [];
  if (env.expiresAt && new Date(env.expiresAt).getTime() <= now) return [];
  return recipientsToNotify(env).filter((s) =>
    s.status === "pending"
    && s.backup && s.backup.email && s.backup.status === "waiting"
    && now - askedAt(env, s) >= backupDays(env) * DAY_MS
  );
}

// Emails a backup their own signing link, for the recipient they stand in for.
async function notifyBackups(req, env, signers, kind = "request") {
  const origin = appOrigin(req, env);
  const { senderName, senderEmail } = senderOf(req, env);
  const pairs = signers.filter((s) => s.backup && s.backup.token).map((s) => ({
    recipient: backupRecipient(s),
    envelope: forBackup(env, s),
  }));
  if (!pairs.length) return env;
  const build = kind === "reminder" ? reminderEmail : requestEmail;
  store.addMail(pairs.map(({ recipient, envelope }) => build({ senderName, senderEmail, signer: recipient, envelope, origin })));
  const sendAll = kind === "reminder" ? smtp.sendReminderEmails : smtp.sendRequestEmails;
  return deliver(
    env,
    `${kind === "reminder" ? "Sent a reminder to backup" : "Emailed signing request to backup"} ${pairs.map((p) => p.recipient.email).join(", ")}`,
    async (settings) => {
      const results = [];
      for (const { recipient, envelope } of pairs) {
        results.push(...await sendAll(settings, { senderName, senderEmail, envelope, origin, signers: [recipient] }));
      }
      return results;
    }
  );
}

// Asks the backups whose recipients haven't signed in time. Returns how many.
async function runHandOvers(env, now) {
  const due = handOversDue(env, now);
  if (!due.length) return 0;
  const at = new Date(now).toISOString();
  for (const s of due) {
    s.backup.status = "active";
    s.backup.token = uuid();
    s.backup.activatedAt = at;
    s.backup.lastRemindedAt = null;
    s.backup.autoReminders = 0;
    const days = backupDays(env);
    addAudit(env, "DocySign", `${s.name} hadn't signed after ${days} day${days === 1 ? "" : "s"}, so it went to their backup, ${s.backup.name} (${s.backup.email}). Either of them can sign now.`);
  }
  store.saveEnvelope(env);
  try {
    await notifyBackups({}, env, due);
  } catch (err) {
    console.error("Emailing a backup signer failed:", err.message);
  }
  return due.length;
}

// Backups who have been asked and should get a reminder now, on the same
// schedule as the recipient's own reminders.
function backupRemindersDue(env, now) {
  if (env.status !== "sent" || !env.reminderDays) return [];
  if (env.expiresAt && new Date(env.expiresAt).getTime() <= now) return [];
  return recipientsToNotify(env).filter((s) => {
    const b = s.backup;
    if (s.status !== "pending" || !b || b.status !== "active" || !b.token) return false;
    const last = Math.max(new Date(b.lastRemindedAt || 0).getTime(), new Date(b.activatedAt || 0).getTime());
    return (b.autoReminders || 0) < AUTO_REMINDER_MAX && now - last >= env.reminderDays * DAY_MS;
  });
}

// One signing or declining request per envelope at a time, so a double click
// cannot complete it twice while the PDF is being stamped.
const busyEnvelopes = new Set();

function exclusive(handler) {
  return wrap(async (req, res) => {
    const found = store.getByToken(req.params.token);
    if (!found) return res.status(404).json({ error: "Signing link is invalid" });
    const id = found.envelope.id;
    if (busyEnvelopes.has(id)) {
      return res.status(409).json({ error: "This document is being updated. Try again in a moment." });
    }
    busyEnvelopes.add(id);
    try {
      await handler(req, res, found);
    } finally {
      busyEnvelopes.delete(id);
    }
  });
}

// A backup can give the document back to the recipient they stand in for,
// say because that person is back. The recipient is asked again; the backup's
// link then says it was handed back.
app.post("/api/sign/:token/hand-back", exclusive(async (req, res, found) => {
  const { envelope, signer } = found;
  if (!found.asBackup) return res.status(400).json({ error: "Only a backup signer can hand a document back" });
  const closed = closedReason(envelope, signer, true);
  if (closed) return res.status(400).json({ error: closed });
  const backup = signer.backup;
  backup.status = "returned";
  backup.returnedAt = new Date().toISOString();
  addAudit(envelope, backup.name, `Handed the document back to ${signer.name} (IP ${clientInfo(req).ip})`);
  store.saveEnvelope(envelope);
  const from = mailRequest(req);
  const id = envelope.id;
  sendLater("Emailing the recipient after a hand-back", () => {
    const latest = store.getEnvelope(id);
    const again = latest && latest.signers.find((s) => s.id === signer.id);
    if (!latest || latest.status !== "sent" || !again || again.status !== "pending") return null;
    // Reminders count from now; the note goes in the email only.
    again.notifiedAt = new Date().toISOString();
    store.saveEnvelope(latest);
    const note = `${backup.name}, your backup for this document, handed it back to you to sign.`;
    const shown = { ...latest, message: latest.message ? `${note}\n\n${latest.message}` : note };
    const origin = appOrigin(from, latest);
    const { senderName, senderEmail } = senderOf(from, latest);
    store.addMail([requestEmail({ senderName, senderEmail, signer: again, envelope: shown, origin })]);
    return deliver(latest, `Emailed signing request to ${again.email} again`, (settings) =>
      smtp.sendRequestEmails(settings, { senderName, senderEmail, envelope: shown, origin, signers: [again] }));
  });
  res.json({ ok: true, handedBack: true });
}));

app.post("/api/sign/:token/decline", exclusive(async (req, res, found) => {
  let { envelope } = found;
  const { signer } = found;
  if (found.asBackup) {
    return res.status(400).json({ error: `As ${signer.name}'s backup you can sign it or hand it back. Only ${signer.name} can decline it.` });
  }
  const closed = closedReason(envelope, signer);
  if (closed) return res.status(400).json({ error: closed });
  const reason = String((req.body && req.body.reason) || "").trim().slice(0, 500);
  const now = new Date().toISOString();
  signer.status = "declined";
  signer.declinedAt = now;
  envelope.status = "declined";
  envelope.declinedAt = now;
  envelope.declineReason = reason;
  addAudit(
    envelope,
    signer.name,
    `${reason ? `Declined to sign. Reason: ${reason}` : "Declined to sign"} (IP ${clientInfo(req).ip})`
  );
  store.saveEnvelope(envelope);
  const from = mailRequest(req);
  sendLater("Emailing the decline notice", () => notifyDeclined(from, envelope, signer, reason));
  res.json({ ok: true, declined: true, status: envelope.status });
}));

const IMAGE_VALUE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/;
const MAX_IMAGE_VALUE = 2 * 1024 * 1024;
const MAX_TEXT_VALUE = 500;

// Validates one submitted value and returns what to store, or throws.
function fieldValue(field, raw) {
  if (field.type === "checkbox") {
    const on = raw === true || raw === "true" || raw === "Yes";
    if (field.required && !on) throw httpError(400, "A required checkbox is unchecked");
    return on ? "Yes" : "No";
  }
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) {
    if (field.required) throw httpError(400, `Missing required field: ${field.type}`);
    return "";
  }
  if (field.type === "signature" || field.type === "initials") {
    if (value.length > MAX_IMAGE_VALUE || !IMAGE_VALUE.test(value)) {
      throw httpError(400, `The ${field.type} could not be read. Draw or type it again.`);
    }
    return value;
  }
  return value.slice(0, MAX_TEXT_VALUE);
}

// Records one recipient's signature and moves the envelope on: the next
// signer's turn, or the signed PDF once everyone has signed. Returns the JSON
// to send, or throws an error with a status. `how` is added to the audit line.
async function signAs(req, found, values, how = "") {
  let { envelope } = found;
  const { signer } = found;
  const closed = closedReason(envelope, signer, found.asBackup);
  if (closed) throw httpError(400, closed);
  const turn = currentSigner(envelope);
  if (envelope.signingOrder && turn && turn.id !== signer.id) {
    throw httpError(400, `It is ${turn.name}'s turn to sign first`);
  }

  // Check every value before changing anything, so a bad one leaves the
  // envelope as it was.
  const mine = envelope.fields.filter((f) => f.signerId === signer.id);
  const checked = mine.map((field) => fieldValue(field, values[field.id]));
  mine.forEach((field, i) => { field.value = checked[i]; });

  const client = clientInfo(req);
  signer.status = "signed";
  signer.signedAt = new Date().toISOString();
  signer.signedIp = client.ip;
  signer.signedUserAgent = client.userAgent;
  // Signed while signed in as themselves (company, Microsoft or DocySign
  // account), or with the emailed link only. Shown on the verification page.
  // Who actually signed: the recipient, or their backup in their place.
  const actor = actorOf(found);
  signer.signedBy = found.asBackup ? { name: actor.name, email: actor.email, backup: true } : null;
  signer.signedVia = verification.signedVia(signedInUser(req), actor);
  const verb = signer.role === "approver" ? "Approved the document" : "Signed the document";
  addAudit(
    envelope,
    actor.name,
    `${verb}${found.asBackup ? ` for ${signer.name}, as their backup` : ""}${how} (IP ${client.ip})`
  );

  const allDone = envelope.signers.every((s) => s.status === "signed");
  if (allDone) {
    envelope.status = "completed";
    envelope.completedAt = new Date().toISOString();
    envelope.signedFile = `${envelope.id}-signed.pdf`;
    addAudit(envelope, "DocySign", "All parties signed. Signed PDF ready.");
    // Every page of the signed PDF carries a QR code to check it with.
    const code = verification.newCode();
    const verifyUrl = `${verifyOrigin(req, envelope)}/verify/${code}`;
    try {
      const signedPath = path.join(uploadsDir(), envelope.signedFile);
      await stampEnvelope(envelope, path.join(uploadsDir(), envelope.file), signedPath, { url: verifyUrl, code });
      envelope.verify = { code, createdAt: new Date().toISOString(), hash: sha256(fs.readFileSync(signedPath)), requests: [] };
    } catch (err) {
      // Nothing has been saved yet, so the envelope is still waiting on this
      // signer and they can try again.
      console.error(`Could not stamp envelope ${envelope.id}:`, err);
      throw httpError(500, "The signed PDF could not be created: " + err.message);
    }
  }

  store.saveEnvelope(envelope);
  const from = mailRequest(req);
  const id = envelope.id;
  if (allDone) {
    sendLater("Emailing the completed PDF", () => notifyCompleted(from, store.getEnvelope(id) || envelope));
  } else if (envelope.signingOrder) {
    const nextId = (currentSigner(envelope) || {}).id;
    // Asks the next person, on the latest copy, if it is still their turn.
    if (nextId) sendLater("Emailing the next signer", () => {
      const latest = store.getEnvelope(id);
      const next = latest && latest.status === "sent" ? currentSigner(latest) : null;
      return next && next.id === nextId ? notifySend(from, latest, [next]) : null;
    });
  }
  return { ok: true, completed: allDone, signerStatus: "signed" };
}

app.post("/api/sign/:token", exclusive(async (req, res, found) => {
  const submitted = req.body && req.body.values;
  const values = submitted && typeof submitted === "object" && !Array.isArray(submitted) ? submitted : {};
  res.json(await signAs(req, found, values));
}));

// What a field gets when several documents are signed at once, or null when
// the person has to fill it in themselves.
function batchValue(field, { signature, initials, date, name }) {
  if (field.type === "signature") return signature || null;
  if (field.type === "initials") return initials || null;
  if (field.type === "date") return date;
  if (field.type === "name") return name;
  if (field.type === "checkbox") return field.required ? null : "No";
  return field.required ? null : "";
}

const MAX_BATCH = 50;

// Signs several documents for the signed-in person in one go, with their
// saved signature (or the one they adopt here). Documents that need more
// than a signature, a date and a name are left for them to sign one by one.
app.post("/api/sign-batch", auth, wrap(async (req, res) => {
  const body = req.body || {};
  const tokens = Array.isArray(body.tokens) ? [...new Set(body.tokens.map(String))] : [];
  if (!tokens.length) return res.status(400).json({ error: "Choose at least one document" });
  if (tokens.length > MAX_BATCH) return res.status(400).json({ error: `Sign at most ${MAX_BATCH} documents at a time` });
  if (body.agree !== true) return res.status(400).json({ error: "Confirm you have reviewed the documents" });

  const saved = store.getSignature(req.user.id);
  const mark = (raw, fallback) => {
    const v = typeof raw === "string" ? raw.trim() : "";
    if (v && (v.length > MAX_IMAGE_VALUE || !IMAGE_VALUE.test(v))) throw httpError(400, "The signature could not be read. Draw or type it again.");
    return v || fallback || "";
  };
  const fill = {
    signature: mark(body.signature, saved.signature),
    initials: mark(body.initials, saved.initials),
    date: String(body.date || "").trim().slice(0, 40) || new Date().toLocaleDateString("en-US"),
    name: "",
  };
  // The audit trail says it was signed from the list, not page by page.
  // The page sends a long list a few at a time and says how long it was.
  const total = Number.isInteger(body.total) && body.total >= tokens.length && body.total <= 500 ? body.total : tokens.length;
  const how = total > 1 ? `, one of ${total} signed together` : ", signed from the Home list";

  const results = [];
  for (const token of tokens) {
    const found = store.getByToken(token);
    const me = req.user.email.toLowerCase();
    if (!found || actorOf(found).email.toLowerCase() !== me) {
      results.push({ token, ok: false, error: "This document isn't waiting for your signature" });
      continue;
    }
    const { envelope, signer } = found;
    const entry = { token, envelopeId: envelope.id, title: envelope.title };
    if (busyEnvelopes.has(envelope.id)) {
      results.push({ ...entry, ok: false, error: "This document is being updated. Try again in a moment." });
      continue;
    }
    const values = {};
    let missing = "";
    for (const field of envelope.fields.filter((f) => f.signerId === signer.id)) {
      const v = batchValue(field, { ...fill, name: actorOf(found).name });
      if (v === null) { missing = field.type; break; }
      values[field.id] = v;
    }
    if (missing) {
      const what = missing === "signature" || missing === "initials" ? `your ${missing}` : "fields to fill in";
      results.push({ ...entry, ok: false, needsOwn: true, error: `Needs ${what}: sign it on its own` });
      continue;
    }
    busyEnvelopes.add(envelope.id);
    try {
      const done = await signAs(req, found, values, how);
      results.push({ ...entry, ok: true, completed: done.completed });
    } catch (err) {
      if (!err.status || err.status >= 500) console.error(err);
      results.push({ ...entry, ok: false, error: err.status && err.status < 500 ? err.message : (err.message || "Could not sign") });
    } finally {
      busyEnvelopes.delete(envelope.id);
    }
  }
  res.json({ signed: results.filter((r) => r.ok).length, results });
}));

verification.register(app, {
  store,
  smtp,
  auth,
  wrap,
  addAudit,
  appOrigin,
  verifyOrigin,
  activeSmtp,
  uploadsDir,
  httpError,
});

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// In production the built frontend is served from here too, so one process
// and one port run the whole app.
if (fs.existsSync(path.join(FRONTEND_DIST, "index.html"))) {
  // Built files carry a hash of their content in the name, so a new build
  // gets new names and browsers can keep these for a year.
  app.use("/assets", express.static(path.join(FRONTEND_DIST, "assets"), { maxAge: "365d", immutable: true, fallthrough: false }));
  app.use(express.static(FRONTEND_DIST, { index: false, maxAge: "1h" }));
  app.get("*", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(FRONTEND_DIST, "index.html"));
  });
}

app.use((err, req, res, _next) => {
  if (res.headersSent) return;
  let status = err.status || err.statusCode;
  if (!status) status = err.name === "MulterError" ? 400 : 500;
  let message = err.message || "Request failed";
  if (err.code === "LIMIT_FILE_SIZE") {
    message = req.path.startsWith("/api/settings/certificate")
      ? "Certificate files are at most 256 KB."
      : "That PDF is larger than 20 MB";
  }
  if (status >= 500) {
    console.error(err);
    // Errors raised on purpose carry a status and a message meant for people.
    if (!err.status) message = "Something went wrong on the server";
  }
  res.status(status).json({ error: message });
});

async function start() {
  try {
    const opened = await store.initWithRetry();
    storage.ensure();
    console.log(`DocySign files: ${storage.current()}`);
    console.log(
      opened.storage === "sql"
        ? "DocySign data: SQL Server (DOCYSIGN_SQL_CONNECTION)"
        : `DocySign data: ${opened.file}`
    );
  } catch (err) {
    console.error(`Could not open the DocySign data: ${err.message}`);
    process.exit(1);
  }
  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`DocySign API listening on ${PORT}`);
  });
  adsync.startSchedule();
  startReminderSchedule();
  certificate.start();
  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(`Port ${PORT} is already in use. Stop whatever is using it, or set PORT in .env to another port.`);
    } else {
      console.error(`Could not start on port ${PORT}: ${err.message}`);
    }
    process.exit(1);
  });

  // Give changes still on their way to SQL Server a moment to land.
  let stopping = false;
  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`DocySign: ${signal} received, saving and stopping.`);
    server.close();
    certificate.stop();
    const giveUp = setTimeout(() => {
      const { pending } = store.storageStatus();
      if (pending) console.error(`DocySign: stopped with ${pending} change(s) not saved to SQL Server.`);
      process.exit(1);
    }, 10000);
    store.close().then(
      () => { clearTimeout(giveUp); process.exit(0); },
      (err) => { console.error(err); process.exit(1); }
    );
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
}

if (require.main === module) start();

module.exports = { app, runAutoReminders, mailSettled };
