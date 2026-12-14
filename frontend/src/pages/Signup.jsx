import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../auth.jsx";
import { api, safeNext } from "../api.js";
import SignatureCapture from "../components/SignatureCapture.jsx";

// One screen: name, email, password and a signature, then Create account.
export default function Signup() {
  const { signup, confirmSignup } = useAuth();
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    api.authOptions().then((o) => setClosed(!o.localSignup)).catch(() => {});
  }, []);
  const nav = useNavigate();
  const [params] = useSearchParams();
  const next = params.get("next") || "/app";
  const invited = useMemo(() => ({
    name: params.get("name") || "",
    email: params.get("email") || "",
  }), [params]);
  const [name, setName] = useState(invited.name);
  const [email, setEmail] = useState(invited.email);
  const [password, setPassword] = useState("");
  const [signature, setSignature] = useState("");
  const [error, setError] = useState("");
  const [company, setCompany] = useState(false);
  const [busy, setBusy] = useState(false);
  // Set once a code has been emailed to confirm the address.
  const [pending, setPending] = useState(null);
  const [code, setCode] = useState("");

  async function submit(e) {
    e.preventDefault();
    setError("");
    setCompany(false);
    if (!signature) {
      setError("Draw or type your signature");
      return;
    }
    setBusy(true);
    try {
      const res = await signup({ name, email, password, signature });
      if (res && res.verify) {
        setPending(res);
        setCode("");
        return;
      }
      nav(safeNext(next), { replace: true });
    } catch (err) {
      setError(err.message);
      setCompany(/company account/i.test(err.message));
    } finally {
      setBusy(false);
    }
  }

  async function confirm(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await confirmSignup({ signupId: pending.signupId, code });
      nav(safeNext(next), { replace: true });
    } catch (err) {
      setError(err.message);
      // Back to the form, which has the sign-in link, when the address
      // already has an account.
      const taken = /already exists|company account/i.test(err.message);
      setCompany(/company account/i.test(err.message));
      if (taken || /start again/i.test(err.message)) setPending(null);
    } finally {
      setBusy(false);
    }
  }

  if (pending) {
    return (
      <div className="auth-page">
        <form className="auth-card" onSubmit={confirm}>
          <div className="kicker">One more step</div>
          <h1 className="serif">Check your email</h1>
          <p className="meta">
            We emailed a 6-digit code to <strong>{pending.email}</strong>. Type it here to finish creating your account. It works for 15 minutes.
          </p>
          <label className="label" htmlFor="su-code">Code</label>
          <input
            id="su-code"
            className="input verify-code-input"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            required
            autoFocus
          />
          {error && <div className="error" role="alert">{error}</div>}
          <button className="btn btn-primary" type="submit" disabled={busy || code.length !== 6} style={{ width: "100%", marginTop: 18 }}>
            {busy ? "Checking…" : "Create account"}
          </button>
          <p className="meta" style={{ marginTop: 16 }}>
            No email? Check your junk folder, or{" "}
            <button type="button" className="link-button" onClick={() => { setPending(null); setError(""); }}>go back and check the address</button>.
          </p>
        </form>
      </div>
    );
  }

  const loginLink = `/login?email=${encodeURIComponent(email)}&next=${encodeURIComponent(next)}`;

  if (closed) {
    return (
      <div className="auth-page">
        <div className="auth-card">
          <h1 className="serif">Sign-up is turned off</h1>
          <p className="meta">This DocySign uses company accounts. Sign in with yours instead.</p>
          <Link className="btn btn-primary" to="/login" style={{ marginTop: 12 }}>Go to sign in</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={submit}>
        <div className="kicker">Get started</div>
        <h1 className="serif">Create your account</h1>
        <p className="meta">
          {invited.email
            ? `You were invited as ${invited.email}.`
            : "Send documents, collect signatures and download completed PDFs."}
        </p>
        <label className="label" htmlFor="su-name">Full name</label>
        <input id="su-name" className="input" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} autoComplete="name" />
        <label className="label" htmlFor="su-email">Email</label>
        <input id="su-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required readOnly={!!invited.email} autoComplete="email" />
        <label className="label" htmlFor="su-pass">Password</label>
        <input id="su-pass" className="input" type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" />
        <div className="hint">At least 8 characters.</div>
        <div className="label" style={{ marginTop: 14 }}>Your signature</div>
        <SignatureCapture onChange={setSignature} name={name} />
        <div className="hint">Saved to your account, so signing a document takes one click.</div>
        {error && <div className="error" role="alert">{error}</div>}
        {company && (
          <Link className="btn btn-ghost" to={loginLink} style={{ width: "100%", marginTop: 10 }}>Sign in with your company account</Link>
        )}
        <button className="btn btn-primary" type="submit" disabled={busy} style={{ width: "100%", marginTop: 18 }}>
          {busy ? "Creating account…" : "Create account"}
        </button>
        <p className="meta" style={{ marginTop: 16 }}>
          Already have an account? <Link to={loginLink}>Sign in</Link>
        </p>
      </form>
    </div>
  );
}
