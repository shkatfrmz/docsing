const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DATA_DIR = process.env.DOCYSIGN_DATA_DIR || path.join(__dirname, "data");
const STORE_FILE = path.join(DATA_DIR, "db.json");
const MIN_PASSWORD = 8;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function empty() {
  return { users: [], sessions: [], envelopes: [], mail: [], smtp: null, contacts: [], templates: [] };
}

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(STORE_FILE)) write(empty(), true);
}

// Set by init() when DOCYSIGN_SQL_CONNECTION is set: the data then lives in
// SQL Server and this holds the in-memory copy the app reads from.
let sqlStore = null;
let memory = null;

function readFile() {
  ensureDir();
  let data;
  try {
    data = JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
  } catch (cause) {
    // Never fall back to an empty store here: the next write would replace
    // every user and envelope on disk with nothing.
    const err = new Error(
      `The data file ${STORE_FILE} could not be read (${cause.message}). ` +
      "Fix or restore it, then try again. Nothing was changed."
    );
    err.status = 500;
    throw err;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    const err = new Error(`The data file ${STORE_FILE} does not contain a DocySign database.`);
    err.status = 500;
    throw err;
  }
  return data;
}

function read() {
  // Callers change what they get and only some of them write it back, so they
  // always get their own copy, as they did when every read parsed the file.
  const data = sqlStore ? structuredClone(memory) : readFile();
  data.users = data.users || [];
  data.sessions = data.sessions || [];
  data.envelopes = data.envelopes || [];
  data.mail = data.mail || [];
  data.smtp = data.smtp || null;
  data.contacts = data.contacts || [];
  data.templates = data.templates || [];
  data.auth = data.auth || null;
  let changed = false;
  data.users.forEach((u) => {
    if (!u.role) {
      u.role = "user";
      changed = true;
    }
  });
  if (data.users.length && !data.users.some((u) => u.role === "admin")) {
    data.users[0].role = "admin";
    changed = true;
  }
  if (changed) write(data);
  return data;
}

/**
 * The data for looking something up, without copying all of it: with SQL
 * Server that's the data in memory, which must not be changed, so lookups
 * return their own copy of just what they found (own()). Copying everything
 * on each lookup took ~50 ms with ten thousand directory users.
 */
function peek() {
  if (!sqlStore || !memory) return read();
  for (const key of ["users", "sessions", "envelopes", "mail", "contacts", "templates"]) {
    if (!Array.isArray(memory[key])) memory[key] = [];
  }
  return memory;
}
function own(value) {
  return sqlStore && value != null && typeof value === "object" ? structuredClone(value) : value;
}

// Write to a temp file and rename it into place, so a crash mid-write leaves
// the previous database intact instead of a half-written one.
function write(data, skipEnsure) {
  if (sqlStore) {
    const copy = structuredClone(data);
    sqlStore.save(copy); // throws before anything changes if a record cannot be saved
    memory = copy;
    return;
  }
  if (!skipEnsure) ensureDir();
  const tmp = `${STORE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, STORE_FILE);
}

// Saved signatures and initials are PNG drawings from the signature pad.
const MAX_MARK_CHARS = 400 * 1024;
function cleanMark(value, label) {
  const val = String(value || "");
  if (!val) return "";
  if (!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(val)) {
    const err = new Error(`${label} must be a drawn image`);
    err.status = 400;
    throw err;
  }
  if (val.length > MAX_MARK_CHARS) {
    const err = new Error(`${label} image is too large. Clear it and draw it again.`);
    err.status = 400;
    throw err;
  }
  return val;
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role === "admin" ? "admin" : "user",
    createdAt: user.createdAt,
    // "local" accounts have a DocySign password; "ldap" and "entra" accounts
    // sign in through the company directory.
    authSource: user.authSource || "local",
    // Set by a sync when the directory account is gone, disabled or outside
    // the allowed group. A disabled account cannot sign in.
    disabled: !!user.disabled,
    lastLoginAt: user.lastLoginAt || null,
    // How they last signed in ("ldap", "entra" or "local"), which can differ
    // from authSource: an Active Directory account may sign in with Microsoft.
    lastSignInSource: user.lastSignInSource || null,
    hasSignature: !!(user.signature && String(user.signature).startsWith("data:image")),
    hasInitials: !!(user.initials && String(user.initials).startsWith("data:image")),
    // They chose "Skip" on the first-sign-in signature prompt.
    signaturePromptSkipped: !!user.signaturePromptSkippedAt,
  };
}

function isAdmin(user) {
  return !!(user && user.role === "admin");
}

function listUsers() {
  return peek().users.map(publicUser);
}

function getUser(id) {
  return own(peek().users.find((u) => u.id === id) || null);
}

function getUserByEmail(email) {
  const key = String(email || "").trim().toLowerCase();
  return own(peek().users.find((u) => u.email === key) || null);
}

// `hashed` ({ salt, passwordHash }) is a password already hashed with
// hashPassword, for an account created after its email was confirmed.
function createUser({ name, email, password, role, signature, hashed, selfSignup }) {
  const data = read();
  const key = String(email || "").trim().toLowerCase();
  if (data.users.some((u) => u.email === key)) {
    const err = new Error("An account with this email already exists");
    err.status = 400;
    throw err;
  }
  const mark = cleanMark(signature, "Signature");
  const salt = hashed ? hashed.salt : crypto.randomBytes(16).toString("hex");
  const firstUser = data.users.length === 0;
  const user = {
    id: crypto.randomUUID(),
    name: String(name || "").trim(),
    email: key,
    salt,
    passwordHash: hashed ? hashed.passwordHash : hashPassword(password, salt),
    role: firstUser || role === "admin" ? "admin" : "user",
    createdAt: new Date().toISOString(),
  };
  if (mark) user.signature = mark;
  // Made by the person on the sign-up page, not by an admin or a directory.
  if (selfSignup) user.selfSignup = true;
  data.users.push(user);
  write(data);
  return user;
}

function countUsers() {
  return peek().users.length;
}

/**
 * Finds or creates the account for someone who signed in through the
 * directory. `admin` true/false follows a directory group; undefined leaves
 * the role alone. The last admin is never demoted.
 *
 * `adManaged` is true while the Active Directory sync is set up. Accounts that
 * came from Active Directory then stay under its control when the person signs
 * in another way (Microsoft): that sign-in cannot turn a disabled account back
 * on or change its role, so removing someone in Active Directory always works.
 */
function upsertDirectoryUser({ email, name, source, admin, adManaged = false }) {
  const data = read();
  const key = String(email || "").trim().toLowerCase();
  let user = data.users.find((u) => u.email === key);
  if (user && adManaged && source !== "ldap" && user.authSource === "ldap") {
    if (user.disabled) {
      const err = new Error(
        "Your DocySign account is turned off because Active Directory no longer gives you access. Ask your DocySign admin."
      );
      err.status = 403;
      throw err;
    }
    user.lastSignInSource = source;
    user.lastLoginAt = new Date().toISOString();
    write(data);
    return user;
  }
  if (!user) {
    // A random password nobody knows: this account only signs in through the directory.
    const salt = crypto.randomBytes(16).toString("hex");
    user = {
      id: crypto.randomUUID(),
      name: String(name || key).trim().slice(0, 200),
      email: key,
      salt,
      passwordHash: hashPassword(crypto.randomBytes(32).toString("hex"), salt),
      role: data.users.length === 0 ? "admin" : "user",
      authSource: source,
      createdAt: new Date().toISOString(),
    };
    data.users.push(user);
  } else {
    if (name) user.name = String(name).trim().slice(0, 200);
    if (!user.authSource || user.authSource === "local") user.linkedSource = source;
    else user.authSource = source;
    // The directory has just accepted this person, so a sync that disabled
    // them is out of date.
    delete user.disabled;
    delete user.disabledAt;
  }
  if (admin === true) user.role = "admin";
  if (admin === false && user.role === "admin") {
    if (data.users.filter((u) => u.role === "admin").length > 1) user.role = "user";
  }
  user.lastSignInSource = source;
  user.lastLoginAt = new Date().toISOString();
  write(data);
  return user;
}

/**
 * Brings accounts in line with a full list of people from Active Directory
 * ({ email, name, active, admin }). Creates accounts for active people who
 * have none, updates names and, when admin is set, roles, and disables
 * accounts that came from Active Directory but are no longer active there.
 * A Microsoft account whose person is in Active Directory is taken over, so
 * the directory decides who has access. Accounts with a DocySign password, and
 * Microsoft accounts of people not in Active Directory, are left alone.
 * Nothing is deleted: envelopes and signed PDFs stay with their owners.
 */
function syncDirectoryUsers(people) {
  const data = read();
  const now = new Date().toISOString();
  const result = { created: 0, updated: 0, disabled: 0, enabled: 0, unchanged: 0, skipped: 0 };
  const byEmail = new Map(people.map((p) => [String(p.email).trim().toLowerCase(), p]));
  const enabledAdmins = () => data.users.filter((u) => u.role === "admin" && !u.disabled).length;

  const disable = (user) => {
    // Never lock everyone out: the last admin who can sign in stays.
    if (user.role === "admin" && enabledAdmins() <= 1) return false;
    user.disabled = true;
    user.disabledAt = now;
    data.sessions = data.sessions.filter((s) => s.userId !== user.id);
    return true;
  };

  for (const [email, person] of byEmail) {
    const user = data.users.find((u) => u.email === email);
    if (!user) {
      if (!person.active) continue;
      const salt = crypto.randomBytes(16).toString("hex");
      data.users.push({
        id: crypto.randomUUID(),
        name: String(person.name || email).trim().slice(0, 200),
        email,
        salt,
        // A random password nobody knows: this account only signs in through the directory.
        passwordHash: hashPassword(crypto.randomBytes(32).toString("hex"), salt),
        role: person.admin === true ? "admin" : "user",
        authSource: "ldap",
        createdAt: now,
        syncedAt: now,
      });
      result.created++;
      continue;
    }
    let changed = false;
    if (user.authSource === "entra") {
      // Signed in with Microsoft before the sync knew them: the directory owns it now.
      user.authSource = "ldap";
      changed = true;
    } else if (user.authSource !== "ldap") {
      result.skipped++;
      continue;
    }
    const name = String(person.name || "").trim().slice(0, 200);
    if (name && name !== user.name) {
      user.name = name;
      changed = true;
    }
    if (person.active && user.role !== "admin" && person.admin === true) {
      user.role = "admin";
      changed = true;
    } else if (person.admin === false && user.role === "admin" && enabledAdmins() > 1) {
      user.role = "user";
      changed = true;
    }
    if (person.active && user.disabled) {
      delete user.disabled;
      delete user.disabledAt;
      result.enabled++;
    } else if (!person.active && !user.disabled && disable(user)) {
      result.disabled++;
    } else if (changed) {
      result.updated++;
    } else {
      result.unchanged++;
    }
    user.syncedAt = now;
  }

  // Accounts from Active Directory that are no longer there at all.
  for (const user of data.users) {
    if (user.authSource !== "ldap" || byEmail.has(user.email) || user.disabled) continue;
    if (disable(user)) result.disabled++;
  }

  data.directorySync = { at: now, ok: true, found: people.length, ...result };
  write(data);
  return data.directorySync;
}

function getDirectorySync() {
  return own(peek().directorySync || null);
}

// Records a sync that failed, keeping the time of the last one that worked.
function saveDirectorySyncError(message) {
  const data = read();
  const prev = data.directorySync || {};
  data.directorySync = {
    at: new Date().toISOString(),
    ok: false,
    error: String(message || "Sync failed"),
    lastSuccessAt: prev.ok ? prev.at : prev.lastSuccessAt || null,
  };
  write(data);
  return data.directorySync;
}

// Site-wide options set in Admin, such as the public address used in links.
function getSiteSettings() {
  return own(peek().site || {});
}

function saveSiteSettings(patch) {
  const data = read();
  const next = { ...(data.site || {}), ...patch };
  for (const key of Object.keys(next)) if (next[key] === "" || next[key] == null) delete next[key];
  if (Object.keys(next).length) data.site = next;
  else delete data.site;
  write(data);
  return data.site || {};
}

// HTTPS certificate options (the files themselves are kept on disk).
// Where uploaded and signed PDFs are kept: { uploadsDir }.
function getStorageSettings() {
  return own(peek().storage || {});
}

function saveStorageSettings(patch) {
  const data = read();
  const next = { ...(data.storage || {}), ...patch };
  for (const key of Object.keys(next)) if (next[key] === "" || next[key] == null) delete next[key];
  if (Object.keys(next).length) data.storage = next;
  else delete data.storage;
  write(data);
  return data.storage || {};
}

function getCertificateSettings() {
  return own(peek().certificate || null);
}

function saveCertificateSettings(settings) {
  const data = read();
  if (settings) data.certificate = settings;
  else delete data.certificate;
  write(data);
  return data.certificate || null;
}

function getAuthSettings() {
  return own(peek().auth || null);
}

function saveAuthSettings(settings) {
  const data = read();
  data.auth = settings;
  write(data);
  return data.auth;
}

function setUserRole(id, role) {
  const data = read();
  const user = data.users.find((u) => u.id === id);
  if (!user) return null;
  const next = role === "admin" ? "admin" : "user";
  if (user.role === "admin" && next !== "admin") {
    const admins = data.users.filter((u) => u.role === "admin").length;
    if (admins <= 1) {
      const err = new Error("Keep at least one admin");
      err.status = 400;
      throw err;
    }
  }
  user.role = next;
  write(data);
  return user;
}

function deleteUser(id, actorId) {
  const data = read();
  const user = data.users.find((u) => u.id === id);
  if (!user) return null;
  if (user.id === actorId) {
    const err = new Error("You cannot delete your own account");
    err.status = 400;
    throw err;
  }
  if (user.role === "admin") {
    const admins = data.users.filter((u) => u.role === "admin").length;
    if (admins <= 1) {
      const err = new Error("Keep at least one admin");
      err.status = 400;
      throw err;
    }
  }
  data.users = data.users.filter((u) => u.id !== id);
  data.sessions = data.sessions.filter((s) => s.userId !== id);
  write(data);
  return true;
}

function verifyUser(email, password) {
  const user = getUserByEmail(email);
  if (!user) return null;
  const hash = hashPassword(password, user.salt);
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(user.passwordHash, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return user;
}

function setPassword(id, nextPassword) {
  const password = String(nextPassword || "");
  if (password.length < MIN_PASSWORD) {
    const err = new Error(`Password must be at least ${MIN_PASSWORD} characters`);
    err.status = 400;
    throw err;
  }
  const data = read();
  const user = data.users.find((u) => u.id === id);
  if (!user) return null;
  user.salt = crypto.randomBytes(16).toString("hex");
  user.passwordHash = hashPassword(password, user.salt);
  write(data);
  return user;
}

function changePassword(id, currentPassword, nextPassword) {
  const user = getUser(id);
  if (!user) return null;
  const check = verifyUser(user.email, currentPassword);
  if (!check) {
    const err = new Error("Current password is wrong");
    err.status = 400;
    throw err;
  }
  return setPassword(id, nextPassword);
}

function updateProfile(id, patch) {
  const data = read();
  const user = data.users.find((u) => u.id === id);
  if (!user) return null;
  if (typeof patch.name === "string") {
    const name = patch.name.trim();
    if (name.length < 2) {
      const err = new Error("Enter your full name");
      err.status = 400;
      throw err;
    }
    user.name = name;
  }
  if (patch.signature !== undefined) user.signature = cleanMark(patch.signature, "Signature");
  if (patch.initials !== undefined) user.initials = cleanMark(patch.initials, "Initials");
  // "Skip" on the first-sign-in prompt, so it is not shown again.
  if (patch.skipSignaturePrompt === true && !user.signaturePromptSkippedAt) {
    user.signaturePromptSkippedAt = new Date().toISOString();
  }
  write(data);
  return user;
}

function getSignature(id) {
  const user = getUser(id);
  if (!user) return { signature: "", initials: "" };
  return {
    signature: user.signature || "",
    initials: user.initials || "",
  };
}

function sessionExpired(session) {
  const created = new Date(session.createdAt).getTime();
  return !Number.isFinite(created) || Date.now() - created > SESSION_TTL_MS;
}

function createSession(userId) {
  const data = read();
  const session = {
    token: crypto.randomBytes(32).toString("hex"),
    userId,
    createdAt: new Date().toISOString(),
  };
  data.sessions = data.sessions.filter((s) => !sessionExpired(s));
  data.sessions.push(session);
  write(data);
  return session;
}

function getSession(token) {
  if (!token) return null;
  const session = peek().sessions.find((s) => s.token === token);
  if (!session || sessionExpired(session)) return null;
  return own(session);
}

function deleteSession(token) {
  const data = read();
  data.sessions = data.sessions.filter((s) => s.token !== token);
  write(data);
}

// Signs a user out everywhere, optionally keeping the session they are using.
function deleteUserSessions(userId, keepToken) {
  const data = read();
  data.sessions = data.sessions.filter((s) => s.userId !== userId || s.token === keepToken);
  write(data);
}

function listEnvelopes() {
  return own(peek().envelopes.slice().sort(
    (a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)
  ));
}

function getEnvelope(id) {
  return own(peek().envelopes.find((e) => e.id === id) || null);
}

function getByToken(token) {
  if (!token) return null;
  for (const found of peek().envelopes) {
    const index = found.signers.findIndex((s) => s.token === token);
    if (index >= 0) {
      const envelope = own(found);
      return { envelope, signer: envelope.signers[index], asBackup: false };
    }
    // A backup signer's own link acts for the recipient they stand in for.
    const backup = found.signers.findIndex((s) => s.backup && s.backup.token === token);
    if (backup >= 0) {
      const envelope = own(found);
      return { envelope, signer: envelope.signers[backup], asBackup: true };
    }
  }
  return null;
}

function saveEnvelope(envelope) {
  const data = read();
  const idx = data.envelopes.findIndex((e) => e.id === envelope.id);
  envelope.updatedAt = new Date().toISOString();
  if (idx >= 0) data.envelopes[idx] = envelope;
  else data.envelopes.push(envelope);
  write(data);
  return envelope;
}

function deleteEnvelope(id) {
  const data = read();
  data.envelopes = data.envelopes.filter((e) => e.id !== id);
  write(data);
}

function addMail(messages) {
  const data = read();
  data.mail = data.mail.concat(messages);
  write(data);
}

function listMail(email) {
  const key = String(email || "").toLowerCase();
  return own(peek()
    .mail.filter((m) => m.to === key)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)));
}

function listMailAll() {
  return own(peek().mail);
}

function getMail(id) {
  return own(peek().mail.find((m) => m.id === id) || null);
}

function markMailRead(id) {
  const data = read();
  const msg = data.mail.find((m) => m.id === id);
  if (msg) msg.read = true;
  write(data);
  return msg || null;
}

function getSmtp() {
  return own(peek().smtp || null);
}

function saveSmtp(settings) {
  const data = read();
  const prev = data.smtp || {};
  const text = (value) => String(value || "").trim();
  // A blank secret means "keep the one already saved".
  const keep = (value, old) => (value === undefined || value === "" ? old || "" : String(value));
  const provider = settings.provider === "graph" ? "graph" : "smtp";
  data.smtp = {
    provider,
    preset: text(settings.preset).slice(0, 40) || "custom",
    host: text(settings.host),
    port: Number(settings.port) || 587,
    secure: !!settings.secure,
    noAuth: !!settings.noAuth,
    allowSelfSigned: !!settings.allowSelfSigned,
    user: text(settings.user),
    pass: keep(settings.pass, prev.pass),
    tenantId: text(settings.tenantId),
    clientId: text(settings.clientId),
    clientSecret: keep(settings.clientSecret, prev.clientSecret),
    fromName: text(settings.fromName || "DocySign") || "DocySign",
    fromEmail: text(settings.fromEmail || (provider === "smtp" ? settings.user : "")),
  };
  write(data);
  return data.smtp;
}

function listContacts(userId) {
  return own(peek()
    .contacts.filter((c) => c.ownerId === userId)
    .sort((a, b) => a.name.localeCompare(b.name)));
}

function createContact(userId, { name, email, company }) {
  const data = read();
  const key = String(email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(key)) {
    const err = new Error("Enter a valid email");
    err.status = 400;
    throw err;
  }
  const existing = data.contacts.find((c) => c.ownerId === userId && c.email === key);
  if (existing) {
    existing.name = String(name || existing.name).trim() || existing.name;
    existing.company = String(company || existing.company || "").trim();
    write(data);
    return existing;
  }
  const contact = {
    id: crypto.randomUUID(),
    ownerId: userId,
    name: String(name || "").trim() || key,
    email: key,
    company: String(company || "").trim(),
    createdAt: new Date().toISOString(),
  };
  data.contacts.push(contact);
  write(data);
  return contact;
}

function deleteContact(userId, id) {
  const data = read();
  const before = data.contacts.length;
  data.contacts = data.contacts.filter((c) => !(c.id === id && c.ownerId === userId));
  if (data.contacts.length === before) return false;
  write(data);
  return true;
}

function listTemplates(userId) {
  return own(peek()
    .templates.filter((t) => t.ownerId === userId)
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)));
}

function getTemplate(id) {
  return own(peek().templates.find((t) => t.id === id) || null);
}

function saveTemplate(template) {
  const data = read();
  const idx = data.templates.findIndex((t) => t.id === template.id);
  template.updatedAt = new Date().toISOString();
  if (idx >= 0) data.templates[idx] = template;
  else data.templates.push(template);
  write(data);
  return template;
}

function deleteTemplate(userId, id) {
  const data = read();
  const tpl = data.templates.find((t) => t.id === id);
  if (!tpl || tpl.ownerId !== userId) return false;
  data.templates = data.templates.filter((t) => t.id !== id);
  write(data);
  return tpl;
}

// Call once before serving requests. With DOCYSIGN_SQL_CONNECTION set, the data
// is loaded from SQL Server; the first time, an existing data/db.json is
// copied in (the file itself is left alone). Without it, data/db.json is used.
async function init({ connectionString = process.env.DOCYSIGN_SQL_CONNECTION, log = console } = {}) {
  if (sqlStore) await close();
  if (!connectionString) return { storage: "file", file: STORE_FILE };
  const { createSqlStore } = require("./sqlstore");
  const next = createSqlStore(connectionString, log);
  let data;
  try {
    data = await next.open();
  } catch (err) {
    // Don't leave a half-open connection behind for the next attempt.
    await next.close().catch(() => {});
    throw err;
  }
  let imported = 0;
  if (next.isEmpty(data) && fs.existsSync(STORE_FILE)) {
    const fileData = readFile();
    imported = ["users", "envelopes", "mail", "contacts", "templates"]
      .reduce((n, k) => n + (fileData[k] || []).length, 0);
    try {
      await next.saveNow(fileData);
    } catch (err) {
      await next.close().catch(() => {});
      throw new Error(`Could not copy ${STORE_FILE} into SQL Server: ${err.message}`);
    }
    data = fileData;
    if (imported) log.log(`DocySign: copied ${imported} records from ${STORE_FILE} into SQL Server.`);
  }
  sqlStore = next;
  memory = data;
  read(); // applies the same clean-up as a file load, and saves it if needed
  return { storage: "sql", imported };
}

/**
 * init(), tried again after a pause when it fails: SQL Server can refuse or
 * return a broken result for a moment while it starts or is busy. Waits
 * 5, 10, 20, 30, 30... seconds between tries, up to `attempts` tries.
 */
async function initWithRetry(options = {}, { attempts = 8, firstDelayMs = 5000, maxDelayMs = 30000, wait } = {}) {
  const log = options.log || console;
  const pause = wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let delay = firstDelayMs;
  for (let attempt = 1; ; attempt++) {
    try {
      return await init(options);
    } catch (err) {
      if (attempt >= attempts) throw err;
      log.error(`Could not open the DocySign data (try ${attempt} of ${attempts}): ${err.message}. Trying again in ${Math.round(delay / 1000)} s.`);
      await pause(delay);
      delay = Math.min(delay * 2, maxDelayMs);
    }
  }
}

// Waits until every change is saved, then disconnects from SQL Server.
async function close() {
  if (!sqlStore) return;
  const current = sqlStore;
  sqlStore = null;
  memory = null;
  await current.close();
}

function storageStatus() {
  if (!sqlStore) return { storage: "file" };
  return { storage: "sql", ...sqlStore.status() };
}

module.exports = {
  cleanMark,
  hashPassword,
  init,
  initWithRetry,
  close,
  storageStatus,
  publicUser,
  isAdmin,
  listUsers,
  getUser,
  getUserByEmail,
  createUser,
  setUserRole,
  deleteUser,
  verifyUser,
  setPassword,
  changePassword,
  updateProfile,
  getSignature,
  createSession,
  getSession,
  deleteSession,
  deleteUserSessions,
  countUsers,
  upsertDirectoryUser,
  syncDirectoryUsers,
  getDirectorySync,
  saveDirectorySyncError,
  getAuthSettings,
  saveAuthSettings,
  getCertificateSettings,
  saveCertificateSettings,
  getSiteSettings,
  getStorageSettings,
  saveStorageSettings,
  saveSiteSettings,
  listEnvelopes,
  getEnvelope,
  getByToken,
  saveEnvelope,
  deleteEnvelope,
  addMail,
  listMail,
  listMailAll,
  getMail,
  markMailRead,
  getSmtp,
  saveSmtp,
  listContacts,
  createContact,
  deleteContact,
  listTemplates,
  getTemplate,
  saveTemplate,
  deleteTemplate,
};
