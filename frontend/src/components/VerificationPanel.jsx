import { useEffect, useState } from "react";
import { api } from "../api.js";
import { COPY_CHOICES } from "../lib/verify.js";

const fullDate = (v) => (v ? new Date(v).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "");

const STATUS = {
  pending: "Waiting for you",
  approved: "Sent",
  denied: "Denied",
};

/**
 * The verification code of a completed document. The sender also chooses how
 * copies are shared and answers requests for one.
 */
export default function VerificationPanel({ env, isOwner, onChanged }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const load = () => api.verification(env.id).then(setData, (err) => setError(err.message));
  useEffect(() => {
    if (isOwner) load();
  }, [env.id, isOwner]); // eslint-disable-line react-hooks/exhaustive-deps

  const url = (data && data.url) || `${window.location.origin}/verify/${env.verifyCode}`;

  async function setCopies(copies) {
    setBusy("copies");
    setError("");
    try {
      await api.setVerifyCopies(env.id, copies);
      await load();
      onChanged && onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function decide(requestId, decision) {
    setBusy(requestId);
    setError("");
    try {
      await api.decideVerifyRequest(env.id, requestId, decision);
      await load();
      onChanged && onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy the verification link", url);
    }
  }

  const requests = (data && data.requests) || [];
  const waiting = requests.filter((r) => r.status === "pending");

  return (
    <section className="panel">
      <h2 className="panel-title">Verification</h2>
      <div className="verify-panel">
        <div className="meta">Code on every page of the signed PDF</div>
        <div className="verify-panel-code">{env.verifyCode}</div>
        <div className="person-actions">
          <a className="btn btn-ghost btn-sm" href={url} target="_blank" rel="noreferrer">Open verification page</a>
          <button type="button" className="btn btn-ghost btn-sm" onClick={copy}>{copied ? "Copied" : "Copy link"}</button>
        </div>

        {isOwner && data && (
          <>
            <label className="label" htmlFor="verify-copies" style={{ marginTop: 14 }}>When someone asks for a copy</label>
            <select
              id="verify-copies"
              className="input"
              value={data.copies}
              disabled={busy === "copies"}
              onChange={(e) => setCopies(e.target.value)}
            >
              {COPY_CHOICES.map((c) => (
                <option key={c.id} value={c.id}>{c.short}</option>
              ))}
            </select>

            {requests.length > 0 && (
              <>
                <div className="label" style={{ marginTop: 14 }}>
                  Requests{waiting.length ? ` · ${waiting.length} waiting` : ""}
                </div>
                <ul className="verify-requests">
                  {requests.map((r) => (
                    <li key={r.id}>
                      <div className="person-text">
                        <strong>{r.name}{r.company ? ` · ${r.company}` : ""}</strong>
                        <span className="meta">{r.email}</span>
                        {r.reason && <span className="meta">“{r.reason}”</span>}
                        <span className="meta">
                          {fullDate(r.confirmedAt || r.createdAt)} · {r.status === "approved" && r.auto ? "Sent automatically" : STATUS[r.status] || r.status}
                          {r.ref ? ` · ref ${r.ref}` : ""}
                          {r.downloads ? ` · downloaded` : ""}
                          {r.resends ? ` · sent again ${r.resends}×` : ""}
                        </span>
                      </div>
                      {r.status === "pending" && (
                        <div className="person-actions">
                          <button type="button" className="btn btn-primary btn-sm" disabled={!!busy} onClick={() => decide(r.id, "approve")}>
                            Approve
                          </button>
                          <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => decide(r.id, "deny")}>
                            Deny
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
        {error && <div className="error" role="alert">{error}</div>}
      </div>
    </section>
  );
}
