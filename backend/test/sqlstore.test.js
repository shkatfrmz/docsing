// Tests for keeping the data in SQL Server. They need a real SQL Server and
// run only when DOCYSIGN_TEST_SQL_SERVER names one, for example:
//   set DOCYSIGN_TEST_SQL_SERVER=.\SQLEXPRESS && npm test
// Each run creates a throwaway database (Windows authentication) and drops it.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const SERVER = process.env.DOCYSIGN_TEST_SQL_SERVER;
const skip = SERVER ? false : "set DOCYSIGN_TEST_SQL_SERVER to run against SQL Server";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "docysign-sql-"));
process.env.DOCYSIGN_DATA_DIR = path.join(tmp, "data");
process.env.DOCYSIGN_UPLOADS_DIR = path.join(tmp, "uploads");
delete process.env.DOCYSIGN_SQL_CONNECTION;

const DB = `DocySignTest_${crypto.randomBytes(4).toString("hex")}`;
const conn = (db) =>
  `Driver={ODBC Driver 18 for SQL Server};Server=${SERVER};Database=${db};Trusted_Connection=yes;TrustServerCertificate=yes;`;
const quiet = { log() {}, error() {} };

let sql;
let master;

async function query(text) {
  const pool = await new sql.ConnectionPool({ connectionString: conn(DB) }).connect();
  try {
    return (await pool.request().query(text)).recordset;
  } finally {
    await pool.close();
  }
}

test.before(async () => {
  if (skip) return;
  sql = require("mssql/msnodesqlv8");
  master = await new sql.ConnectionPool({ connectionString: conn("master") }).connect();
  await master.request().batch(`CREATE DATABASE [${DB}]`);
});

test.after(async () => {
  if (skip) return;
  const store = require("../store");
  await store.close();
  await master.request().batch(
    `ALTER DATABASE [${DB}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${DB}];`
  );
  await master.close();
});

test("copies db.json into an empty database, then keeps every change in SQL Server", { skip }, async () => {
  // An existing file store, as left by an earlier DocySign.
  fs.mkdirSync(process.env.DOCYSIGN_DATA_DIR, { recursive: true });
  const file = path.join(process.env.DOCYSIGN_DATA_DIR, "db.json");
  const original = {
    users: [{ id: "u1", name: "Huda", email: "huda@corp.example", role: "admin", createdAt: new Date().toISOString() }],
    sessions: [],
    envelopes: [{ id: "e1", ownerId: "u1", title: "Lease", status: "draft", signers: [] }],
    mail: [],
    contacts: [],
    templates: [],
    smtp: { provider: "smtp", host: "mail.corp.example" },
  };
  fs.writeFileSync(file, JSON.stringify(original));

  const store = require("../store");
  const opened = await store.init({ connectionString: conn(DB), log: quiet });
  assert.deepEqual(opened, { storage: "sql", imported: 2 });
  assert.equal(store.getUserByEmail("huda@corp.example").name, "Huda");
  assert.equal(store.getSmtp().host, "mail.corp.example");

  // Changes made through the store...
  const omar = store.createUser({ name: "Omar", email: "omar@corp.example", password: "test-pass-1" });
  const session = store.createSession(omar.id);
  store.saveEnvelope({ id: "e2", ownerId: omar.id, title: "NDA", status: "sent", signers: [] });
  store.deleteEnvelope("e1");
  store.saveAuthSettings({ ldap: { enabled: true, url: "ldaps://dc.corp.example" } });
  assert.equal(store.storageStatus().storage, "sql");

  // ...are in SQL Server once the store closes, and come back on the next start.
  await store.close();
  const again = await store.init({ connectionString: conn(DB), log: quiet });
  assert.deepEqual(again, { storage: "sql", imported: 0 });
  assert.deepEqual(store.listUsers().map((u) => u.email), ["huda@corp.example", "omar@corp.example"]);
  assert.equal(store.getUserByEmail("omar@corp.example").role, "user");
  assert.ok(store.verifyUser("omar@corp.example", "test-pass-1"));
  assert.equal(store.getSession(session.token).userId, omar.id);
  assert.deepEqual(store.listEnvelopes().map((e) => e.id), ["e2"]);
  assert.equal(store.getAuthSettings().ldap.url, "ldaps://dc.corp.example");

  // The tables are readable in SQL Server, and the file was left alone.
  const users = await query("SELECT Email, Role FROM dbo.Users ORDER BY Seq");
  assert.deepEqual(users, [
    { Email: "huda@corp.example", Role: "admin" },
    { Email: "omar@corp.example", Role: "user" },
  ]);
  const envelopes = await query("SELECT Id, Title, Status FROM dbo.Envelopes");
  assert.deepEqual(envelopes, [{ Id: "e2", Title: "NDA", Status: "sent" }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), original);
});

test("a caller changing what it read does not change the saved data", { skip }, async () => {
  const store = require("../store");
  const users = store.listUsers();
  users[0].role = "user";
  users.push({ id: "ghost" });
  assert.equal(store.listUsers().length, 2);
  assert.equal(store.getUserByEmail("huda@corp.example").role, "admin");
  // Lookups hand out their own copy, never the data kept in memory.
  const user = store.getUserByEmail("huda@corp.example");
  user.role = "user";
  user.name = "Changed";
  assert.equal(store.getUserByEmail("huda@corp.example").role, "admin");
  const [first] = store.listEnvelopes();
  if (first) {
    first.title = "Changed";
    first.signers.push({ token: "ghost" });
    assert.notEqual(store.getEnvelope(first.id).title, "Changed");
    assert.equal(store.getByToken("ghost"), null);
  }
});

test("a record that cannot be saved is refused without changing anything", { skip }, async () => {
  const store = require("../store");
  const before = store.listEnvelopes().length;
  assert.throws(() => store.saveEnvelope({ title: "No id" }), /has no id/);
  assert.equal(store.listEnvelopes().length, before);
  await store.close();
  await store.init({ connectionString: conn(DB), log: quiet });
  assert.equal(store.listEnvelopes().length, before);
});

test("startup tries the database again, waiting longer each time, before giving up", async () => {
  const store = require("../store");
  const waits = [];
  const errors = [];
  const log = { log() {}, error: (m) => errors.push(m) };
  await assert.rejects(
    store.initWithRetry(
      { connectionString: "Driver={ODBC Driver 18 for SQL Server};Server=127.0.0.1,1;Database=x;Trusted_Connection=yes;TrustServerCertificate=yes;LoginTimeout=2;", log },
      { attempts: 4, firstDelayMs: 5000, maxDelayMs: 12000, wait: async (ms) => waits.push(ms) }
    )
  );
  assert.deepEqual(waits, [5000, 10000, 12000], "three pauses between four tries, capped");
  assert.equal(errors.length, 3);
  assert.match(errors[0], /try 1 of 4/);
  // Without SQL Server it opens the file store on the first try.
  const ok = await store.initWithRetry({ connectionString: "", log }, { wait: async () => assert.fail("no retry needed") });
  assert.equal(ok.storage, "file");
});
