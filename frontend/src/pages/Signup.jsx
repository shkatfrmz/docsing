import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../auth.jsx";
import { api, safeNext } from "../api.js";
import SignatureCapture from "../components/SignatureCapture.jsx";

// One screen: name, email, password and a signature, then Create account.
export default function Signup() {
  const { signup } = useAuth();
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
      await signup({ name, email, password, signature });
      nav(safeNext(next), { replace: true });
    } catch (err) {
      setError(err.message);
      setCompany(/company account/i.test(err.message));
    } finally {
      setBusy(false);
    }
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
        <input id="su-pass" className="input" type="password" minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" />
        <div className="hint">At least 6 characters.</div>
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
