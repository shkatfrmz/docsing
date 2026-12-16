// Document verification. Every completed document gets a code (printed with a
// QR code on each page of the signed PDF). Anyone with the code can:
//   - see that the document was signed through DocySign, by whom and when;
//   - check that a copy they hold is exactly the signed file (by fingerprint);
//   - ask for a copy of the signed document, after confirming their email.
// The sender decides per document whether copies are sent automatically,
// after their approval, or never.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const { stampVerifiedCopy } = require("./pdf");

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // no 0/O, 1/I
const COPY_MODES = ["auto", "manual", "none"];
const DEFAULT_COPY_MODE = "manual";
const EMAIL_CODE_TTL_MS = 15 * 60 * 1000;
const EMAIL_CODE_TRIES = 5;
const DOWNLOAD_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_REQUESTS_PER_DOCUMENT = 500;
const RESEND_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_RESENDS = 5;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function newCode() {
  const bytes = crypto.randomBytes(12);
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % 32]).join("");
  return `DS-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

// Accepts the code however it was typed: lower case, spaces, no dashes.
function normalizeCode(raw) {
  let s = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.startsWith("DS")) s = s.slice(2);
  if (s.length !== 12) return "";
  if ([...s].some((ch) => !CODE_ALPHABET.includes(ch))) return "";
  return `DS-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

function copyMode(value) {
  return COPY_MODES.includes(value) ? value : DEFAULT_COPY_MODE;
}

// an***@labnet.local: enough to recognise, not enough to harvest.
function maskEmail(email) {
  const [local, domain] = String(email || "").split("@");
  if (!domain) return "";
  const keep = local.length <= 2 ? 1 : 2;
  return `${local.slice(0, keep)}***@${domain}`;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function text(value, max) {
  return String(value || "").trim().slice(0, max);
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// A few requests a minute per address, so codes can't be guessed or the
// mail service flooded.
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

/**
 * How a signer proved who they were when signing: "ldap" (company account),
 * "entra" (Microsoft), "local" (DocySign account) or "link" (the emailed
 * signing link only).
 */
function signedVia(user, signer) {
  if (!user || user.email.toLowerCase() !== signer.email.toLowerCase()) return "link";
  const source = user.lastSignInSource || user.authSource || "local";
  return ["ldap", "entra", "local"].includes(source) ? source : "local";
}

function register(app, deps) {
  const { store, smtp, auth, wrap, addAudit, appOrigin, verifyOrigin, activeSmtp, uploadsDir, httpError } = deps;
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1 } });
  const lookups = limiter(60, 10 * 60 * 1000);
  const asks = limiter(5, 60 * 60 * 1000);
  const confirms = limiter(20, 15 * 60 * 1000);
  const resends = limiter(5, 60 * 60 * 1000);

  function findByCode(code) {
    if (!code) return null;
    return store.listEnvelopes().find((e) => e.verify && e.verify.code === code) || null;
  }

  function verifyUrl(req, env, code) {
    return `${verifyOrigin(req, env)}/verify/${code}`;
  }

  function limited(check, req, res) {
    if (check(req.ip)) return false;
    res.status(429).json({ error: "Too many attempts. Wait a few minutes and try again." });
    return true;
  }

  // The latest copy of the envelope with this request, so nothing saved in
  // the meantime is lost.
  function withRequest(envId, requestId, change) {
    const env = store.getEnvelope(envId);
    if (!env || !env.verify) return null;
    const request = (env.verify.requests || []).find((r) => r.id === requestId);
    if (!request) return null;
    const result = change(env, request);
    store.saveEnvelope(env);
    return { env, request, result };
  }

  function publicRequest(r) {
    return {
      id: r.id,
      name: r.name,
      email: r.email,
      company: r.company,
      reason: r.reason,
      status: r.status,
      auto: !!r.auto,
      createdAt: r.createdAt,
      confirmedAt: r.confirmedAt || null,
      decidedAt: r.decidedAt || null,
      decidedBy: r.decidedBy || null,
      downloads: r.downloads || 0,
      ref: r.copyRef || null,
      resends: r.resends || 0,
    };
  }

  async function send(message) {
    const settings = activeSmtp();
    if (!smtp.isConfigured(settings)) return { sent: false, skipped: true };
    try {
      return await smtp.sendMail(settings, message);
    } catch (err) {
      return { sent: false, error: err.message };
    }
  }

  function signedFilePath(env) {
    return env.signedFile ? path.join(uploadsDir(), env.signedFile) : null;
  }

  function downloadName(env) {
    return `${(env.title || "document").replace(/[^\w.-]+/g, "_")}_signed.pdf`;
  }

  // The file a requester gets: their stamped copy, or the signed original for
  // requests approved before copies were stamped.
  function copyFilePath(env, r) {
    if (r.copyFile) {
      const file = path.join(uploadsDir(), r.copyFile);
      if (fs.existsSync(file)) return file;
    }
    return signedFilePath(env);
  }

  function newRef() {
    const chars = [...crypto.randomBytes(8)].map((b) => CODE_ALPHABET[b % 32]).join("");
    return `VC-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
  }

  // Emails a download link (valid 7 days) with the copy attached.
  async function emailCopy(req, env, r, token, again) {
    const link = `${verifyOrigin(req, env)}/api/verify/download/${token}`;
    const page = verifyUrl(req, env, env.verify.code);
    const file = copyFilePath(env, r);
    const owner = store.getUser(env.ownerId);
    const html = smtp.wrapHtml({
      intro: again ? "Your copy, sent again" : "Your copy",
      title: `Your copy of “${escapeHtml(env.title)}”`,
      greeting: `Hello ${escapeHtml(r.name)},`,
      body: `${again ? "As you asked, here is your copy again. " : ""}You asked for a copy of this document on its {{BRAND}} page. It is attached, marked with your name. Everyone named below signed it electronically, and it has not been changed since. You can also download it from the link below for the next 7 days.`,
      details: [
        { label: "Document", value: escapeHtml(env.title) },
        { label: "Completed", value: new Date(env.completedAt).toUTCString() },
        owner ? { label: "Sent by", value: escapeHtml(owner.name) } : null,
        { label: "Document no.", value: escapeHtml(env.verify.code) },
        { label: "Copy ref", value: escapeHtml(r.copyRef || "") },
      ],
      ctaLabel: "Download your copy",
      ctaHref: link,
      footer: `You received this because you asked for a copy at ${escapeHtml(page)}. If you lose it, open that page and choose “Send my copy again”.`,
    });
    const result = await send({
      to: r.email,
      toName: r.name,
      onBehalfOf: owner && owner.name,
      replyTo: owner && owner.email,
      replyToName: owner && owner.name,
      subject: `Your copy of “${env.title}”${again ? " (sent again)" : ""}`,
      html,
      text: `“${env.title}” was verified by DocySign. Download your copy (valid 7 days): ${link}\nCheck it again: ${page}`,
      attachments: file && fs.existsSync(file) ? [{ filename: downloadName(env), path: file, contentType: "application/pdf" }] : [],
    });
    if (!result.sent) {
      withRequest(env.id, r.id, (e) => addAudit(e, "DocySign", `Could not email the verified copy to ${r.email}${result.error ? `: ${result.error}` : ""}`));
    }
    return { link, emailed: !!result.sent };
  }

  // Approves a confirmed request: stamps a copy with the requester's name,
  // then emails it with a download link valid for 7 days.
  async function approve(req, envId, requestId, { auto, by }) {
    const current = store.getEnvelope(envId);
    const pending = current && current.verify && (current.verify.requests || []).find((r) => r.id === requestId);
    if (!pending || pending.status !== "pending") return null;

    const issuedAt = new Date().toISOString();
    const ref = newRef();
    const copyFile = `${envId}-copy-${requestId}.pdf`;
    let copyHash = null;
    try {
      copyHash = await stampVerifiedCopy(signedFilePath(current), path.join(uploadsDir(), copyFile), {
        issuedTo: pending.name,
        issuedAt,
        ref,
      });
    } catch (err) {
      // Send the signed original rather than nothing.
      console.error(`Could not stamp a verified copy for ${envId}:`, err);
    }

    const token = crypto.randomBytes(24).toString("hex");
    const done = withRequest(envId, requestId, (env, r) => {
      if (r.status !== "pending") return false;
      r.status = "approved";
      r.auto = !!auto;
      r.decidedAt = issuedAt;
      r.decidedBy = auto ? "Automatic" : by;
      r.downloadToken = token;
      r.downloadExpires = new Date(Date.now() + DOWNLOAD_TTL_MS).toISOString();
      if (copyHash) {
        r.copyFile = copyFile;
        r.copyHash = copyHash;
        r.copyRef = ref;
      }
      addAudit(env, auto ? "DocySign" : by, `${auto ? "Automatically sent" : "Approved and sent"} a verified copy to ${r.name} <${r.email}>${copyHash ? ` (ref ${ref})` : ""}`);
      return true;
    });
    if (!done || !done.result) {
      if (copyHash) fs.rmSync(path.join(uploadsDir(), copyFile), { force: true });
      return null;
    }
    return emailCopy(req, done.env, done.request, token, false);
  }

  async function tellOwner(req, env, request) {
    const owner = store.getUser(env.ownerId);
    if (!owner) return;
    const origin = appOrigin(req, env);
    const link = `${origin}/envelope/${env.id}`;
    const who = `${request.name}${request.company ? ` (${request.company})` : ""}`;
    store.addMail([{
      id: crypto.randomUUID(),
      to: owner.email.toLowerCase(),
      toName: owner.name,
      fromName: "DocySign",
      fromEmail: "docs@docysign.app",
      subject: `Verification request: “${env.title}”`,
      preview: `${who} asked for a verified copy.`,
      body: `${who}, ${request.email}, asked for a verified copy of “${env.title}”.${request.reason ? ` Reason: ${request.reason}` : ""} Open the document to approve or deny the request.`,
      type: "verify-request",
      envelopeId: env.id,
      envelopeTitle: env.title,
      link,
      createdAt: new Date().toISOString(),
      read: false,
    }]);
    await send({
      to: owner.email,
      toName: owner.name,
      subject: `Verification request: “${env.title}”`,
      html: smtp.wrapHtml({
        intro: "Verification request",
        title: `${escapeHtml(who)} wants a verified copy`,
        greeting: `Hello ${escapeHtml(owner.name)},`,
        body: "Someone confirmed their email address and asked for a verified copy of a document you sent. Approve to email them the signed PDF, or deny the request.",
        details: [
          { label: "Document", value: escapeHtml(env.title) },
          { label: "Requested by", value: `${escapeHtml(who)} &lt;${escapeHtml(request.email)}&gt;` },
          { label: "Reason", value: escapeHtml(request.reason) },
        ],
        ctaLabel: "Review the request",
        ctaHref: link,
        footer: "To send copies without asking you, open the document and choose “Send copies automatically”.",
      }),
      text: `${who} <${request.email}> asked for a verified copy of “${env.title}”. Review: ${link}`,
    });
  }

  // ------------------------------------------------------------ public

  app.get("/api/verify/:code", (req, res) => {
    if (limited(lookups, req, res)) return;
    const env = findByCode(normalizeCode(req.params.code));
    if (!env) return res.status(404).json({ error: "No document has this verification code. Check the code and try again." });
    const owner = store.getUser(env.ownerId);
    res.json({
      code: env.verify.code,
      title: env.title,
      status: env.status,
      completedAt: env.completedAt,
      sender: owner ? { name: owner.name, email: maskEmail(owner.email) } : null,
      signers: [...env.signers]
        .sort((a, b) => (a.order || 0) - (b.order || 0))
        .map((s) => ({
          name: s.name,
          email: maskEmail(s.email),
          role: s.role,
          signedAt: s.signedAt || null,
          via: s.signedVia || "link",
          // Signed by their backup, in their place.
          signedBy: s.signedBy && s.signedBy.backup
            ? { name: s.signedBy.name, email: maskEmail(s.signedBy.email) }
            : null,
        })),
      fingerprint: env.verify.hash,
      copies: copyMode(env.verifyCopies),
    });
  });

  // Is this file exactly the signed document? The browser sends the file's
  // SHA-256 when it can work it out itself, or else the file.
  app.post("/api/verify/:code/check", upload.single("file"), (req, res) => {
    if (limited(lookups, req, res)) return;
    const env = findByCode(normalizeCode(req.params.code));
    if (!env) return res.status(404).json({ error: "No document has this verification code." });
    let hash = "";
    if (req.file) hash = sha256(req.file.buffer);
    else if (req.body && /^[a-f0-9]{64}$/i.test(String(req.body.sha256 || ""))) hash = String(req.body.sha256).toLowerCase();
    else return res.status(400).json({ error: "Choose the PDF to check." });
    if (hash === env.verify.hash) return res.json({ match: true, kind: "original", fingerprint: hash });
    const issued = (env.verify.requests || []).find((r) => r.status === "approved" && r.copyHash === hash);
    if (issued) {
      return res.json({
        match: true,
        kind: "copy",
        fingerprint: hash,
        issuedTo: issued.name,
        issuedAt: issued.decidedAt,
        ref: issued.copyRef,
      });
    }
    res.json({ match: false, fingerprint: hash });
  });

  // Lost the email? Anyone whose request was approved can have a new link sent
  // to the same address, for 90 days. The answer is the same whether or not
  // the address has a copy, so it can't be used to find out who asked.
  app.post("/api/verify/:code/resend", wrap(async (req, res) => {
    if (limited(resends, req, res)) return;
    const env = findByCode(normalizeCode(req.params.code));
    if (!env) return res.status(404).json({ error: "No document has this verification code." });
    const email = text(req.body && req.body.email, 254).toLowerCase();
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Enter a valid email" });
    const answer = { ok: true, message: `If ${email} was sent a verified copy of this document, a new download link is on its way to it.` };
    if (copyMode(env.verifyCopies) === "none") return res.json(answer);

    const latest = (env.verify.requests || [])
      .filter((r) => r.status === "approved" && r.email === email)
      .sort((a, b) => new Date(b.decidedAt) - new Date(a.decidedAt))[0];
    if (!latest || Date.now() - new Date(latest.decidedAt).getTime() > RESEND_WINDOW_MS) return res.json(answer);
    if ((latest.resends || 0) >= MAX_RESENDS) {
      return res.status(429).json({ error: "This copy has been sent again too many times. Ask for a new copy instead." });
    }
    const token = crypto.randomBytes(24).toString("hex");
    const done = withRequest(env.id, latest.id, (e, r) => {
      r.resends = (r.resends || 0) + 1;
      r.downloadToken = token;
      r.downloadExpires = new Date(Date.now() + DOWNLOAD_TTL_MS).toISOString();
      addAudit(e, "DocySign", `Sent the verified copy again to ${r.name} <${r.email}> (IP ${req.ip})`);
      return true;
    });
    if (done) await emailCopy(req, done.env, done.request, token, true);
    res.json(answer);
  }));

  // Step 1 of asking for a copy: details, then a 6-digit code by email.
  app.post("/api/verify/:code/requests", wrap(async (req, res) => {
    if (limited(asks, req, res)) return;
    const env = findByCode(normalizeCode(req.params.code));
    if (!env) return res.status(404).json({ error: "No document has this verification code." });
    if (copyMode(env.verifyCopies) === "none") {
      return res.status(403).json({ error: "The sender doesn't share copies of this document. You can still check a copy you already have." });
    }
    const name = text(req.body && req.body.name, 200);
    const email = text(req.body && req.body.email, 254).toLowerCase();
    const company = text(req.body && req.body.company, 200);
    const reason = text(req.body && req.body.reason, 500);
    if (name.length < 2) return res.status(400).json({ error: "Enter your full name" });
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Enter a valid email" });
    if (!smtp.isConfigured(activeSmtp())) {
      return res.status(503).json({ error: "This DocySign can't send email yet, so copies can't be requested. Ask the sender for a copy." });
    }
    if ((env.verify.requests || []).length >= MAX_REQUESTS_PER_DOCUMENT) {
      return res.status(429).json({ error: "This document has had too many requests. Ask the sender for a copy." });
    }

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    const id = crypto.randomUUID();
    const fresh = store.getEnvelope(env.id);
    fresh.verify.requests = fresh.verify.requests || [];
    fresh.verify.requests.push({
      id,
      name,
      email,
      company,
      reason,
      status: "unconfirmed",
      createdAt: new Date().toISOString(),
      codeHash: sha256(`${id}:${code}`),
      codeExpires: new Date(Date.now() + EMAIL_CODE_TTL_MS).toISOString(),
      attempts: 0,
      ip: req.ip,
    });
    store.saveEnvelope(fresh);

    const result = await send({
      to: email,
      toName: name,
      subject: `Your confirmation code is ${code}`,
      html: smtp.wrapHtml({
        intro: "Confirm your email address",
        title: `Your confirmation code is ${code}`,
        greeting: `Hello ${escapeHtml(name)},`,
        body: `You asked for a copy of “${escapeHtml(env.title)}”. To confirm this is your email address, type the code above on the page where you asked. It works for 15 minutes. There is no link to click.`,
        details: [],
        ctaLabel: "",
        ctaHref: "",
        footer: "If you didn't ask for a copy, ignore this email. Nothing happens without the code.",
      }),
      text: `Your confirmation code is ${code}. It works for 15 minutes.`,
    });
    if (!result.sent) {
      return res.status(502).json({ error: "The code could not be emailed. Check the address, or try again later." });
    }
    res.status(201).json({ requestId: id, email });
  }));

  // Step 2: the emailed code. Then the copy is sent at once (automatic) or
  // the sender is asked (manual).
  app.post("/api/verify/:code/requests/:id/confirm", wrap(async (req, res) => {
    if (limited(confirms, req, res)) return;
    const env = findByCode(normalizeCode(req.params.code));
    if (!env) return res.status(404).json({ error: "No document has this verification code." });
    const typed = String((req.body && req.body.code) || "").replace(/\D/g, "");
    let failure = null;
    const done = withRequest(env.id, req.params.id, (e, r) => {
      if (r.status !== "unconfirmed") {
        failure = [400, "This request was already confirmed."];
        return false;
      }
      if (Date.now() > new Date(r.codeExpires).getTime()) {
        failure = [400, "The code has expired. Start again to get a new one."];
        return false;
      }
      if (r.attempts >= EMAIL_CODE_TRIES) {
        failure = [429, "Too many wrong codes. Start again to get a new one."];
        return false;
      }
      if (sha256(`${r.id}:${typed}`) !== r.codeHash) {
        r.attempts += 1;
        failure = [400, "That code isn't right. Check the email and try again."];
        return false;
      }
      r.status = "pending";
      r.confirmedAt = new Date().toISOString();
      delete r.codeHash;
      addAudit(e, `${r.name} <${r.email}>`, `Asked for a verified copy${r.company ? ` (${r.company})` : ""}${r.reason ? `. Reason: ${r.reason}` : ""} (IP ${r.ip})`);
      return true;
    });
    if (!done) return res.status(404).json({ error: "Request not found. Start again." });
    if (!done.result) return res.status(failure[0]).json({ error: failure[1] });

    if (copyMode(done.env.verifyCopies) === "auto") {
      const approved = await approve(req, env.id, req.params.id, { auto: true });
      if (approved) return res.json({ status: "approved", download: approved.link, emailed: approved.emailed });
    }
    await tellOwner(req, done.env, done.request);
    res.json({ status: "pending" });
  }));

  app.get("/api/verify/download/:token", (req, res) => {
    const token = String(req.params.token || "");
    if (!/^[a-f0-9]{48}$/.test(token)) return res.status(404).json({ error: "This download link is not valid." });
    let found = null;
    for (const env of store.listEnvelopes()) {
      const r = env.verify && (env.verify.requests || []).find((x) => x.downloadToken === token);
      if (r) {
        found = { env, r };
        break;
      }
    }
    if (!found || found.r.status !== "approved") return res.status(404).json({ error: "This download link is not valid." });
    if (Date.now() > new Date(found.r.downloadExpires).getTime()) {
      return res.status(410).json({ error: "This download link has expired. Ask for a new copy on the verification page." });
    }
    const file = copyFilePath(found.env, found.r);
    if (!file || !fs.existsSync(file)) return res.status(404).json({ error: "The signed document is not available." });
    withRequest(found.env.id, found.r.id, (e, r) => {
      r.downloads = (r.downloads || 0) + 1;
      if (r.downloads === 1) addAudit(e, `${r.name} <${r.email}>`, "Downloaded the verified copy");
    });
    res.download(file, downloadName(found.env));
  });

  // ------------------------------------------------------------ sender

  function ownEnvelope(req, res) {
    const env = store.getEnvelope(req.params.id);
    if (!env) {
      res.status(404).json({ error: "Envelope not found" });
      return null;
    }
    if (env.ownerId !== req.user.id) {
      res.status(403).json({ error: "Only the sender can manage verification" });
      return null;
    }
    return env;
  }

  app.get("/api/envelopes/:id/verification", auth, (req, res) => {
    const env = ownEnvelope(req, res);
    if (!env) return;
    res.json({
      copies: copyMode(env.verifyCopies),
      code: env.verify ? env.verify.code : null,
      url: env.verify ? verifyUrl(req, env, env.verify.code) : null,
      fingerprint: env.verify ? env.verify.hash : null,
      requests: env.verify
        ? (env.verify.requests || []).filter((r) => r.status !== "unconfirmed").map(publicRequest).reverse()
        : [],
    });
  });

  // The sender may change how copies are handled at any time.
  app.put("/api/envelopes/:id/verification", auth, (req, res) => {
    const env = ownEnvelope(req, res);
    if (!env) return;
    const mode = req.body && req.body.copies;
    if (!COPY_MODES.includes(mode)) return res.status(400).json({ error: "Choose how copies are handled" });
    if (env.verifyCopies !== mode) {
      env.verifyCopies = mode;
      const label = { auto: "send copies automatically", manual: "ask before sending copies", none: "never send copies" }[mode];
      if (env.status !== "draft") addAudit(env, req.user.name, `Verification copies: ${label}`);
      store.saveEnvelope(env);
    }
    res.json({ copies: mode });
  });

  app.post("/api/envelopes/:id/verification/requests/:rid/:decision", auth, wrap(async (req, res) => {
    const env = ownEnvelope(req, res);
    if (!env) return;
    const { decision } = req.params;
    if (!["approve", "deny"].includes(decision)) throw httpError(404, "Not found");
    const request = env.verify && (env.verify.requests || []).find((r) => r.id === req.params.rid);
    if (!request) return res.status(404).json({ error: "Request not found" });
    if (request.status !== "pending") return res.status(400).json({ error: "This request was already answered" });

    if (decision === "approve") {
      const approved = await approve(req, env.id, request.id, { auto: false, by: req.user.name });
      if (!approved) return res.status(400).json({ error: "This request was already answered" });
      return res.json({ status: "approved", emailed: approved.emailed });
    }
    withRequest(env.id, request.id, (e, r) => {
      r.status = "denied";
      r.decidedAt = new Date().toISOString();
      r.decidedBy = req.user.name;
      addAudit(e, req.user.name, `Denied a verified copy to ${r.name} <${r.email}>`);
    });
    await send({
      to: request.email,
      toName: request.name,
      subject: `About your request for “${env.title}”`,
      html: smtp.wrapHtml({
        intro: "Verification request",
        title: "Your request for a copy was declined",
        greeting: `Hello ${escapeHtml(request.name)},`,
        body: `The sender of “${escapeHtml(env.title)}” chose not to share a copy. The document's verification page still shows that it was signed through DocySign, and you can check a copy you already have there.`,
        details: [{ label: "Document", value: escapeHtml(env.title) }],
        ctaLabel: "Open the verification page",
        ctaHref: verifyUrl(req, env, env.verify.code),
        footer: "",
      }),
      text: `The sender of “${env.title}” chose not to share a copy. Verification page: ${verifyUrl(req, env, env.verify.code)}`,
    });
    res.json({ status: "denied" });
  }));
}

module.exports = { register, newCode, normalizeCode, copyMode, maskEmail, signedVia, COPY_MODES };
