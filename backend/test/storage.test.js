// Moving DocySign's PDF files to another folder (Admin > File storage).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createStorage } = require("../storage");

function fakeStore() {
  let saved = {};
  return {
    getStorageSettings: () => ({ ...saved }),
    saveStorageSettings: (patch) => {
      saved = { ...saved, ...patch };
      for (const k of Object.keys(saved)) if (!saved[k]) delete saved[k];
      return saved;
    },
  };
}

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "docysign-storage-"));
  const defaultDir = path.join(root, "uploads");
  fs.mkdirSync(defaultDir);
  fs.writeFileSync(path.join(defaultDir, "a.pdf"), "first file");
  fs.writeFileSync(path.join(defaultDir, "b.pdf"), "second, longer file");
  const store = fakeStore();
  return { root, defaultDir, store, storage: createStorage({ store, defaultDir }) };
}

test("files are copied to the new folder, which is then used", () => {
  const { root, defaultDir, store, storage } = setup();
  const to = path.join(root, "elsewhere", "uploads");
  assert.equal(storage.status().files, 2);
  const res = storage.moveTo(to);
  assert.equal(res.moved, 2);
  assert.equal(res.removed, 0);
  assert.equal(storage.current(), to);
  assert.equal(store.getStorageSettings().uploadsDir, to);
  assert.equal(fs.readFileSync(path.join(to, "b.pdf"), "utf8"), "second, longer file");
  assert.ok(fs.existsSync(path.join(defaultDir, "a.pdf")), "the old copies stay unless asked");
  // Moving back to the default with removeOld clears the setting and the other folder.
  const back = storage.moveTo(defaultDir, { removeOld: true });
  assert.equal(back.removed, 2);
  assert.equal(store.getStorageSettings().uploadsDir, undefined);
  assert.equal(storage.current(), path.resolve(defaultDir));
  assert.deepEqual(fs.readdirSync(to), []);
});

test("bad folders are refused and nothing is switched", () => {
  const { defaultDir, store, storage } = setup();
  assert.throws(() => storage.moveTo("relative\\folder"), /full folder path/);
  assert.throws(() => storage.moveTo(defaultDir), /already keeps its files/);
  assert.throws(() => storage.moveTo(path.join(defaultDir, "inner")), /inside the current one/);
  assert.deepEqual(store.getStorageSettings(), {});
});

test("a folder set by DOCYSIGN_UPLOADS_DIR can't be changed", () => {
  const { root, defaultDir, store } = setup();
  const storage = createStorage({ store, defaultDir, envDir: path.join(root, "fixed") });
  assert.equal(storage.status().lockedByEnv, true);
  assert.throws(() => storage.moveTo(path.join(root, "other")), (err) => err.status === 409);
});
