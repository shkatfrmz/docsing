import { useState } from "react";
import { useLocation } from "react-router-dom";
import { api } from "../api.js";
import { useAuth } from "../auth.jsx";
import SignatureCapture from "./SignatureCapture.jsx";

// Pages where the prompt would get in the way: signing has its own pad, and
// the Account page is where signatures are managed.
const QUIET = ["/sign/", "/verify", "/account", "/auth/", "/login", "/signup"];

/**
 * Asks once, after sign-in, for a signature to save with the account. Shown
 * until the person saves one or chooses Skip.
 */
export default function SignaturePrompt() {
  const { user, setUser } = useAuth();
  const { pathname } = useLocation();
  const [signature, setSignature] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [hidden, setHidden] = useState(false);

  if (!user || hidden || user.hasSignature || user.signaturePromptSkipped) return null;
  if (QUIET.some((p) => pathname.startsWith(p))) return null;

  async function save(patch) {
    setBusy(true);
    setError("");
    try {
      setUser(await api.updateProfile(patch));
    } catch (err) {
      setError(err.message);
      if (patch.skipSignaturePrompt) setHidden(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-back">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="sig-prompt-title">
        <div className="kicker">One-time setup</div>
        <h2 id="sig-prompt-title" className="serif" style={{ margin: "6px 0 6px" }}>Create your signature</h2>
        <p className="meta" style={{ marginTop: 0 }}>
          It's saved to your account, so signing a document takes one click. You can change it any time under Account.
        </p>
        <SignatureCapture onChange={setSignature} name={user.name} />
        {error && <div className="error" role="alert">{error}</div>}
        <div className="row" style={{ marginTop: 16, justifyContent: "flex-end" }}>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => save({ skipSignaturePrompt: true })}>
            Skip
          </button>
          <button
            type="button"
            className="btn btn-gold"
            disabled={busy || !signature}
            onClick={() => save({ signature })}
          >
            {busy ? "Saving…" : "Save signature"}
          </button>
        </div>
      </div>
    </div>
  );
}
