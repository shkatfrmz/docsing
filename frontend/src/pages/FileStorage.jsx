import { useEffect, useState } from "react";
import { api } from "../api.js";

function size(bytes) {
  if (bytes == null) return "unknown";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.ceil(bytes / 1024)} KB`;
}

/**
 * Admin > File storage: the folder on this machine where DocySign keeps
 * uploaded PDFs, signed documents and verified copies, and moving them.
 */
export default function FileStorage() {
  const [info, setInfo] = useState(null);
  const [folder, setFolder] = useState("");
  const [removeOld, setRemoveOld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");

  useEffect(() => {
    api.storage().then(setInfo).catch((e) => setError(e.message));
  }, []);

  async function move(e) {
    e.preventDefault();
    const target = folder.trim();
    if (!target) return;
    const note = removeOld
      ? "The files will be deleted from the current folder once they are copied."
      : "The current folder keeps its copy of the files until you delete them.";
    if (!window.confirm(`Move ${info.files} files (${size(info.bytes)}) to ${target}?\n\n${note}`)) return;
    setBusy(true);
    setError("");
    setOk("");
    try {
      const res = await api.moveStorage(target, removeOld);
      setInfo(res);
      setFolder("");
      setOk(
        `Moved ${res.moved} files. DocySign now keeps its files in ${res.folder}.` +
          (removeOld ? "" : ` The old copies are still in ${res.previousFolder}; delete them when you're sure everything opens.`)
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!info) return error ? <div className="error">{error}</div> : <div className="hint">Loading…</div>;

  return (
    <form onSubmit={move} className="card settings-card" style={{ marginBottom: 16 }}>
      <h3 className="serif" style={{ marginTop: 0 }}>File storage</h3>
      <p className="hint" style={{ marginTop: 0 }}>
        The folder on this server where DocySign keeps uploaded PDFs, signed documents and verified copies. The
        database only records their names, so back up this folder as well as the database.
      </p>

      <dl className="storage-facts">
        <dt>Current folder</dt>
        <dd><code>{info.folder}</code></dd>
        <dt>Files</dt>
        <dd>{info.files} files · {size(info.bytes)}</dd>
        <dt>Free space</dt>
        <dd>{size(info.freeBytes)} on that drive</dd>
      </dl>

      {info.lockedByEnv ? (
        <p className="hint">
          This folder is set by <code>DOCYSIGN_UPLOADS_DIR</code> on the server, so it can't be changed here. Remove that
          setting and restart DocySign to choose the folder in Admin.
        </p>
      ) : (
        <>
          <label className="label" htmlFor="storage-folder">Move files to</label>
          <input
            id="storage-folder"
            className="input"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
            placeholder={info.suggestions.find((s) => s !== info.folder) || "D:\\DocySign\\uploads"}
            autoComplete="off"
            spellCheck={false}
          />
          <div className="storage-suggestions">
            {info.suggestions.filter((s) => s.toLowerCase() !== info.folder.toLowerCase()).map((s) => (
              <button key={s} type="button" className="btn btn-ghost btn-sm" onClick={() => setFolder(s)}>
                {s === info.defaultFolder ? `${s} (default)` : s}
              </button>
            ))}
          </div>
          <p className="hint" style={{ marginTop: 6 }}>
            A full folder path on this server; it's created if needed. Every file is copied and checked before DocySign
            switches, so nothing is lost if the copy fails.
          </p>
          <label className="check-label" style={{ marginTop: 8 }}>
            <input type="checkbox" checked={removeOld} onChange={(e) => setRemoveOld(e.target.checked)} />
            Delete the files from the current folder after moving
          </label>
          <div style={{ marginTop: 14 }}>
            <button type="submit" className="btn btn-primary" disabled={busy || !folder.trim()}>
              {busy ? "Moving files…" : "Move files"}
            </button>
          </div>
        </>
      )}

      {error && <div className="error" style={{ marginTop: 12 }}>{error}</div>}
      {ok && <div className="ok" style={{ marginTop: 12 }}>{ok}</div>}
    </form>
  );
}
