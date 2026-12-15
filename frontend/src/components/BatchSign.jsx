import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api.js";
import SignatureCapture from "./SignatureCapture.jsx";
import { initialsOf, typedSignature } from "../lib/signature.js";
import { wantsInitials } from "../lib/batch.js";

const CHUNK = 10;

/**
 * Signs several documents at once with one signature. `items` are envelopes
 * with `me`, the person's own recipient entry (with its signing link).
 */
export default function BatchSign({ items, user, onClose, onDone }) {
  const email = user.email.toLowerCase();
  const [saved, setSaved] = useState(null);
  const [fresh, setFresh] = useState("");
  const [redraw, setRedraw] = useState(false);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [done, setDone] = useState(0);
  const count = items.length;
  const plural = count === 1 ? "document" : "documents";

  useEffect(() => {
    api.signature().then(setSaved, () => setSaved({ signature: "", initials: "" }));
  }, []);

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape" && !busy) close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const useSaved = !!(saved && saved.signature && !redraw);
  const signature = useSaved ? saved.signature : fresh;
  const needsInitials = wantsInitials(items, email);
  const initials = (saved && saved.initials) || typedSignature(initialsOf(user.name));

  function close() {
    if (result) onDone();
    else onClose();
  }

  async function submit(e) {
    e.preventDefault();
    if (!signature) return setError("Draw, type or upload your signature first");
    if (!agree) return setError("Tick the box to confirm you have reviewed the documents");
    setBusy(true);
    setError("");
    setDone(0);
    // A few at a time, so a long list shows how far it has got.
    const tokens = items.map((env) => env.me.token);
    const all = { signed: 0, results: [] };
    try {
      for (let i = 0; i < tokens.length; i += CHUNK) {
        const res = await api.signBatch({
          tokens: tokens.slice(i, i + CHUNK),
          total: tokens.length,
          agree: true,
          signature: useSaved ? undefined : signature,
          initials: needsInitials ? initials : undefined,
          date: new Date().toLocaleDateString(),
        });
        all.signed += res.signed;
        all.results.push(...res.results);
        setDone(Math.min(i + CHUNK, tokens.length));
      }
      setResult(all);
    } catch (err) {
      // Show what was signed before the error, so nothing is signed twice.
      if (all.results.length) setResult(all);
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-back" onClick={() => !busy && close()}>
      <div className="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="batch-title" onClick={(e) => e.stopPropagation()}>
        {result ? (
          <>
            <h2 id="batch-title" className="modal-title">
              {result.signed === count ? `All ${count} ${plural} signed` : `${result.signed} of ${count} signed`}
            </h2>
            {error && <div className="error" role="alert">Stopped before the rest: {error}</div>}
            <ul className="batch-list">
              {result.results.map((r) => (
                <li key={r.token} className={r.ok ? "batch-ok" : "batch-fail"}>
                  <span className="batch-mark" aria-hidden="true">{r.ok ? "✓" : "!"}</span>
                  <span className="batch-name">
                    <strong>{r.title || "Document"}</strong>
                    <span>{r.ok ? (r.completed ? "Signed. Everyone has signed, so the signed PDF is ready." : "Signed. Sent on to the next person.") : r.error}</span>
                  </span>
                  {!r.ok && r.needsOwn && <Link className="btn btn-primary btn-sm" to={`/sign/${r.token}`}>Sign</Link>}
                </li>
              ))}
            </ul>
            <div className="modal-actions">
              <button type="button" className="btn btn-primary" onClick={onDone}>Done</button>
            </div>
          </>
        ) : (
          <form onSubmit={submit}>
            <h2 id="batch-title" className="modal-title">Sign {count} {plural} together</h2>
            <p className="meta">Each one gets your signature{needsInitials ? ", your initials" : ""}, today's date and your name where the sender asked for them. Open any of them first to read it.</p>
            <ul className="batch-list batch-scroll">
              {items.map((env) => (
                <li key={env.id}>
                  <span className="batch-name">
                    <strong>{env.title}</strong>
                    <span>{env.fileName}</span>
                  </span>
                  <a className="btn btn-ghost btn-sm" href={`/sign/${env.me.token}`} target="_blank" rel="noreferrer">Review</a>
                </li>
              ))}
            </ul>

            <div className="label">Your signature</div>
            {saved === null ? (
              <p className="meta">Loading…</p>
            ) : useSaved ? (
              <div className="batch-sig">
                <img src={saved.signature} alt="Your saved signature" />
                {needsInitials && <img className="batch-initials" src={initials} alt="Your initials" />}
                <button type="button" className="link-button" onClick={() => setRedraw(true)}>Use a different signature</button>
              </div>
            ) : (
              <SignatureCapture onChange={setFresh} name={user.name} />
            )}

            <label className="check-label batch-agree">
              <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
              I have reviewed {count === 1 ? "this document" : `these ${count} documents`} and agree to sign {count === 1 ? "it" : "them"} electronically.
            </label>
            {error && <div className="error" role="alert">{error}</div>}
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={busy || !agree || !signature}>
                {busy ? (count > CHUNK ? `Signing… ${done} of ${count}` : "Signing…") : `Sign ${count} ${plural}`}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
