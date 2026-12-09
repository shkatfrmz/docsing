import { useEffect, useState } from "react";
import SignaturePad from "./SignaturePad.jsx";
import SignatureUpload from "./SignatureUpload.jsx";
import { typedSignature } from "../lib/signature.js";

const MODES = [
  ["draw", "Draw"],
  ["type", "Type"],
  ["upload", "Upload"],
];

/**
 * Draw, type or upload a signature (or initials). `onChange` receives a PNG
 * data URL, or "" while there is nothing yet. `name` pre-fills the Type tab.
 */
export default function SignatureCapture({ onChange, name = "", kind = "signature", startWith = "draw" }) {
  const [mode, setMode] = useState(startWith);
  const [drawn, setDrawn] = useState("");
  const [uploaded, setUploaded] = useState("");
  const [typed, setTyped] = useState(name);

  // Keep the Type tab in step with the name until the person edits it.
  const [typedEdited, setTypedEdited] = useState(false);
  useEffect(() => {
    if (!typedEdited) setTyped(name);
  }, [name, typedEdited]);

  useEffect(() => {
    onChange(mode === "draw" ? drawn : mode === "upload" ? uploaded : typedSignature(typed));
    // onChange is a setter from the parent; the value is what matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, drawn, uploaded, typed]);

  function pick(next) {
    // Each tab starts empty, so what is shown is what gets saved.
    if (next === "draw") setDrawn("");
    if (next === "upload") setUploaded("");
    setMode(next);
  }

  const word = kind === "initials" ? "initials" : "signature";
  return (
    <div>
      <div className="row" style={{ marginBottom: 8 }} role="tablist" aria-label={`How to create your ${word}`}>
        {MODES.map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={mode === value}
            className={`btn btn-sm ${mode === value ? "btn-primary" : "btn-ghost"}`}
            onClick={() => pick(value)}
          >
            {label}
          </button>
        ))}
      </div>
      {mode === "draw" && (
        <SignaturePad onChange={setDrawn} hint={`Draw your ${word} above`} />
      )}
      {mode === "upload" && <SignatureUpload onChange={setUploaded} kind={kind} />}
      {mode === "type" && (
        <>
          <input
            className="input"
            value={typed}
            onChange={(e) => { setTyped(e.target.value); setTypedEdited(true); }}
            placeholder={kind === "initials" ? "Your initials" : "Your full name"}
            aria-label={`Type your ${word}`}
          />
          {typed.trim() && (
            <img
              src={typedSignature(typed)}
              alt={`Preview of your typed ${word}`}
              style={{ display: "block", marginTop: 8, maxWidth: "100%", maxHeight: 80, background: "#fff", borderRadius: 8 }}
            />
          )}
        </>
      )}
    </div>
  );
}
