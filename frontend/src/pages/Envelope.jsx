import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, downloadEnvelope } from "../api.js";
import { reminderText } from "../lib/reminders.js";
import { useAuth } from "../auth.jsx";
import PdfViewer from "../components/PdfViewer.jsx";
import MenuButton from "../components/MenuButton.jsx";
import VerificationPanel from "../components/VerificationPanel.jsx";
import { StatusPill, envelopeStatus, initialsOf, recipientStatus, shortDate } from "../lib/status.jsx";
import { fieldLabel } from "../lib/fields.js";
import { foldersChanged } from "../lib/folders.js";

const fullDate = (v) => (v ? new Date(v).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "");

// The envelope's story so far, as steps for the progress line.
function timeline(env) {
  const steps = [{ label: "Created", at: env.createdAt, done: true }];
  if (env.status === "draft") {
    steps.push({ label: "Sent", done: false, note: "Not sent yet" });
    return steps;
  }
  steps.push({ label: "Sent", at: env.sentAt, done: true });
  const ordered = [...env.signers].sort((a, b) => (a.order || 0) - (b.order || 0));
  for (const s of ordered) {
    const who = (s.name || s.email).split(" ")[0];
    if (s.status === "signed") {
      // Signed by their backup in their place.
      const by = s.signedBy && s.signedBy.backup ? `${(s.signedBy.name || s.signedBy.email).split(" ")[0]} for ${who}` : who;
      steps.push({ label: `${s.role === "approver" ? "Approved" : "Signed"} by ${by}`, at: s.signedAt, done: true });
    } else if (s.status === "declined") {
      steps.push({ label: `Declined by ${who}`, at: s.declinedAt, done: true, bad: true });
    } else if (s.viewedAt) {
      steps.push({ label: `Opened by ${who}`, at: s.viewedAt, partial: true });
    } else {
      steps.push({ label: `${who} to sign`, done: false, note: s.status === "waiting" ? "Waiting for turn" : "Not opened yet" });
    }
  }
  if (env.status === "completed") steps.push({ label: "Completed", at: env.completedAt, done: true });
  else if (env.status === "voided") steps.push({ label: "Voided", at: env.voidedAt, done: true, bad: true });
  else if (env.status === "expired") steps.push({ label: "Expired", at: env.expiredAt || env.expiresAt, done: true, bad: true });
  else if (env.status === "declined") steps.push({ label: "Closed", at: env.declinedAt, done: true, bad: true });
  else steps.push({ label: "Completed", done: false, note: env.expiresAt ? `Expires ${shortDate(env.expiresAt)}` : "When everyone has signed" });
  return steps;
}

export default function Envelope() {
  const { id } = useParams();
  const nav = useNavigate();
  const { user } = useAuth();
  const [env, setEnv] = useState(null);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [busy, setBusy] = useState(false);
  const [showVoid, setShowVoid] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const [allActivity, setAllActivity] = useState(false);

  useEffect(() => {
    api.get(id).then(setEnv).catch((e) => setError(e.message));
  }, [id]);

  async function act(fn, message) {
    setBusy(true);
    setError("");
    setOk("");
    try {
      const result = await fn();
      if (message) setOk(message);
      return result;
    } catch (e) {
      setError(e.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function copyLink(token) {
    const url = `${window.location.origin}/sign/${token}`;
    try {
      await navigator.clipboard.writeText(url);
      setOk("Signing link copied.");
    } catch {
      setOk(`Signing link: ${url}`);
    }
  }

  async function remove() {
    if (!window.confirm("Delete this envelope? The document and its history are removed for good.")) return;
    if (await act(() => api.remove(id))) nav("/app");
  }

  async function remind(signerId) {
    const next = await act(() => api.remind(id, signerId), signerId ? "Reminder sent." : "Reminders sent.");
    if (next) setEnv((prev) => ({ ...next, ownerName: prev.ownerName }));
  }

  async function voidEnvelope() {
    const next = await act(() => api.voidEnvelope(id, voidReason), "Envelope voided. Everyone on it was emailed.");
    if (next) {
      setEnv((prev) => ({ ...next, ownerName: prev.ownerName }));
      setShowVoid(false);
      foldersChanged();
    }
  }

  if (!env) {
    return (
      <div className="page">
        <div className="page-title"><h1>This envelope can't be opened</h1></div>
        {error ? <div className="error" role="alert">{error}</div> : <p className="meta">Loading…</p>}
        <p className="meta">
          Envelopes open here for the sender and for recipients signed in with the email the envelope was sent to.
          Recipients without an account sign from the link in their email.
        </p>
        <Link className="btn btn-primary" to="/app">Back to Home</Link>
      </div>
    );
  }

  const isOwner = env.ownerId === user.id;
  const me = user.email.toLowerCase();
  const myTurn = env.status === "sent"
    ? env.signers.find((s) => s.email.toLowerCase() === me && s.token && s.status === "pending")
      || (() => {
        // Standing in for someone, as their backup.
        const s = env.signers.find((x) => x.status === "pending" && x.backup && x.backup.token && x.backup.email.toLowerCase() === me);
        return s ? { ...s, token: s.backup.token } : null;
      })()
    : null;
  const pending = env.signers.filter((s) => s.status === "pending");
  const canRemind = isOwner && env.status === "sent" && pending.length > 0;
  const status = envelopeStatus(env.status);
  const steps = timeline(env);
  const activity = [...(env.audit || [])].reverse();

  let primary = null;
  if (myTurn) primary = <Link className="btn btn-primary" to={`/sign/${myTurn.token}`}>Sign</Link>;
  else if (env.status === "draft" && isOwner) primary = <Link className="btn btn-primary" to={`/prepare/${id}`}>Continue editing</Link>;
  else if (canRemind) {
    primary = (
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => remind()}>
        {env.signingOrder ? "Remind current signer" : "Send reminder"}
      </button>
    );
  }

  const subline = [
    env.status === "draft" ? `Created ${fullDate(env.createdAt)}` : `Sent${env.ownerName ? ` by ${env.ownerName}` : ""} ${fullDate(env.sentAt)}`,
    env.signingOrder ? "signing in order" : null,
    env.expiresAt && env.status === "sent" ? `expires ${shortDate(env.expiresAt)}` : null,
    env.status === "sent" && env.reminderDays ? `automatic reminders ${reminderText(env.reminderDays).toLowerCase()}` : null,
  ].filter(Boolean).join(" · ");

  return (
    <div className="page page-wide">
      <nav aria-label="Breadcrumb" className="breadcrumb">
        <Link to="/app">Home</Link>
        <span aria-hidden="true">/</span>
        <span>{env.title}</span>
      </nav>

      <div className="page-title">
        <div className="title-block">
          <div className="title-line">
            <h1>{env.title}</h1>
            <StatusPill {...status} />
          </div>
          <span className="meta">{subline}</span>
        </div>
        <div className="page-actions">
          {env.status !== "draft" && (
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => act(() => downloadEnvelope(id))}>
              {env.status === "completed" ? "Download signed PDF" : "Download"}
            </button>
          )}
          <MenuButton
            items={[
              canRemind && myTurn ? { label: env.signingOrder ? "Remind current signer" : "Send reminder", disabled: busy, onClick: () => remind() } : null,
              env.status !== "draft" ? { label: "Preview and print", onClick: () => nav(`/preview/${id}`) } : null,
              isOwner ? { label: "Duplicate", disabled: busy, onClick: async () => {
                const copy = await act(() => api.duplicate(id));
                if (copy) nav(`/prepare/${copy.id}`);
              } } : null,
              isOwner ? { label: "Save as template", disabled: busy, onClick: () => act(() => api.saveTemplate(id, env.title), "Saved as a template. Find it under Templates.") } : null,
              isOwner && env.status === "sent" ? { label: "Void envelope", danger: true, onClick: () => setShowVoid(true) } : null,
              isOwner && env.status !== "sent" ? { label: "Delete", danger: true, onClick: remove } : null,
            ]}
          />
          {primary}
        </div>
      </div>

      {error && <div className="error" role="alert">{error}</div>}
      {ok && <div className="notice notice-success" role="status">{ok}</div>}
      {env.status === "declined" && (
        <div className="notice notice-danger">Declined{env.declineReason ? `: “${env.declineReason}”` : "."} No more signatures will be collected.</div>
      )}
      {env.status === "voided" && (
        <div className="notice notice-neutral">Voided{env.voidReason ? `: “${env.voidReason}”` : "."} No more signatures will be collected.</div>
      )}
      {env.status === "expired" && <div className="notice notice-neutral">This envelope expired before everyone signed.</div>}

      <ol className="progress-line" aria-label="Progress">
        {steps.map((st, i) => (
          <li key={i} className={st.bad ? "is-bad" : st.done ? "is-done" : st.partial ? "is-partial" : ""}>
            <span className="progress-bar" />
            <span className="progress-label">{st.label}</span>
            <span className="progress-when">{st.at ? fullDate(st.at) : st.note || ""}</span>
          </li>
        ))}
      </ol>

      <div className="detail-layout">
        <section className="panel detail-doc" aria-label="Document">
          <div className="panel-toolbar panel-toolbar-plain">
            <span className="meta">{env.fileName}{env.pageCount ? ` · ${env.pageCount} ${env.pageCount === 1 ? "page" : "pages"}` : ""}</span>
          </div>
          <div className="doc-stage">
            <PdfViewer
              src={`/api/envelopes/${id}/file?s=${env.status}`}
              fields={env.status === "completed" ? [] : env.fields}
              renderValue={(f) => {
                if (f.type === "checkbox") return f.value === "Yes" ? "X" : "";
                if (f.value && f.value.startsWith("data:image")) {
                  return <img src={f.value} alt="" style={{ width: "100%", height: "100%", objectFit: "contain" }} />;
                }
                const owner = env.signers.find((s) => s.id === f.signerId);
                return f.value || `${fieldLabel(f.type)}${owner ? ` · ${(owner.name || owner.email).split(" ")[0]}` : ""}`;
              }}
            />
          </div>
        </section>

        <aside className="detail-side">
          <section className="panel">
            <h2 className="panel-title">Recipients</h2>
            {[...env.signers].sort((a, b) => (a.order || 0) - (b.order || 0)).map((s, i) => {
              const st = recipientStatus(s);
              const b = s.backup;
              const when = s.signedAt
                ? `${st.label}${s.signedBy && s.signedBy.backup ? ` by ${s.signedBy.name}, their backup,` : ""} ${fullDate(s.signedAt)}`
                : s.declinedAt
                  ? `Declined ${fullDate(s.declinedAt)}`
                  : s.viewedAt
                    ? `Opened ${fullDate(s.viewedAt)} · not signed yet`
                    : st.label;
              return (
                <div key={s.id} className="person-row">
                  <span className={`avatar avatar-${st.tone}`} aria-hidden="true">{initialsOf(s.name, s.email)}</span>
                  <div className="person-text">
                    <strong>{env.signingOrder ? `${i + 1}. ` : ""}{s.name || s.email}</strong>
                    <span className="meta">{s.email}{s.role === "approver" ? " · approver" : ""}</span>
                    <span className={`person-state tone-${st.tone}`}>{when}</span>
                    {s.lastRemindedAt && s.status === "pending" && <span className="meta">Reminded {fullDate(s.lastRemindedAt)}</span>}
                    {b && (
                      <span className="meta person-backup">
                        Backup: {b.name} ({b.email}) · {s.status === "signed"
                          ? (s.signedBy && s.signedBy.backup ? "signed it" : "not needed")
                          : b.status === "active" ? `asked ${fullDate(b.activatedAt)}, can sign now`
                          : b.status === "returned" ? `handed it back ${fullDate(b.returnedAt)}`
                          : env.status === "sent" ? `asked if not signed within ${env.backupAfterDays || 2} ${(env.backupAfterDays || 2) === 1 ? "day" : "days"}`
                          : "not needed"}
                      </span>
                    )}
                    {isOwner && env.status === "sent" && s.status === "pending" && s.token && (
                      <div className="person-actions">
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => remind(s.id)}>Remind</button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => copyLink(s.token)}>Copy signing link</button>
                        {b && b.token && (
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => copyLink(b.token)}>Copy backup's link</button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {(env.cc || []).length > 0 && (
              <div className="panel-foot">
                <span className="meta">Copied: {env.cc.map((c) => c.name || c.email).join(", ")}</span>
              </div>
            )}
          </section>

          {env.verifyCode && (
            <VerificationPanel env={env} isOwner={isOwner} onChanged={() => api.get(id).then(setEnv).catch(() => {})} />
          )}

          <section className="panel">
            <h2 className="panel-title">Activity</h2>
            <ul className="activity">
              {(allActivity ? activity : activity.slice(0, 6)).map((a) => (
                <li key={a.id}>
                  <span>{a.actor === "DocySign" ? a.action : `${a.actor}: ${a.action}`}</span>
                  <span className="meta">{fullDate(a.at)}</span>
                </li>
              ))}
            </ul>
            {activity.length > 6 && (
              <div className="panel-foot">
                <button type="button" className="link-button" onClick={() => setAllActivity((v) => !v)}>
                  {allActivity ? "Show less" : `Show all ${activity.length} events`}
                </button>
              </div>
            )}
          </section>
        </aside>
      </div>

      {showVoid && (
        <div className="modal-back" onClick={() => setShowVoid(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="void-title" onClick={(e) => e.stopPropagation()}>
            <h2 id="void-title" className="modal-title">Void “{env.title}”?</h2>
            <p className="meta">Everyone on the envelope will be emailed, and no more signatures will be collected.</p>
            <label className="label" htmlFor="void-reason">Reason (optional)</label>
            <textarea
              id="void-reason"
              className="input"
              rows={3}
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="Wrong document, terms changed…"
            />
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setShowVoid(false)}>Keep it open</button>
              <button type="button" className="btn btn-danger" disabled={busy} onClick={voidEnvelope}>
                {busy ? "Voiding…" : "Void and notify"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
