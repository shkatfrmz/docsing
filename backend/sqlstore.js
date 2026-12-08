// Keeps DocySign's data in Microsoft SQL Server instead of data/db.json.
//
// The rest of the app reads and writes the store synchronously, so the data is
// loaded into memory once at start-up and every change is then written to SQL
// Server in the background, in order, one transaction per change. Only rows
// that changed are written. If SQL Server is unreachable, changes wait in
// memory and are retried until it is back.

const COLLECTIONS = {
  users: { table: "Users", key: "id" },
  sessions: { table: "Sessions", key: "token" },
  envelopes: { table: "Envelopes", key: "id" },
  mail: { table: "Mail", key: "id" },
  contacts: { table: "Contacts", key: "id" },
  templates: { table: "Templates", key: "id" },
};

// Readable columns computed from each row's JSON, for looking at the data in
// SQL Server Management Studio. The app only reads and writes Data.
const VIEW_COLUMNS = {
  Users: {
    Email: "$.email",
    Name: "$.name",
    Role: "$.role",
    AuthSource: "$.authSource",
  },
  Sessions: { UserId: "$.userId" },
  Envelopes: { Title: "$.title", Status: "$.status" },
  Mail: { ToAddress: "$.to", Subject: "$.subject" },
  Contacts: { Email: "$.email", Name: "$.name" },
  Templates: { Title: "$.title" },
};

const RETRY_MS = 5000;

function sqlDriver() {
  // Loaded only when SQL Server is configured, so the file store keeps working
  // on machines without the native driver.
  return require("mssql/msnodesqlv8");
}

function schemaSql() {
  const parts = [];
  for (const { table } of Object.values(COLLECTIONS)) {
    const computed = Object.entries(VIEW_COLUMNS[table] || {})
      .map(([col, jsonPath]) => `,\n    ${col} AS CAST(JSON_VALUE(Data, '${jsonPath}') AS nvarchar(400))`)
      .join("");
    parts.push(`IF OBJECT_ID(N'dbo.${table}', N'U') IS NULL
  CREATE TABLE dbo.${table} (
    Seq bigint IDENTITY(1,1) NOT NULL,
    Id nvarchar(200) NOT NULL CONSTRAINT PK_${table} PRIMARY KEY NONCLUSTERED,
    Data nvarchar(max) NOT NULL CONSTRAINT CK_${table}_Json CHECK (ISJSON(Data) = 1),
    UpdatedAt datetime2(3) NOT NULL CONSTRAINT DF_${table}_UpdatedAt DEFAULT SYSUTCDATETIME()${computed},
    INDEX CX_${table}_Seq CLUSTERED (Seq)
  );`);
  }
  parts.push(`IF OBJECT_ID(N'dbo.Settings', N'U') IS NULL
  CREATE TABLE dbo.Settings (
    Name nvarchar(100) NOT NULL CONSTRAINT PK_Settings PRIMARY KEY,
    Data nvarchar(max) NOT NULL CONSTRAINT CK_Settings_Json CHECK (ISJSON(Data) = 1),
    UpdatedAt datetime2(3) NOT NULL CONSTRAINT DF_Settings_UpdatedAt DEFAULT SYSUTCDATETIME()
  );`);
  return parts.join("\n");
}

// One string per row, keyed the way the tables are, so two states of the data
// can be compared to find what changed.
function snapshot(data) {
  const snap = { rows: {}, settings: new Map() };
  for (const [name, { key }] of Object.entries(COLLECTIONS)) {
    const map = new Map();
    for (const item of data[name] || []) {
      const id = item && item[key];
      if (typeof id !== "string" || !id) {
        const err = new Error(`A ${name} record has no ${key}, so it cannot be saved to SQL Server.`);
        err.status = 500;
        throw err;
      }
      map.set(id, JSON.stringify(item));
    }
    snap.rows[name] = map;
  }
  for (const [name, value] of Object.entries(data)) {
    if (COLLECTIONS[name] || value === undefined || value === null) continue;
    snap.settings.set(name, JSON.stringify(value));
  }
  return snap;
}

function diff(before, after) {
  const ops = [];
  for (const [name, { table }] of Object.entries(COLLECTIONS)) {
    const prev = before.rows[name];
    const next = after.rows[name];
    for (const id of prev.keys()) {
      if (!next.has(id)) ops.push({ kind: "delete", table, id });
    }
    for (const [id, json] of next) {
      if (prev.get(id) !== json) ops.push({ kind: "upsert", table, id, json });
    }
  }
  for (const name of before.settings.keys()) {
    if (!after.settings.has(name)) ops.push({ kind: "delete-setting", name });
  }
  for (const [name, json] of after.settings) {
    if (before.settings.get(name) !== json) ops.push({ kind: "upsert-setting", name, json });
  }
  return ops;
}

function createSqlStore(connectionString, log = console) {
  const sql = sqlDriver();
  let pool = null;
  let saved = null; // snapshot of what has been queued for SQL Server
  let queue = [];
  let running = false;
  let lastError = null;
  let idleWaiters = [];

  async function connect() {
    pool = await new sql.ConnectionPool({ connectionString }).connect();
    await pool.request().batch(schemaSql());
  }

  async function loadAll() {
    const data = {};
    for (const [name, { table }] of Object.entries(COLLECTIONS)) {
      const res = await pool.request().query(`SELECT Data FROM dbo.${table} ORDER BY Seq`);
      data[name] = res.recordset.map((r) => JSON.parse(r.Data));
    }
    const res = await pool.request().query("SELECT Name, Data FROM dbo.Settings");
    for (const row of res.recordset) data[row.Name] = JSON.parse(row.Data);
    return data;
  }

  async function apply(ops) {
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      for (const op of ops) {
        const req = new sql.Request(tx);
        if (op.kind === "delete") {
          await req.input("id", sql.NVarChar(200), op.id).query(`DELETE FROM dbo.${op.table} WHERE Id = @id`);
        } else if (op.kind === "upsert") {
          await req
            .input("id", sql.NVarChar(200), op.id)
            .input("data", sql.NVarChar(sql.MAX), op.json)
            .query(
              `UPDATE dbo.${op.table} SET Data = @data, UpdatedAt = SYSUTCDATETIME() WHERE Id = @id;
               IF @@ROWCOUNT = 0 INSERT INTO dbo.${op.table} (Id, Data) VALUES (@id, @data);`
            );
        } else if (op.kind === "delete-setting") {
          await req.input("name", sql.NVarChar(100), op.name).query("DELETE FROM dbo.Settings WHERE Name = @name");
        } else {
          await req
            .input("name", sql.NVarChar(100), op.name)
            .input("data", sql.NVarChar(sql.MAX), op.json)
            .query(
              `UPDATE dbo.Settings SET Data = @data, UpdatedAt = SYSUTCDATETIME() WHERE Name = @name;
               IF @@ROWCOUNT = 0 INSERT INTO dbo.Settings (Name, Data) VALUES (@name, @data);`
            );
        }
      }
      await tx.commit();
    } catch (err) {
      await tx.rollback().catch(() => {});
      throw err;
    }
  }

  async function drain() {
    if (running) return;
    running = true;
    while (queue.length) {
      try {
        await apply(queue[0]);
        queue.shift();
        if (lastError) log.log("DocySign: saving to SQL Server works again.");
        lastError = null;
      } catch (err) {
        if (!lastError) log.error(`DocySign: could not save to SQL Server, will retry: ${err.message}`);
        lastError = err;
        await new Promise((r) => setTimeout(r, RETRY_MS).unref());
      }
    }
    running = false;
    const waiters = idleWaiters;
    idleWaiters = [];
    waiters.forEach((w) => w());
  }

  return {
    async open() {
      await connect();
      const data = await loadAll();
      saved = snapshot(data);
      return data;
    },
    isEmpty(data) {
      return Object.keys(COLLECTIONS).every((n) => !(data[n] || []).length) &&
        !Object.keys(data).some((n) => !COLLECTIONS[n] && data[n] != null);
    },
    // Writes everything in one transaction and fails instead of retrying. Used
    // to copy data/db.json in on the first start.
    async saveNow(data) {
      const next = snapshot(data);
      const ops = diff(saved, next);
      if (ops.length) await apply(ops);
      saved = next;
    },
    // Queues the changes between the last saved state and this one.
    save(data) {
      const next = snapshot(data);
      const ops = diff(saved, next);
      saved = next;
      if (!ops.length) return;
      queue.push(ops);
      drain();
    },
    // Resolves once every queued change is in SQL Server.
    flush() {
      if (!running && !queue.length) return Promise.resolve();
      return new Promise((resolve) => idleWaiters.push(resolve));
    },
    status() {
      return { pending: queue.length, error: lastError ? lastError.message : null };
    },
    async close() {
      await this.flush();
      if (pool) await pool.close();
      pool = null;
    },
  };
}

module.exports = { createSqlStore, schemaSql, snapshot, diff };
