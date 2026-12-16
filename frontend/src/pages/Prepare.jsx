import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api.js";
import { reminderText } from "../lib/reminders.js";
import { useAuth } from "../auth.jsx";
import PeopleInput from "../components/PeopleInput.jsx";
import PdfViewer from "../components/PdfViewer.jsx";
import { fieldLabel, recipientColor, withEveryPage } from "../lib/fields.js";
import { COPY_CHOICES } from "../lib/verify.js";

const FIELD_TYPES = [
  { type: "signature", w: 24, h: 8 },
  { type: "initials", w: 10, h: 7 },
  { type: "name", w: 22, h: 6 },
  { type: "date", w: 16, h: 6 },
  { type: "text", w: 20, h: 6 },
  { type: "checkbox", w: 4, h: 4 },
];

const STEPS = [
  { id: 1, label: "Recipients" },
  { id: 2, label: "Fields" },
  { id: 3, label: "Review and send" },
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DRAG_TYPE = "application/x-docysign-field";

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function ordinal(n) {
  const rem = n % 100;
  if (rem >= 11 && rem <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] || "th"}`;
}

function firstName(person) {
  return String(person?.name || person?.email || "Recipient").split(/\s+/)[0];
}

function Check() {
  return (
    <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 6.5l2.5 2.5L10 3.5" />
    </svg>
  );
}

export default function Prepare() {
  const { id } = useParams();
  const nav = useNavigate();
  const { user } = useAuth();
  const [env, setEnv] = useState(null);
  const [step, setStep] = useState(1);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [signers, setSigners] = useState([]);
  const [fields, setFields] = useState([]);
  const [cc, setCc] = useState([]);
  const [signingOrder, setSigningOrder] = useState(false);
  const [expiresAt, setExpiresAt] = useState("");
  const [reminderDays, setReminderDays] = useState(3);
  const [backupAfterDays, setBackupAfterDays] = useState(2);
  const [verifyCopies, setVerifyCopies] = useState("manual");
  const [signEveryPage, setSignEveryPage] = useState(false);
  const [contacts, setContacts] = useState([]);
  const [currentSignerId, setCurrentSignerId] = useState("");
  const [placing, setPlacing] = useState(null);
  const [activeId, setActiveId] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [savedAt, setSavedAt] = useState(null);
  const [docVersion, setDocVersion] = useState(0);
  const [turning, setTurning] = useState(false);
  // What the server last stored, to tell whether there are unsaved changes.
  const savedPayload = useRef("");

  useEffect(() => {
    api.get(id).then((data) => {
      if (data.status !== "draft") {
        nav(`/envelope/${id}`, { replace: true });
        return;
      }
      const list = data.signers.length ? data.signers : [{
        id: uid(), name: user.name, email: user.email, role: "signer", order: 1,
      }];
      setEnv(data);
      setTitle(data.title);
      setMessage(data.message || "");
      setSigners(list);
      // Only the boxes the sender placed; the every-page copies are made from them.
      setFields((data.fields || []).filter((f) => !f.repeatOf));
      setSignEveryPage(!!data.signEveryPage);
      setCc(data.cc || []);
      setSigningOrder(!!data.signingOrder);
      setExpiresAt(data.expiresAt ? data.expiresAt.slice(0, 10) : "");
      setReminderDays(typeof data.reminderDays === "number" ? data.reminderDays : 3);
      setBackupAfterDays(typeof data.backupAfterDays === "number" ? data.backupAfterDays : 2);
      setVerifyCopies(data.verifyCopies || "manual");
      setCurrentSignerId(list[0].id);
      // A new document starts with recipients. A draft that already has
      // fields placed picks up where it was left, on the fields.
      const resuming = (data.fields || []).length > 0 && list.every((s) => s.name && s.email);
      setStep(resuming ? 2 : 1);
      savedPayload.current = "";
    }).catch((e) => setError(e.message));
    api.contacts().then(setContacts).catch(() => {});
  }, [id, nav, user]);

  const payload = useMemo(() => ({
    title,
    message,
    signers: signers.map((s, i) => ({ ...s, order: i + 1, backup: s.backup ? { name: s.backup.name, email: s.backup.email } : null })),
    fields,
    cc,
    signingOrder,
    expiresAt: expiresAt || null,
    reminderDays,
    backupAfterDays,
    verifyCopies,
    signEveryPage,
  }), [title, message, signers, fields, cc, signingOrder, expiresAt, reminderDays, backupAfterDays, verifyCopies, signEveryPage]);

  const pageCount = (env && env.pageCount) || 1;
  // What the document shows: the placed boxes plus their every-page copies.
  const shownFields = useMemo(() => withEveryPage(fields, signEveryPage, pageCount), [fields, signEveryPage, pageCount]);
  // A copy stands for the box it repeats: moving or removing it changes that box.
  const sourceId = (fid) => (shownFields.find((f) => f.id === fid) || {}).repeatOf || fid;

  // The first payload after loading is the saved state.
  const serialized = JSON.stringify(payload);
  if (env && !savedPayload.current) savedPayload.current = serialized;
  const dirty = !!env && serialized !== savedPayload.current;

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const colorOf = (signerId) => recipientColor(Math.max(0, signers.findIndex((s) => s.id === signerId)));
  const fieldCount = (signerId) => fields.filter((f) => f.signerId === signerId).length;
  const currentSigner = signers.find((s) => s.id === currentSignerId) || signers[0] || null;
  const activeField = fields.find((f) => f.id === activeId) || null;

  // The same checks the server makes before sending, shown up front.
  const problems = useMemo(() => {
    const list = [];
    if (!signers.length) list.push({ step: 1, text: "Add at least one recipient." });
    signers.forEach((s, i) => {
      const who = s.name || `Recipient ${i + 1}`;
      if (!s.name.trim() || !s.email.trim()) list.push({ step: 1, text: `${who} needs a name and an email address.` });
      else if (!EMAIL_RE.test(s.email.trim())) list.push({ step: 1, text: `${s.email} is not a valid email address.` });
    });
    const emails = signers.map((s) => s.email.trim().toLowerCase()).filter(Boolean);
    const repeated = emails.find((e, i) => emails.indexOf(e) !== i);
    if (repeated) list.push({ step: 1, text: `${repeated} is listed more than once.` });
    signers.forEach((s, i) => {
      const b = s.backup;
      if (!b) return;
      const who = s.name || `Recipient ${i + 1}`;
      if (!b.name.trim() || !b.email.trim()) list.push({ step: 1, text: `${who}'s backup needs a name and an email address.` });
      else if (!EMAIL_RE.test(b.email.trim())) list.push({ step: 1, text: `${b.email} is not a valid email address.` });
      else if (emails.includes(b.email.trim().toLowerCase())) list.push({ step: 1, text: `${b.email} is already a recipient, so they can't also be ${who}'s backup.` });
    });
    if (!fields.length) list.push({ step: 2, text: "Place at least one field on the document." });
    signers
      .filter((s) => s.role !== "approver" && fields.length && !fieldCount(s.id))
      .forEach((s) => list.push({ step: 2, text: `${s.name || s.email || "A recipient"} has nothing to sign. Place a field for them or make them an approver.` }));
    if (expiresAt && new Date(`${expiresAt}T23:59:59`) < new Date()) {
      list.push({ step: 1, text: "The expiration date has already passed." });
    }
    return list;
  }, [signers, fields, expiresAt]);

  function addSigner(preset) {
    const next = {
      id: uid(),
      name: preset?.name || "",
      email: preset?.email || "",
      role: "signer",
      order: signers.length + 1,
    };
    setSigners((prev) => [...prev, next]);
  }

  function moveSigner(sid, dir) {
    setSigners((prev) => {
      const idx = prev.findIndex((s) => s.id === sid);
      const next = idx + dir;
      if (idx < 0 || next < 0 || next >= prev.length) return prev;
      const copy = [...prev];
      [copy[idx], copy[next]] = [copy[next], copy[idx]];
      return copy.map((s, i) => ({ ...s, order: i + 1 }));
    });
  }

  function updateSigner(sid, patch) {
    setSigners((prev) => prev.map((s) => (s.id === sid ? { ...s, ...patch } : s)));
  }

  function updateBackup(sid, patch) {
    setSigners((prev) => prev.map((s) => (s.id === sid ? { ...s, backup: patch && { ...(s.backup || { name: "", email: "" }), ...patch } } : s)));
  }

  function removeSigner(sid) {
    setSigners((prev) => prev.filter((s) => s.id !== sid));
    setFields((prev) => prev.filter((f) => f.signerId !== sid));
    if (currentSignerId === sid) setCurrentSignerId(signers.find((s) => s.id !== sid)?.id || "");
  }

  function addCc(preset) {
    setCc((prev) => [...prev, { id: uid(), name: preset?.name || "", email: preset?.email || "" }]);
  }

  function updateCc(cid, patch) {
    setCc((prev) => prev.map((c) => (c.id === cid ? { ...c, ...patch } : c)));
  }

  function removeCc(cid) {
    setCc((prev) => prev.filter((c) => c.id !== cid));
  }

  function updateField(fid, patch) {
    setFields((prev) => prev.map((f) => (f.id === fid ? { ...f, ...patch } : f)));
  }

  function removeField(fid) {
    setFields((prev) => prev.filter((f) => f.id !== fid));
    setActiveId((cur) => (cur === fid ? null : cur));
  }

  function placeField({ type, signerId, page, x, y }) {
    const spec = FIELD_TYPES.find((t) => t.type === type);
    if (!spec || !signerId) return;
    const field = {
      id: uid(),
      type,
      signerId,
      page,
      x: Math.min(100 - spec.w, Math.max(0, x - spec.w / 2)),
      y: Math.min(100 - spec.h, Math.max(0, y - spec.h / 2)),
      w: spec.w,
      h: spec.h,
      required: true,
      value: "",
    };
    setFields((prev) => [...prev, field]);
    setActiveId(field.id);
    setPlacing(null);
  }

  useEffect(() => {
    function onKey(e) {
      if (e.key === "Escape") {
        setPlacing(null);
        return;
      }
      if (!activeId || step !== 2) return;
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      e.preventDefault();
      removeField(activeId);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeId, step]);

  async function persist() {
    await api.update(id, payload);
    savedPayload.current = serialized;
    setSavedAt(new Date());
  }

  async function goToStep(next) {
    if (next === step) return;
    setError("");
    if (dirty) {
      setBusy(true);
      try {
        await persist();
      } catch (e) {
        setError(e.message);
        setBusy(false);
        return;
      }
      setBusy(false);
    }
    setPlacing(null);
    setStep(next);
    window.scrollTo(0, 0);
  }

  // Turns a page (or every page) so sideways content reads upright before
  // fields go on it. Fields already placed move with their page.
  async function turnPages(page, by) {
    setError("");
    setTurning(true);
    try {
      if (dirty) await persist();
      const res = await api.rotate(id, { page, by });
      setFields((res.fields || []).filter((f) => !f.repeatOf));
      setActiveId(null);
      savedPayload.current = "";
      setDocVersion((v) => v + 1);
    } catch (e) {
      setError(e.message);
    } finally {
      setTurning(false);
    }
  }

  async function saveDraft() {
    setBusy(true);
    setError("");
    try {
      await persist();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    setBusy(true);
    setError("");
    try {
      await persist();
      await api.send(id);
      nav(`/envelope/${id}`);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  if (!env) return <div className="page">{error || "Loading…"}</div>;

  const saveState = busy ? "Saving…" : dirty ? "Unsaved changes" : savedAt ? "Saved" : "";

  return (
    <div className="prep-shell">
      <header className="prep-bar">
        <Link to="/app" className="prep-back">
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M10 3L5 8l5 5" /></svg>
          Home
        </Link>
        <div className="prep-title">{title || "Untitled"}</div>
        <nav aria-label="Steps" className="prep-steps">
          {STEPS.map((s, i) => (
            <span key={s.id} className="prep-step-wrap">
              {i > 0 && <span className="prep-step-line" aria-hidden="true" />}
              <button
                type="button"
                className={`prep-step ${step === s.id ? "is-current" : ""} ${step > s.id ? "is-done" : ""}`}
                aria-current={step === s.id ? "step" : undefined}
                disabled={busy}
                onClick={() => goToStep(s.id)}
              >
                <span className="prep-step-num">{step > s.id ? <Check /> : s.id}</span>
                <span className="prep-step-label">{s.label}</span>
              </button>
            </span>
          ))}
        </nav>
        <div className="prep-actions">
          {saveState && <span className="meta">{saveState}</span>}
          {dirty && (
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={saveDraft}>Save draft</button>
          )}
          {step > 1 && (
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => goToStep(step - 1)}>Back</button>
          )}
          {step < 3 ? (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => goToStep(step + 1)}>
              Next: {STEPS[step].label}
            </button>
          ) : (
            <button type="button" className="btn btn-primary" disabled={busy || problems.length > 0} onClick={send}>
              {busy ? "Sending…" : "Send for signature"}
            </button>
          )}
        </div>
      </header>

      {error && <div className="prep-error error" role="alert">{error}</div>}

      {step === 1 && (
        <div className="prep-form">
          <section className="card">
            <h2 className="prep-h">Who needs to sign?</h2>
            <label className="check-label" style={{ marginBottom: 12 }}>
              <input type="checkbox" checked={signingOrder} onChange={(e) => setSigningOrder(e.target.checked)} />
              Sign in order: each person gets the document after the one before them finishes
            </label>
            <ol className="prep-recipients">
              {signers.map((s, i) => (
                <li key={s.id} className="prep-recipient" style={{ "--rc": colorOf(s.id) }}>
                  <span className="prep-recipient-dot" aria-hidden="true">{i + 1}</span>
                  <div className="prep-recipient-fields">
                    <label className="sr-only" htmlFor={`rn-${s.id}`}>Name of recipient {i + 1}</label>
                    <PeopleInput browse id={`rn-${s.id}`} className="input" placeholder="Full name" value={s.name} onChange={(v) => updateSigner(s.id, { name: v })} onPick={(p) => updateSigner(s.id, { name: p.name, email: p.email })} />
                    <label className="sr-only" htmlFor={`re-${s.id}`}>Email of recipient {i + 1}</label>
                    <PeopleInput id={`re-${s.id}`} className="input" type="email" placeholder="Email" value={s.email} onChange={(v) => updateSigner(s.id, { email: v })} onPick={(p) => updateSigner(s.id, { name: p.name, email: p.email })} />
                    <label className="sr-only" htmlFor={`rr-${s.id}`}>Role of recipient {i + 1}</label>
                    <select id={`rr-${s.id}`} className="input" value={s.role} onChange={(e) => updateSigner(s.id, { role: e.target.value })}>
                      <option value="signer">Needs to sign</option>
                      <option value="approver">Needs to approve</option>
                    </select>
                  </div>
                  <div className="prep-recipient-tools">
                    {signingOrder && <span className="meta">Signs {ordinal(i + 1)}</span>}
                    {signingOrder && (
                      <>
                        <button type="button" className="btn btn-ghost btn-sm" aria-label={`Move ${s.name || "recipient"} up`} disabled={i === 0} onClick={() => moveSigner(s.id, -1)}>Up</button>
                        <button type="button" className="btn btn-ghost btn-sm" aria-label={`Move ${s.name || "recipient"} down`} disabled={i === signers.length - 1} onClick={() => moveSigner(s.id, 1)}>Down</button>
                      </>
                    )}
                    {signers.length > 1 && (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => removeSigner(s.id)}>Remove</button>
                    )}
                  </div>
                  {s.backup ? (
                    <div className="prep-backup">
                      <span className="prep-backup-label">Backup if {s.name ? s.name.split(" ")[0] : "they"} {s.name ? "is" : "are"} away</span>
                      <label className="sr-only" htmlFor={`bn-${s.id}`}>Name of the backup for recipient {i + 1}</label>
                      <PeopleInput browse id={`bn-${s.id}`} className="input" placeholder="Backup's full name" value={s.backup.name} onChange={(v) => updateBackup(s.id, { name: v })} onPick={(p) => updateBackup(s.id, { name: p.name, email: p.email })} />
                      <label className="sr-only" htmlFor={`be-${s.id}`}>Email of the backup for recipient {i + 1}</label>
                      <PeopleInput id={`be-${s.id}`} className="input" type="email" placeholder="Backup's email" value={s.backup.email} onChange={(v) => updateBackup(s.id, { email: v })} onPick={(p) => updateBackup(s.id, { name: p.name, email: p.email })} />
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => updateBackup(s.id, null)}>Remove backup</button>
                    </div>
                  ) : (
                    <button type="button" className="btn btn-ghost btn-sm prep-backup-add" onClick={() => updateBackup(s.id, {})}>
                      Add a backup signer
                    </button>
                  )}
                </li>
              ))}
            </ol>
            <div className="row" style={{ marginTop: 12 }}>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => addSigner()}>Add recipient</button>
              {!!contacts.length && (
                <select
                  className="input"
                  style={{ width: "auto", minWidth: 220 }}
                  aria-label="Add a recipient from contacts"
                  defaultValue=""
                  onChange={(e) => {
                    const c = contacts.find((x) => x.id === e.target.value);
                    if (c) addSigner(c);
                    e.target.value = "";
                  }}
                >
                  <option value="">Add from contacts…</option>
                  {contacts.map((c) => (
                    <option key={c.id} value={c.id}>{c.name} ({c.email})</option>
                  ))}
                </select>
              )}
            </div>
          </section>

          <section className="card">
            <h2 className="prep-h">Send a copy to (optional)</h2>
            <p className="meta" style={{ marginTop: 0 }}>They are kept informed and get the signed PDF, but do not sign.</p>
            {cc.map((c, i) => (
              <div key={c.id} className="prep-cc">
                <label className="sr-only" htmlFor={`cn-${c.id}`}>Name of copy recipient {i + 1}</label>
                <PeopleInput browse id={`cn-${c.id}`} className="input" placeholder="Name" value={c.name} onChange={(v) => updateCc(c.id, { name: v })} onPick={(p) => updateCc(c.id, { name: p.name, email: p.email })} />
                <label className="sr-only" htmlFor={`ce-${c.id}`}>Email of copy recipient {i + 1}</label>
                <PeopleInput id={`ce-${c.id}`} className="input" type="email" placeholder="Email" value={c.email} onChange={(v) => updateCc(c.id, { email: v })} onPick={(p) => updateCc(c.id, { name: p.name, email: p.email })} />
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => removeCc(c.id)}>Remove</button>
              </div>
            ))}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => addCc()}>Add a copy recipient</button>
          </section>

          <section className="card">
            <h2 className="prep-h">Details</h2>
            <label className="label" htmlFor="prep-title">Document title</label>
            <input id="prep-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
            <label className="label" htmlFor="prep-message" style={{ marginTop: 12 }}>Message to recipients</label>
            <textarea id="prep-message" className="textarea" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Please review and sign." />
            <label className="label" htmlFor="prep-expiry" style={{ marginTop: 12 }}>Expires (optional)</label>
            <input
              id="prep-expiry"
              className="input"
              type="date"
              style={{ maxWidth: 240 }}
              min={new Date().toISOString().slice(0, 10)}
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
            />
            <label className="label" htmlFor="prep-remind" style={{ marginTop: 12 }}>Remind people who haven't signed</label>
            <select id="prep-remind" className="input" style={{ maxWidth: 240 }} value={reminderDays} onChange={(e) => setReminderDays(Number(e.target.value))}>
              <option value={1}>Every day</option>
              <option value={2}>Every 2 days</option>
              <option value={3}>Every 3 days</option>
              <option value={7}>Every week</option>
              <option value={0}>Never</option>
            </select>
            <div className="hint">Sent by email until they sign, at most 5 times. You can still remind them yourself at any time.</div>
            {signers.some((s) => s.backup) && (
              <>
                <label className="label" htmlFor="prep-backup-days" style={{ marginTop: 12 }}>Send to the backup if not signed within</label>
                <select id="prep-backup-days" className="input" style={{ maxWidth: 240 }} value={backupAfterDays} onChange={(e) => setBackupAfterDays(Number(e.target.value))}>
                  <option value={1}>1 day</option>
                  <option value={2}>2 days</option>
                  <option value={3}>3 days</option>
                  <option value={5}>5 days</option>
                </select>
                <div className="hint">Then either of them can sign, and the first signature counts. The backup can also hand it back.</div>
              </>
            )}
          </section>
        </div>
      )}

      {step === 2 && (
        <div className="prep-layout">
          <aside className="prep-side">
            <section>
              <h2 className="sign-side-title">Placing fields for</h2>
              {signers.map((s, i) => (
                <button
                  type="button"
                  key={s.id}
                  className={`prep-who ${currentSigner && currentSigner.id === s.id ? "is-current" : ""}`}
                  style={{ "--rc": colorOf(s.id) }}
                  aria-pressed={currentSigner && currentSigner.id === s.id}
                  onClick={() => {
                    setCurrentSignerId(s.id);
                    if (placing) setPlacing({ ...placing, signerId: s.id });
                  }}
                >
                  <span className="prep-who-dot" aria-hidden="true" />
                  <span className="prep-who-text">
                    <span className="prep-who-name">{s.name || s.email || `Recipient ${i + 1}`}</span>
                    <span className="prep-who-meta">
                      {signingOrder ? `Signs ${ordinal(i + 1)} · ` : ""}
                      {s.role === "approver" ? "Approver · " : ""}
                      {fieldCount(s.id)} {fieldCount(s.id) === 1 ? "field" : "fields"}
                    </span>
                  </span>
                </button>
              ))}
            </section>

            <section>
              <h2 className="sign-side-title">Add a field</h2>
              <div className="prep-palette">
                {FIELD_TYPES.map((t) => {
                  const on = placing && placing.type === t.type;
                  return (
                    <button
                      type="button"
                      key={t.type}
                      className={`prep-tool ${on ? "is-on" : ""}`}
                      aria-pressed={!!on}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(DRAG_TYPE, t.type);
                        e.dataTransfer.effectAllowed = "copy";
                      }}
                      onClick={() => setPlacing(on ? null : { type: t.type, signerId: currentSigner?.id })}
                    >
                      {fieldLabel(t.type)}
                    </button>
                  );
                })}
              </div>
              <p className="hint" style={{ margin: 0 }}>
                {placing
                  ? `Click the page to place a ${fieldLabel(placing.type).toLowerCase()} field for ${firstName(currentSigner)}. Esc cancels.`
                  : "Drag a field onto the page, or click one and then click the page."}
              </p>
            </section>

            <section>
              <h2 className="sign-side-title" id="copies-title">Verification</h2>
              <p className="hint" style={{ margin: "0 0 8px" }}>
                The signed PDF gets a QR code. Anyone who scans it sees who signed and can check their copy. When they
                ask for a copy of the signed document:
              </p>
              <div className="copies-choice" role="radiogroup" aria-labelledby="copies-title">
                {COPY_CHOICES.map((c) => (
                  <label key={c.id} className="check-label">
                    <input type="radio" name="verify-copies" value={c.id} checked={verifyCopies === c.id} onChange={() => setVerifyCopies(c.id)} />
                    <span>
                      <strong>{c.short}</strong>
                      <span className="meta" style={{ display: "block" }}>{c.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
              <label className="check-label every-page">
                <input type="checkbox" checked={signEveryPage} onChange={(e) => setSignEveryPage(e.target.checked)} />
                <span>
                  <strong>Sign on every page</strong>
                  <span className="meta" style={{ display: "block" }}>
                    {pageCount > 1
                      ? `Each signature and initials box is repeated on all ${pageCount} pages, in the same spot. Signers sign once and it fills every page.`
                      : "This document has one page, so there's nothing to repeat."}
                  </span>
                </span>
              </label>
            </section>

            {activeField && (
              <section className="prep-selected">
                <h2 className="prep-selected-title">Selected: {fieldLabel(activeField.type)}</h2>
                <label className="label" htmlFor="sel-assignee" style={{ margin: 0 }}>Assigned to</label>
                <select
                  id="sel-assignee"
                  className="input"
                  value={activeField.signerId}
                  onChange={(e) => updateField(activeField.id, { signerId: e.target.value })}
                >
                  {signers.map((s, i) => (
                    <option key={s.id} value={s.id}>{s.name || s.email || `Recipient ${i + 1}`}</option>
                  ))}
                </select>
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={activeField.required !== false}
                    onChange={(e) => updateField(activeField.id, { required: e.target.checked })}
                  />
                  Required to finish
                </label>
                <button type="button" className="btn btn-danger btn-sm" onClick={() => removeField(activeField.id)}>Remove field</button>
              </section>
            )}
          </aside>

          <main className="prep-doc">
            <div className="prep-doc-meta">
              <span>{fields.length} {fields.length === 1 ? "field" : "fields"} placed</span>
              <span className="prep-turn-all">
                Text sideways?
                <button type="button" className="btn btn-ghost btn-sm" disabled={turning} onClick={() => turnPages(null, 90)} title="Turn every page a quarter turn clockwise">
                  ⟳ Rotate all pages
                </button>
              </span>
              <span>Drag to move · corner to resize · Delete to remove</span>
            </div>
            <PdfViewer
              src={`/api/envelopes/${id}/original?v=${docVersion}`}
              fields={shownFields}
              activeId={activeId}
              interactive
              pageTools={(page) => (
                <>
                  <span>Page {page}</span>
                  <span className="pdf-page-tools-buttons">
                    <button type="button" className="btn btn-ghost btn-sm" disabled={turning} onClick={() => turnPages(page, -90)} title="Turn this page anticlockwise" aria-label={`Rotate page ${page} anticlockwise`}>⟲</button>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={turning} onClick={() => turnPages(page, 90)} title="Turn this page clockwise" aria-label={`Rotate page ${page} clockwise`}>⟳ Rotate</button>
                  </span>
                </>
              )}
              placing={!!placing}
              onSelect={(f) => setActiveId(f.repeatOf || f.id)}
              onMove={(fid, patch) => updateField(sourceId(fid), patch)}
              onResize={(fid, patch) => updateField(sourceId(fid), patch)}
              onPlace={({ page, x, y }) => placing && placeField({ ...placing, page, x, y })}
              onDropField={({ type, page, x, y }) => placeField({ type, signerId: currentSigner?.id, page, x, y })}
              onDelete={(fid) => removeField(sourceId(fid))}
              colorFor={(f) => colorOf(f.signerId)}
              renderValue={(f) => `${fieldLabel(f.type)} · ${firstName(signers.find((s) => s.id === f.signerId))}`}
            />
          </main>
        </div>
      )}

      {step === 3 && (
        <div className="prep-form">
          {problems.length > 0 ? (
            <section className="card prep-problems" role="alert">
              <h2 className="prep-h">Fix before sending</h2>
              <ul>
                {problems.map((p) => (
                  <li key={p.text}>
                    <span>{p.text}</span>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => goToStep(p.step)}>
                      Go to {STEPS[p.step - 1].label}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <section className="card prep-ready">
              <h2 className="prep-h">Ready to send</h2>
              <p className="meta" style={{ margin: 0 }}>
                {signingOrder
                  ? `${firstName(signers[0])} gets an email first. Each next person is emailed when the one before them finishes.`
                  : "Everyone below gets an email with their own signing link now."}
              </p>
            </section>
          )}

          <section className="card">
            <div className="prep-review-head">
              <h2 className="prep-h">{title || "Untitled"}</h2>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => goToStep(1)}>Edit</button>
            </div>
            <dl className="prep-review">
              <dt>File</dt><dd>{env.fileName}</dd>
              <dt>Message</dt><dd>{message || "No message"}</dd>
              <dt>Order</dt><dd>{signingOrder ? "One after another" : "Everyone at once"}</dd>
              <dt>Expires</dt><dd>{expiresAt ? new Date(`${expiresAt}T00:00:00`).toLocaleDateString() : "Never"}</dd>
              <dt>Reminders</dt><dd>{reminderText(reminderDays)}</dd>
              {signers.some((s) => s.backup) && (
                <><dt>Backups</dt><dd>Asked after {backupAfterDays} {backupAfterDays === 1 ? "day" : "days"} without a signature</dd></>
              )}
              <dt>Copies</dt><dd>{(COPY_CHOICES.find((c) => c.id === verifyCopies) || COPY_CHOICES[1]).short}</dd>
            </dl>
          </section>

          <section className="card">
            <div className="prep-review-head">
              <h2 className="prep-h">Recipients</h2>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => goToStep(2)}>Edit fields</button>
            </div>
            <ol className="prep-review-people">
              {signers.map((s, i) => (
                <li key={s.id} style={{ "--rc": colorOf(s.id) }}>
                  <span className="prep-recipient-dot" aria-hidden="true">{i + 1}</span>
                  <span className="prep-review-person">
                    <strong>{s.name || "No name"}</strong>
                    <span className="meta">{s.email || "No email"}</span>
                    {s.backup && <span className="meta">Backup: {s.backup.name || s.backup.email}</span>}
                  </span>
                  <span className="meta">
                    {s.role === "approver" ? "Approves" : "Signs"} · {fieldCount(s.id)} {fieldCount(s.id) === 1 ? "field" : "fields"}
                  </span>
                </li>
              ))}
            </ol>
            {!!cc.length && (
              <p className="meta" style={{ marginBottom: 0 }}>
                Copy to {cc.map((c) => c.name || c.email).join(", ")}
              </p>
            )}
          </section>

          <button
            type="button"
            className="btn btn-primary prep-send"
            disabled={busy || problems.length > 0}
            onClick={send}
          >
            {busy ? "Sending…" : "Send for signature"}
          </button>
        </div>
      )}
    </div>
  );
}
