import { useEffect, useState } from "react";
import SignaturePad from "./SignaturePad.jsx";
import { typedSignature } from "../lib/signature.js";

/**
 * Draw or type a signature. `onChange` receives a PNG data URL, or "" while
 * nothing has been drawn or typed. `name` pre-fills the Type tab.
 */
export default function SignatureCapture({ onChange, name = "", startWith = "draw" }) {
  const [mode, setMode] = useState(startWith);
  const [drawn, setDrawn] = useState("");
  const [typed, setTyped] = useState(name);

  // Keep the Type tab in step with the name until the person edits it.
  const [typedEdited, setTypedEdited] = useState(false);
  useEffect(() => {
    if (!typedEdited) setTyped(name);
  }, [name, typedEdited]);

  useEffect(() => {
    onChange(mode === "draw" ? drawn : typedSignature(typed));
    // onChange is a setter from the parent; the value is what matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, drawn, typed]);

  return (
    <div>
      <div className="row" style={{ marginBottom: 8 }} role="tablist" aria-label="How to create your signature">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "draw"}
          className={`btn btn-sm ${mode === "draw" ? "btn-primary" : "btn-ghost"}`}
          onClick={() => { setMode("draw"); setDrawn(""); }}
        >
          Draw
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "type"}
          className={`btn btn-sm ${mode === "type" ? "btn-primary" : "btn-ghost"}`}
          onClick={() => setMode("type")}
        >
          Type
        </button>
      </div>
      {mode === "draw" ? (
        <SignaturePad onChange={setDrawn} />
      ) : (
        <>
          <input
            className="input"
            value={typed}
            onChange={(e) => { setTyped(e.target.value); setTypedEdited(true); }}
            placeholder="Your full name"
            aria-label="Type your signature"
          />
          {typed.trim() && (
            <img
              src={typedSignature(typed)}
              alt="Preview of your typed signature"
              style={{ display: "block", marginTop: 8, maxWidth: "100%", maxHeight: 80, background: "#fff", borderRadius: 8 }}
            />
          )}
        </>
      )}
    </div>
  );
}
