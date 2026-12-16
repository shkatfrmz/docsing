import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api.js";
import { useAuth } from "../auth.jsx";
import Logo from "../components/Logo.jsx";
import PdfViewer from "../components/PdfViewer.jsx";
import SignaturePad from "../components/SignaturePad.jsx";
import SignatureCapture from "../components/SignatureCapture.jsx";
import SignatureUpload from "../components/SignatureUpload.jsx";
import { FIELD_ACTIONS, byPosition, fieldLabel } from "../lib/fields.js";
import { initialsOf, typedSignature } from "../lib/signature.js";

/**
 * After signing without an account: create one in a single step. Name and
 * email come from the invitation and the signature from the document, so
 * usually only a password is needed.
 */
function QuickAccount({ token, invitedEmail, invitedName, signature }) {
  const { signup } = useAuth();
  const [name, setName] = useState(invitedName || "");
  const [password, setPassword] = useState("");
  const [keepSignature, setKeepSignature] = useState(true);
  const [fresh, setFresh] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [company, setCompany] = useState(false);
  const loginLink = `/login?email=${encodeURIComponent(invitedEmail)}&next=${encodeURIComponent(`/sign/${token}`)}`;

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const mark = signature ? (keepSignature ? signature : "") : fresh;
      // The signing link proves this email is theirs, so no code is needed.
      await signup({ name, email: invitedEmail, password, signature: mark || undefined, signToken: token });
    } catch (err) {
      setError(err.message);
      setCompany(/company account/i.test(err.message));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="quick-account" style={{ marginTop: 14 }}>
      <h4 style={{ margin: "0 0 4px" }}>Create your DocySign account</h4>
      <p className="meta" style={{ marginTop: 0 }}>
        Optional. Keep this document in your own workspace and sign the next one in a click.
      </p>
      <label className="label" htmlFor="qa-name">Name</label>
      <input id="qa-name" className="input" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} autoComplete="name" />
      <label className="label" htmlFor="qa-email" style={{ marginTop: 10 }}>Email</label>
      <input id="qa-email" className="input" value={invitedEmail} readOnly aria-readonly="true" />
      <label className="label" htmlFor="qa-pass" style={{ marginTop: 10 }}>Choose a password</label>
      <input
        id="qa-pass"
        className="input"
        type="password"
        minLength={8}
        required
        autoComplete="new-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <div className="hint">At least 8 characters.</div>
      <div className="label" style={{ marginTop: 10 }}>Signature</div>
      {signature ? (
        <>
          <img
            src={signature}
            alt="The signature you used on this document"
            style={{ display: "block", maxWidth: "100%", maxHeight: 80, background: "#fff", borderRadius: 8 }}
          />
          <label className="check-label" style={{ marginTop: 6 }}>
            <input type="checkbox" checked={keepSignature} onChange={(e) => setKeepSignature(e.target.checked)} />
            Save this signature to my account
          </label>
        </>
      ) : (
        <SignatureCapture onChange={setFresh} name={name} />
      )}
      {error && <div className="error" role="alert">{error}</div>}
      <div className="row" style={{ marginTop: 14, flexWrap: "wrap" }}>
        <button className="btn btn-gold" type="submit" disabled={busy}>
          {busy ? "Creating account…" : "Create account"}
        </button>
        <Link className="btn btn-ghost" to={loginLink}>{company ? "Sign in with your company account" : "I already have an account"}</Link>
      </div>
    </form>
  );
}

export default function Sign() {
  const { token } = useParams();
  const { user, setUser } = useAuth();
  const [info, setInfo] = useState(null);
  const [values, setValues] = useState({});
  const [active, setActive] = useState(null);
  const [draw, setDraw] = useState("");
  const [typed, setTyped] = useState("");
  const [mode, setMode] = useState("draw");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showDecline, setShowDecline] = useState(false);
  const [showHandBack, setShowHandBack] = useState(false);
  const [reason, setReason] = useState("");
  const [savedSig, setSavedSig] = useState({ signature: "", initials: "" });
  // "Save as my signature for next time", for people signed in as the signer.
  const [remember, setRemember] = useState(true);
  // The last signature drawn or typed here, offered when creating an account.
  const [usedSignature, setUsedSignature] = useState("");
  const [signupOpen, setSignupOpen] = useState(false);

  useEffect(() => {
    api.authOptions().then((o) => setSignupOpen(!!o.localSignup)).catch(() => {});
  }, []);

  useEffect(() => {
    api.signInfo(token)
      .then((data) => {
        setInfo(data);
        setTyped(data.signer.name || "");
        if (data.signer.status === "signed") {
          setDone(true);
          setCompleted(data.status === "completed");
        }
        if (data.signer.status === "declined" || data.status === "declined") {
          setDeclined(true);
        }
      })
      .catch((e) => setError(e.message));
    if (user) api.signature().then(setSavedSig).catch(() => {});
  }, [token, user]);

  const fields = useMemo(() => {
    if (!info) return [];
    return info.fields.map((f) => ({ ...f, value: values[f.id] || "" })).sort(byPosition);
  }, [info, values]);

  // A backup who handed the document back can no longer sign it.
  const handedBack = !!(info && info.signer.status === "returned");
  const closed = done || declined || handedBack || !info || info.waitingOnPrior || info.status !== "sent";

  function applyValue(val) {
    if (!active) return;
    // "Sign on every page": one signature fills the box and all its copies.
    const group = active.repeatOf || active.id;
    const isMark = active.type === "signature" || active.type === "initials";
    const same = isMark ? (info.fields || []).filter((f) => (f.repeatOf || f.id) === group) : [active];
    setValues((prev) => {
      const next = { ...prev };
      for (const f of same) next[f.id] = val;
      return next;
    });
  }

  function toggleCheckbox(f) {
    setValues((prev) => ({ ...prev, [f.id]: prev[f.id] === "Yes" ? "" : "Yes" }));
  }

  // Opens the right editor for a field, from the list or from the document.
  function openField(f) {
    if (closed) return;
    setError("");
    if (f.type === "checkbox") {
      toggleCheckbox(f);
      return;
    }
    const current = values[f.id] || "";
    const isMark = f.type === "signature" || f.type === "initials";
    if (isMark) {
      const saved = f.type === "initials" ? savedSig.initials : savedSig.signature;
      setMode(saved ? "saved" : "draw");
      setDraw("");
      setTyped(f.type === "initials" ? initialsOf(info.signer.name) : info.signer.name || "");
    } else if (f.type === "date") {
      setTyped(current || new Date().toLocaleDateString());
    } else if (f.type === "name") {
      setTyped(current || info.signer.name || "");
    } else {
      setTyped(current);
    }
    setActive(f);
  }

  // Signed in as the person this link is for, so their account can keep the signature.
  const signerIsMe = !!(user && info && user.email === info.signer.email);

  function saveField() {
    if (!active) return;
    const text = typed.trim();
    if (active.type === "signature" || active.type === "initials") {
      const saved = active.type === "initials" ? savedSig.initials : savedSig.signature;
      let img = "";
      if (mode === "saved" && saved) img = saved;
      else if (mode === "type") img = text ? typedSignature(text) : "";
      else img = draw;
      if (!img) {
        setError(mode === "type" ? "Type your name first" : mode === "upload" ? "Upload a photo or PDF of your signature first" : "Draw your signature first, or switch to Type or Upload");
        return;
      }
      applyValue(img);
      if (mode !== "saved") {
        if (active.type === "signature") setUsedSignature(img);
        if (signerIsMe && remember) {
          const kind = active.type;
          api.updateProfile({ [kind]: img })
            .then((next) => {
              setUser(next);
              setSavedSig((prev) => ({ ...prev, [kind]: img }));
            })
            .catch(() => {});
        }
      }
    } else {
      if (!text && active.required !== false) {
        setError("Enter a value");
        return;
      }
      applyValue(text);
    }
    setActive(null);
    setError("");
  }

  async function finish() {
    setBusy(true);
    setError("");
    try {
      const missing = fields.filter((f) => f.required !== false && !values[f.id]);
      if (missing.length) {
        throw new Error(
          missing.length === 1
            ? `One required field is still empty (${missing[0].type})`
            : `${missing.length} required fields are still empty`
        );
      }
      const res = await api.sign(token, values);
      setDone(true);
      setCompleted(res.completed);
      // Refresh so the list of parties shows the new status.
      const fresh = await api.signInfo(token).catch(() => null);
      if (fresh) setInfo(fresh);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function handBack() {
    setBusy(true);
    setError("");
    try {
      await api.handBack(token);
      setShowHandBack(false);
      setInfo((prev) => prev ? { ...prev, signer: { ...prev.signer, status: "returned" } } : prev);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function declineDoc() {
    setBusy(true);
    setError("");
    try {
      await api.decline(token, reason);
      setDeclined(true);
      setShowDecline(false);
      setInfo((prev) => prev ? {
        ...prev,
        status: "declined",
        declineReason: reason,
        signer: { ...prev.signer, status: "declined" },
      } : prev);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  if (error && !info) {
    return (
      <div className="page">
        <h1 className="serif">Unable to open document</h1>
        <p className="error">{error}</p>
        <p className="meta">You can still sign from this email link without an account. If the link expired, ask the sender to resend.</p>
        <div className="row" style={{ marginTop: 16 }}>
          <Link className="btn btn-primary" to="/signup">Create a free account</Link>
          <Link className="btn btn-ghost" to="/login">Log in</Link>
        </div>
      </div>
    );
  }
  if (!info) return <div className="page">Loading signing session…</div>;

  const invitedEmail = info.signer.email;
  const sameAccount = !!(user && user.email === invitedEmail);

  const canAct = !closed;
  // Every-page copies count as one with the box they repeat.
  const listed = fields.filter((f) => !f.repeatOf);
  const filledCount = listed.filter((f) => values[f.id]).length;
  // The next required field still empty, in reading order.
  const nextField = fields.find((f) => f.required !== false && !values[f.id]) || null;
  const progress = listed.length ? Math.round((filledCount / listed.length) * 100) : 100;
  const isApprover = info.signer.role === "approver";
  const finishLabel = isApprover && !fields.length ? "Approve" : "Finish signing";
  // This link is a backup's: they sign in place of someone else.
  const standIn = info.standingInFor;
  const firstName = (n) => String(n || "").split(" ")[0];
  // Signed by someone else on this person's behalf (their backup), or, for a
  // backup, signed by the person they stand in for.
  const signedByBackup = !!(info.signedBy && info.signedBy.backup);
  // Judged from what the server last said, never from this page's own signing.
  const signedByOther = done && info.signer.status === "signed" && ((standIn && !signedByBackup) || (!standIn && signedByBackup));
  const signedOn = info.signer.signedAt ? new Date(info.signer.signedAt).toLocaleDateString() : "";
  const primaryLabel = busy ? "Submitting…" : nextField ? FIELD_ACTIONS[nextField.type] || "Next field" : finishLabel;

  function goTo(f) {
    const el = document.querySelector(`[data-field-id="${f.id}"]`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    openField(f);
  }

  function primary() {
    if (nextField) goTo(nextField);
    else finish();
  }

  function partyChip(s) {
    const me = s.id === info.signer.id;
    if (s.status === "signed") return ["is-done", s.role === "approver" ? "Approved" : "Signed"];
    if (s.status === "declined") return ["is-bad", "Declined"];
    if (me && canAct) return ["is-turn", "Your turn"];
    if (info.signingOrder && info.currentSigner && info.currentSigner.id === s.id) return ["is-wait", "Signing now"];
    return ["is-wait", "Waiting"];
  }

  const progressBar = (
    <div className="sign-progress" aria-label={`${filledCount} of ${listed.length} fields filled`}>
      <div className="sign-progress-track"><div className="sign-progress-fill" style={{ width: `${progress}%` }} /></div>
      <span>{listed.length ? `${filledCount} of ${listed.length} filled` : "Nothing to fill in"}</span>
    </div>
  );

  return (
    <div className={`sign-shell ${canAct ? "has-dock" : ""}`}>
      <header className="sign-bar">
        <Link to="/" className="brand" aria-label="DocySign home">
          <Logo withWordmark={false} />
        </Link>
        <div className="sign-bar-title">
          <div className="sign-bar-name">{info.title}</div>
          <div className="sign-bar-sub">
            {info.senderName ? `From ${info.senderName} · ` : ""}
            {standIn
              ? `${isApprover ? "Approving" : "Signing"} for ${standIn.name}, as their backup`
              : `${isApprover ? "Approving" : "Signing"} as ${info.signer.name || info.signer.email}`}
          </div>
        </div>
        {canAct && <div className="sign-bar-progress">{progressBar}</div>}
        {canAct && !standIn && (
          <button type="button" className="sign-decline" disabled={busy} onClick={() => setShowDecline(true)}>
            Decline
          </button>
        )}
        {canAct && standIn && (
          <button type="button" className="sign-decline" disabled={busy} onClick={() => setShowHandBack(true)}>
            Hand back
          </button>
        )}
        {canAct && (
          <button type="button" className="btn btn-primary sign-bar-primary" disabled={busy} onClick={primary}>
            {primaryLabel}
          </button>
        )}
      </header>

      <div className="sign-notices">
        {error && !active && <div className="error" style={{ marginBottom: 12 }}>{error}</div>}
        {info.status === "expired" && (
          <div className="card" style={{ marginBottom: 16 }}>
            <h3>This envelope expired</h3>
            <p className="meta">The signing window closed. Ask the sender to send a new copy if you still need to sign.</p>
          </div>
        )}
        {info.status === "voided" && (
          <div className="card" style={{ marginBottom: 16 }}>
            <h3>This envelope was voided</h3>
            <p className="meta">
              The sender closed “{info.title}”.
              {info.voidReason ? ` Reason: ${info.voidReason}` : ""}
            </p>
          </div>
        )}
        {info.waitingOnPrior && info.status === "sent" && (
          <div className="card" style={{ marginBottom: 16 }}>
            <h3>Not your turn yet</h3>
            <p className="meta">
              This envelope is signed in order. {info.currentSigner ? `${info.currentSigner.name} signs first.` : "A prior recipient still needs to sign."}
              You will get an email when it is your turn.
            </p>
          </div>
        )}
        {canAct && standIn && (
          <div className="card sign-backup-note" style={{ marginBottom: 16 }}>
            <h3>You're {standIn.name}'s backup</h3>
            <p className="meta">
              {firstName(standIn.name)} hasn't signed this yet, so you can sign it for them. If {firstName(standIn.name)} is
              back, choose Hand back and they'll be asked again. Whoever signs first completes it.
            </p>
          </div>
        )}
        {canAct && !standIn && info.backup && info.backup.status === "active" && (
          <div className="card sign-backup-note" style={{ marginBottom: 16 }}>
            <h3>{info.backup.name} can sign this for you</h3>
            <p className="meta">
              You hadn't signed yet, so it went to {firstName(info.backup.name)}, your backup. You can still sign it yourself:
              whoever signs first completes it.
            </p>
          </div>
        )}
        {handedBack && (
          <div className="card" style={{ marginBottom: 16 }}>
            <h3>You handed this back to {standIn ? standIn.name : "them"}</h3>
            <p className="meta">They've been emailed to sign it. Nothing more is needed from you.</p>
          </div>
        )}
        {declined && (
          <div className="card" style={{ marginBottom: 16 }}>
            <h3>{info.signer.status === "declined" ? "You declined this document" : "This envelope was declined"}</h3>
            <p className="meta">
              “{info.title}” is closed. Everyone on the envelope was emailed.
              {info.declineReason || reason ? ` Reason: ${info.declineReason || reason}` : ""}
            </p>
          </div>
        )}
        {signedByOther && (
          <div className="card" style={{ marginBottom: 16 }}>
            {standIn ? (
              <>
                <h3>{standIn.name} signed it themselves</h3>
                <p className="meta">{firstName(standIn.name)} signed{signedOn ? ` on ${signedOn}` : ""}, so nothing more is needed from you.</p>
              </>
            ) : (
              <>
                <h3>Already signed for you</h3>
                <p className="meta">
                  {info.signedBy.name}, your backup, signed this for you{signedOn ? ` on ${signedOn}` : ""}. Nothing more is needed from you.
                  {completed ? "" : " You'll get an email when everyone has signed."}
                </p>
              </>
            )}
            {completed && (
              <div className="row" style={{ marginTop: 12 }}>
                <a className="btn btn-primary" href={`/api/sign/${token}/download`}>Download signed PDF</a>
              </div>
            )}
          </div>
        )}
        {done && !signedByOther && (
          <div className="card" style={{ marginBottom: 16 }}>
            <h3>Thank you, {info.signer.name}</h3>
            <p className="meta">
              {completed
                ? "All parties have signed. Everyone received an email with the final PDF attached."
                : "Your signature was captured. Other recipients still need to sign. You will get an email when the final PDF is ready."}
            </p>
            {!user && (
              <p className="meta" style={{ marginTop: 8 }}>
                You don't need a DocySign account to sign, so you're all done.
              </p>
            )}
            {user && !sameAccount && (
              <p className="meta" style={{ marginTop: 8 }}>
                You are signed in as {user.email}. This invite is for {invitedEmail}. Workspace shows {user.email}’s documents, not this invite, unless you create or log into {invitedEmail}.
              </p>
            )}
            <div className="row" style={{ marginTop: 12, flexWrap: "wrap" }}>
              {completed && (
                <a className="btn btn-primary" href={`/api/sign/${token}/download`}>Download signed PDF</a>
              )}
              {sameAccount && (
                <>
                  {completed && <Link className="btn btn-ghost" to={`/preview/${info.envelopeId}`}>Preview in workspace</Link>}
                  <Link className="btn btn-ghost" to="/app">Go to workspace</Link>
                  <Link className="btn btn-ghost" to="/mail">Open mail</Link>
                </>
              )}
              {!user && !signupOpen && (
                <Link className="btn btn-ghost" to={`/login?email=${encodeURIComponent(invitedEmail)}&next=${encodeURIComponent(`/sign/${token}`)}`}>I have an account</Link>
              )}
            </div>
            {!user && signupOpen && (
              <QuickAccount
                token={token}
                invitedEmail={invitedEmail}
                invitedName={info.signer.name}
                signature={usedSignature}
              />
            )}
          </div>
        )}
      </div>

      <div className="sign-layout">
        <aside className="sign-side">
          {!!fields.length && (
            <section>
              <h2 className="sign-side-title">Your fields</h2>
              <ol className="sign-steps">
                {/* A signature repeated on every page is listed once. */}
                {fields.filter((f) => !f.repeatOf).map((f, i) => {
                  const everyPage = fields.some((c) => c.repeatOf === f.id);
                  const filled = !!values[f.id];
                  const isNext = canAct && nextField && nextField.id === f.id;
                  return (
                    <li key={f.id}>
                      <button
                        type="button"
                        className={`sign-step ${filled ? "is-done" : ""} ${isNext ? "is-next" : ""}`}
                        onClick={() => goTo(f)}
                        disabled={!canAct}
                      >
                        <span className="sign-step-mark" aria-hidden="true">
                          {filled ? (
                            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2 6.5l2.5 2.5L10 3.5" /></svg>
                          ) : i + 1}
                        </span>
                        <span className="sign-step-text">
                          <span className="sign-step-name">{fieldLabel(f.type)}{everyPage ? " · every page" : ""}</span>
                          <span className="sign-step-state">
                            {filled ? "Done" : isNext ? "Up next · required" : f.required === false ? "Optional" : "Required"}
                          </span>
                        </span>
                        {filled && canAct && <span className="sign-step-change">Change</span>}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </section>
          )}
          {!fields.length && canAct && (
            <section>
              <h2 className="sign-side-title">{isApprover ? "Your approval" : "Your part"}</h2>
              <p className="meta">Nothing to fill in. Review the document, then choose {finishLabel}.</p>
            </section>
          )}

          <section>
            <h2 className="sign-side-title">Everyone on this document</h2>
            <ul className="sign-parties">
              {[...info.allSigners].sort((a, b) => (a.order || 0) - (b.order || 0)).map((s) => {
                const [tone, label] = partyChip(s);
                return (
                  <li key={s.id}>
                    <span>
                      {info.signingOrder ? `${s.order}. ` : ""}{s.name}
                      {s.id === info.signer.id ? (standIn ? " (you're their backup)" : " (you)") : ""}
                    </span>
                    <span className={`chip ${tone}`}>{label}</span>
                  </li>
                );
              })}
            </ul>
          </section>

          {info.message && (
            <section className="sign-message">
              <h2 className="sign-side-title">Message{info.senderName ? ` from ${info.senderName.split(" ")[0]}` : ""}</h2>
              <p>{info.message}</p>
            </section>
          )}
        </aside>

        <main className="sign-doc">
          <PdfViewer
            src={`/api/sign/${token}/file${completed ? "?final=1" : ""}`}
            fields={completed ? [] : fields}
            activeId={active?.id}
            nextId={canAct && nextField ? nextField.id : undefined}
            onSelect={openField}
            renderValue={(f) => {
              if (f.type === "checkbox") {
                return f.value === "Yes" ? "X" : "";
              }
              if (f.value && f.value.startsWith("data:image")) {
                return <img src={f.value} alt="" style={{ width: "100%", height: "100%", objectFit: "contain" }} />;
              }
              return f.value || fieldLabel(f.type);
            }}
          />
        </main>
      </div>

      {canAct && (
        <footer className="sign-dock">
          {progressBar}
          <button type="button" className="btn btn-primary" disabled={busy} onClick={primary}>
            {primaryLabel}
          </button>
        </footer>
      )}

      {active && !closed && (
        <div className="modal-back" onClick={() => setActive(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="kicker">Fill field</div>
            <h2 className="serif" style={{ margin: "6px 0 14px" }}>{fieldLabel(active.type)}</h2>
            {(active.type === "signature" || active.type === "initials") && (
              <>
                <div className="row" style={{ marginBottom: 10 }}>
                  {(active.type === "signature" ? savedSig.signature : savedSig.initials) && (
                    <button type="button" className={`btn btn-sm ${mode === "saved" ? "btn-primary" : "btn-ghost"}`} onClick={() => setMode("saved")}>Saved</button>
                  )}
                  <button type="button" className={`btn btn-sm ${mode === "draw" ? "btn-primary" : "btn-ghost"}`} onClick={() => { setDraw(""); setMode("draw"); }}>Draw</button>
                  <button type="button" className={`btn btn-sm ${mode === "type" ? "btn-primary" : "btn-ghost"}`} onClick={() => setMode("type")}>Type</button>
                  <button type="button" className={`btn btn-sm ${mode === "upload" ? "btn-primary" : "btn-ghost"}`} onClick={() => { setDraw(""); setMode("upload"); }}>Upload</button>
                </div>
                {mode === "saved" ? (
                  <img
                    src={active.type === "initials" ? savedSig.initials : savedSig.signature}
                    alt="Saved signature"
                    style={{ width: "100%", maxHeight: 120, objectFit: "contain", background: "#fff", borderRadius: 8 }}
                  />
                ) : mode === "upload" ? (
                  <SignatureUpload key={active.id} onChange={setDraw} kind={active.type} />
                ) : mode === "draw" ? (
                  <SignaturePad
                    key={active.id}
                    onChange={setDraw}
                    hint={active.type === "initials" ? "Draw your initials above" : "Draw your signature above"}
                  />
                ) : (
                  <input
                    className="input"
                    autoFocus
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    placeholder={active.type === "initials" ? "Your initials" : "Your full name"}
                  />
                )}
                {signerIsMe && mode !== "saved" && (
                  <label className="check-label" style={{ marginTop: 10 }}>
                    <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                    {active.type === "initials" ? "Save as my initials for next time" : "Save as my signature for next time"}
                  </label>
                )}
              </>
            )}
            {active.type === "name" && (
              <input className="input" autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
            )}
            {active.type === "text" && (
              <input className="input" autoFocus maxLength={500} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Enter text" />
            )}
            {active.type === "date" && (
              <input className="input" autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
            )}
            {error && <div className="error">{error}</div>}
            <div className="row" style={{ marginTop: 16, justifyContent: "flex-end" }}>
              <button type="button" className="btn btn-ghost" onClick={() => { setActive(null); setError(""); }}>Cancel</button>
              <button type="button" className="btn btn-gold" onClick={saveField}>Adopt and continue</button>
            </div>
          </div>
        </div>
      )}

      {showHandBack && standIn && (
        <div className="modal-back" onClick={() => setShowHandBack(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="kicker">Hand back</div>
            <h2 className="serif" style={{ margin: "6px 0 14px" }}>Give this back to {standIn.name}?</h2>
            <p className="meta">
              {firstName(standIn.name)} will be emailed to sign it, and this link will stop working for you. Do this if {firstName(standIn.name)} is back
              and should sign it themselves.
            </p>
            {error && <div className="error">{error}</div>}
            <div className="row" style={{ marginTop: 16, justifyContent: "flex-end" }}>
              <button type="button" className="btn btn-ghost" onClick={() => setShowHandBack(false)}>Keep it</button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={handBack}>
                {busy ? "Handing back…" : `Hand back to ${firstName(standIn.name)}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {showDecline && !declined && (
        <div className="modal-back" onClick={() => setShowDecline(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="kicker">Decline to sign</div>
            <h2 className="serif" style={{ margin: "6px 0 14px" }}>Close this envelope?</h2>
            <p className="meta">Everyone on “{info.title}” will be emailed. No further signatures will be collected.</p>
            <label className="label">Reason (optional)</label>
            <textarea
              className="input"
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="I cannot sign this document because…"
            />
            <div className="row" style={{ marginTop: 16, justifyContent: "flex-end" }}>
              <button type="button" className="btn btn-ghost" onClick={() => setShowDecline(false)}>Keep reviewing</button>
              <button type="button" className="btn btn-danger" disabled={busy} onClick={declineDoc}>
                {busy ? "Declining…" : "Decline and notify"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
