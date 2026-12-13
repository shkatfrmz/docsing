import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

// Public page, reached from the QR code on a signed PDF or by typing the code.
// No sign-in: it shows only what proves the document is genuine.

async function call(url, options) {
  let res;
  try {
    res = await fetch(url, options);
  } catch {
    throw new Error("Could not reach DocySign. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

function postJson(url, body) {
  return call(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

const VIA = {
  ldap: "Company account",
  entra: "Microsoft account",
  local: "DocySign account",
  link: "Emailed signing link",
};

function when(iso) {
  return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
}

async function fingerprintOf(file) {
  if (!window.crypto || !window.crypto.subtle) return null; // plain http: let the server work it out
  const digest = await window.crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function CodeEntry({ initial, error }) {
  const nav = useNavigate();
  const [code, setCode] = useState(initial || "");
  return (
    <form
      className="auth-card verify-card"
      onSubmit={(e) => {
        e.preventDefault();
        if (code.trim()) nav(`/verify/${encodeURIComponent(code.trim().toUpperCase())}`);
      }}
    >
      <h1 className="serif">Verify a document</h1>
      <p className="meta">
        Scan the QR code on a DocySign document, or type the code printed next to it, to see who signed it and
        check that your copy hasn't been changed.
      </p>
      <label className="label" htmlFor="verify-code">Verification code</label>
      <input
        id="verify-code"
        className="input verify-code-input"
        placeholder="DS-XXXX-XXXX-XXXX"
        value={code}
        onChange={(e) => setCode(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        required
      />
      {error && <div className="error" role="alert">{error}</div>}
      <button className="btn btn-primary" style={{ width: "100%", marginTop: 16 }}>Verify</button>
    </form>
  );
}

function CheckCopy({ code, fingerprint }) {
  const [state, setState] = useState(null); // null | "busy" | {match, name} | {error}

  async function check(file) {
    if (!file) return;
    setState("busy");
    try {
      const hash = await fingerprintOf(file);
      let result;
      if (hash) result = await postJson(`/api/verify/${code}/check`, { sha256: hash });
      else {
        const form = new FormData();
        form.append("file", file);
        result = await call(`/api/verify/${code}/check`, { method: "POST", body: form });
      }
      setState({ ...result, name: file.name });
    } catch (err) {
      setState({ error: err.message });
    }
  }

  return (
    <section className="verify-section">
      <h2>Check your copy</h2>
      <p className="meta">
        Choose the PDF you were given. DocySign compares its fingerprint with the signed original and the verified copies
        it has issued. Even a one-character change gives a different fingerprint. The file isn't stored.
      </p>
      <label className="btn btn-ghost">
        Choose PDF…
        <input type="file" accept="application/pdf,.pdf" className="sr-only" onChange={(e) => check(e.target.files[0])} />
      </label>
      {state === "busy" && <p className="meta">Checking…</p>}
      {state && state.error && <div className="error" role="alert">{state.error}</div>}
      {state && typeof state.match === "boolean" && (
        <div className={`verify-match ${state.match ? "is-ok" : "is-bad"}`} role="status">
          <strong>
            {!state.match ? "This copy is different" : state.kind === "copy" ? "Genuine verified copy" : "Identical to the signed document"}
          </strong>
          <div>
            {!state.match
              ? `${state.name} doesn't match the signed document. It may have been edited, re-saved or printed to PDF. Ask for a verified copy below.`
              : state.kind === "copy"
                ? `${state.name} is the verified copy DocySign issued to ${state.issuedTo} on ${when(state.issuedAt)} (ref ${state.ref}). It hasn't been changed since.`
                : `${state.name} is exactly the file DocySign produced when everyone signed.`}
          </div>
        </div>
      )}
      <details className="verify-fingerprint">
        <summary>Fingerprint of the signed document (SHA-256)</summary>
        <code>{fingerprint}</code>
      </details>
    </section>
  );
}

function SendAgain({ code }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await postJson(`/api/verify/${code}/resend`, { email });
      setDone(res.message);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <p className="meta" style={{ marginTop: 14 }}>
        Already got a copy but lost the email?{" "}
        <button type="button" className="link-button" onClick={() => setOpen(true)}>Send my copy again</button>
      </p>
    );
  }
  return (
    <form onSubmit={submit} className="verify-again">
      <strong>Send my copy again</strong>
      <p className="meta" style={{ margin: "4px 0 8px" }}>
        Enter the email your verified copy was sent to. A new download link goes to that address. Works for 90 days after
        your copy was approved.
      </p>
      {done ? (
        <div className="verify-match is-ok" role="status">{done}</div>
      ) : (
        <>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              className="input"
              type="email"
              aria-label="Email your copy was sent to"
              placeholder="you@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoComplete="email"
              style={{ flex: "1 1 220px" }}
            />
            <button className="btn btn-primary" disabled={busy}>{busy ? "Sending…" : "Send link"}</button>
          </div>
          {error && <div className="error" role="alert">{error}</div>}
        </>
      )}
    </form>
  );
}

function RequestCopy({ code, copies }) {
  const [form, setForm] = useState({ name: "", email: "", company: "", reason: "" });
  const [step, setStep] = useState("form"); // form | code | pending | approved
  const [requestId, setRequestId] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (copies === "none") {
    return (
      <section className="verify-section">
        <h2>Get a verified copy</h2>
        <p className="meta">The sender doesn't share copies of this document. You can still check a copy you already have, above.</p>
      </section>
    );
  }

  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  async function ask(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await postJson(`/api/verify/${code}/requests`, form);
      setRequestId(res.requestId);
      setStep("code");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function confirm(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await postJson(`/api/verify/${code}/requests/${requestId}/confirm`, { code: emailCode });
      setResult(res);
      setStep(res.status);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="verify-section">
      <h2>Get a verified copy</h2>
      {step === "form" && (
        <form onSubmit={ask}>
          <p className="meta">
            {copies === "auto"
              ? "Confirm your email and the signed document is sent to you straight away."
              : "Confirm your email and the sender is asked to approve. You'll get the signed document by email once they do."}
          </p>
          <div className="verify-grid">
            <div>
              <label className="label" htmlFor="vr-name">Full name</label>
              <input id="vr-name" className="input" value={form.name} onChange={set("name")} required minLength={2} autoComplete="name" />
            </div>
            <div>
              <label className="label" htmlFor="vr-email">Email</label>
              <input id="vr-email" className="input" type="email" value={form.email} onChange={set("email")} required autoComplete="email" />
            </div>
            <div>
              <label className="label" htmlFor="vr-company">Company <span className="meta">(optional)</span></label>
              <input id="vr-company" className="input" value={form.company} onChange={set("company")} autoComplete="organization" />
            </div>
            <div>
              <label className="label" htmlFor="vr-reason">Reason <span className="meta">(optional)</span></label>
              <input id="vr-reason" className="input" value={form.reason} onChange={set("reason")} maxLength={500} placeholder="e.g. Bank due diligence" />
            </div>
          </div>
          {error && <div className="error" role="alert">{error}</div>}
          <button className="btn btn-primary" disabled={busy} style={{ marginTop: 14 }}>
            {busy ? "Sending code…" : "Email me a code"}
          </button>
          <p className="hint">Your details are recorded in the document's audit trail and shown to the sender.</p>
        </form>
      )}
      {step === "form" && <SendAgain code={code} />}
      {step === "code" && (
        <form onSubmit={confirm}>
          <p className="meta">We emailed a 6-digit code to <strong>{form.email}</strong>. It works for 15 minutes.</p>
          <label className="label" htmlFor="vr-code">Code</label>
          <input
            id="vr-code"
            className="input verify-code-input"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={emailCode}
            onChange={(e) => setEmailCode(e.target.value.replace(/\D/g, ""))}
            required
            style={{ maxWidth: 180 }}
          />
          {error && <div className="error" role="alert">{error}</div>}
          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            <button className="btn btn-primary" disabled={busy || emailCode.length !== 6}>{busy ? "Checking…" : "Confirm"}</button>
            <button type="button" className="btn btn-ghost" onClick={() => { setStep("form"); setError(""); setEmailCode(""); }}>
              Start again
            </button>
          </div>
        </form>
      )}
      {step === "approved" && (
        <div className="verify-match is-ok" role="status">
          <strong>Your verified copy is ready</strong>
          <div>
            {result.emailed ? `We also emailed it to ${form.email}. ` : ""}The download link works for 7 days.
          </div>
          <a className="btn btn-primary" href={result.download} style={{ marginTop: 10 }}>Download verified document</a>
        </div>
      )}
      {step === "pending" && (
        <div className="verify-match is-wait" role="status">
          <strong>Request sent to the sender</strong>
          <div>Your email is confirmed. When the sender approves, the signed document is emailed to {form.email}.</div>
        </div>
      )}
    </section>
  );
}

export default function Verify() {
  const { code } = useParams();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setInfo(null);
    setError("");
    if (!code) return;
    call(`/api/verify/${encodeURIComponent(code)}`).then(setInfo, (err) => setError(err.message));
  }, [code]);

  useEffect(() => {
    document.title = info ? `Verified: ${info.title} · DocySign` : "Verify a document · DocySign";
  }, [info]);

  if (!code || error) {
    return (
      <div className="auth-page">
        <CodeEntry initial={code} error={error} />
      </div>
    );
  }
  if (!info) return <div className="page">Checking…</div>;

  const voided = info.status !== "completed";
  return (
    <div className="verify-page">
      <div className={`verify-banner ${voided ? "is-bad" : "is-ok"}`}>
        <div className="verify-seal" aria-hidden="true">{voided ? "!" : "✓"}</div>
        <div>
          <div className="verify-kicker">{voided ? "Not valid" : "Verified by DocySign"}</div>
          <h1>{info.title}</h1>
          <div>
            {voided
              ? "This document is no longer valid in DocySign."
              : `Signed electronically by everyone named below and completed ${when(info.completedAt)}.`}
          </div>
        </div>
      </div>

      <div className="verify-body">
        <section className="verify-section">
          <h2>Signed by</h2>
          <ul className="verify-signers">
            {info.signers.map((s, i) => (
              <li key={i}>
                <div>
                  <strong>{s.name}</strong> <span className="meta">{s.email}</span>
                </div>
                <div className="meta">
                  {s.role === "approver" ? "Approved" : "Signed"} {when(s.signedAt)} · {VIA[s.via] || VIA.link}
                </div>
              </li>
            ))}
          </ul>
          {info.sender && <p className="meta">Sent by {info.sender.name} ({info.sender.email}) · Code {info.code}</p>}
        </section>

        <CheckCopy code={info.code} fingerprint={info.fingerprint} />
        {!voided && <RequestCopy code={info.code} copies={info.copies} />}
      </div>
    </div>
  );
}
