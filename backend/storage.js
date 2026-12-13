// Where DocySign keeps its PDF files (uploads, signed documents and verified
// copies), and moving them to another folder on this machine.
//
// The folder comes from DOCYSIGN_UPLOADS_DIR when that is set (then it can't
// be changed in Admin), otherwise from Admin > File storage, otherwise the
// "uploads" folder next to the server. Documents record only file names, so
// moving the files and switching the folder is all a move needs.
const fs = require("fs");
const path = require("path");

function createStorage({ store, defaultDir, envDir = "" }) {
  function current() {
    if (envDir) return path.resolve(envDir);
    const saved = store.getStorageSettings().uploadsDir;
    return saved ? path.resolve(saved) : path.resolve(defaultDir);
  }

  function ensure() {
    const dir = current();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  // Files directly in the folder (DocySign doesn't make sub-folders).
  function filesIn(dir) {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => {
        const full = path.join(dir, d.name);
        return { name: d.name, full, size: fs.statSync(full).size };
      });
  }

  function freeBytes(dir) {
    // The nearest folder that exists, for a folder that isn't made yet.
    let probe = dir;
    while (!fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
    try {
      const s = fs.statfsSync(probe);
      return s.bavail * s.bsize;
    } catch {
      return null;
    }
  }

  function status() {
    const dir = current();
    const files = filesIn(dir);
    return {
      folder: dir,
      defaultFolder: path.resolve(defaultDir),
      lockedByEnv: !!envDir,
      files: files.length,
      bytes: files.reduce((n, f) => n + f.size, 0),
      freeBytes: freeBytes(dir),
      suggestions: suggestions(),
    };
  }

  function suggestions() {
    const list = [];
    if (process.platform === "win32") {
      for (const drive of ["D", "E"]) {
        if (fs.existsSync(`${drive}:\\`)) list.push(`${drive}:\\DocySign\\uploads`);
      }
      list.push(path.join(process.env.ProgramData || "C:\\ProgramData", "DocySign", "uploads"));
    } else {
      list.push("/var/lib/docysign/uploads");
    }
    list.push(path.resolve(defaultDir));
    return [...new Set(list)];
  }

  function fail(status, message) {
    const err = new Error(message);
    err.status = status;
    return err;
  }

  function sameFolder(a, b) {
    const norm = (p) => path.resolve(p).replace(/[\\/]+$/, "");
    return process.platform === "win32" ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
  }

  function inside(child, parent) {
    const rel = path.relative(path.resolve(parent), path.resolve(child));
    return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
  }

  // Copies every file across, then switches to the new folder. Files already
  // there with the same size are kept. With removeOld, the copies left in the
  // old folder are deleted once the switch is saved.
  function moveTo(folder, { removeOld = false } = {}) {
    if (envDir) throw fail(409, "The folder is set by DOCYSIGN_UPLOADS_DIR on the server, so it can't be changed here.");
    const raw = String(folder || "").trim();
    const target = raw ? raw : path.resolve(defaultDir);
    if (!path.isAbsolute(target)) throw fail(400, "Give a full folder path, for example D:\\DocySign\\uploads.");
    const to = path.resolve(target);
    const from = current();
    if (sameFolder(from, to)) throw fail(400, "DocySign already keeps its files in that folder.");
    if (inside(to, from) || inside(from, to)) throw fail(400, "Choose a folder that isn't inside the current one, or around it.");

    try {
      fs.mkdirSync(to, { recursive: true });
      const probe = path.join(to, `.docysign-write-test-${process.pid}`);
      fs.writeFileSync(probe, "ok");
      fs.rmSync(probe, { force: true });
    } catch (err) {
      throw fail(400, `DocySign can't write to ${to}: ${err.message}`);
    }

    const files = filesIn(from);
    const needed = files.reduce((n, f) => n + f.size, 0);
    const free = freeBytes(to);
    if (free != null && free < needed + 50 * 1024 * 1024) {
      throw fail(400, `Not enough free space there: the files need ${Math.ceil(needed / 1048576)} MB plus 50 MB to spare.`);
    }

    const copy = (list) => {
      let copied = 0;
      for (const f of list) {
        const dest = path.join(to, f.name);
        if (fs.existsSync(dest) && fs.statSync(dest).size === f.size) continue;
        fs.copyFileSync(f.full, dest);
        if (fs.statSync(dest).size !== f.size) throw fail(500, `Copying ${f.name} didn't finish. Nothing was switched.`);
        copied++;
      }
      return copied;
    };
    let copied = copy(files);
    store.saveStorageSettings({ uploadsDir: sameFolder(to, defaultDir) ? "" : to });
    // A file uploaded while the copy ran went to the old folder: bring it over.
    const late = filesIn(from).filter((f) => !files.some((g) => g.name === f.name));
    copied += copy(late);

    let removed = 0;
    if (removeOld) {
      for (const f of [...files, ...late]) {
        const dest = path.join(to, f.name);
        if (fs.existsSync(dest) && fs.statSync(dest).size === f.size) {
          fs.rmSync(f.full, { force: true });
          removed++;
        }
      }
    }
    return { ...status(), moved: files.length + late.length, copied, removed, previousFolder: from };
  }

  return { current, ensure, status, moveTo };
}

module.exports = { createStorage };
