import { useEffect, useId, useRef, useState } from "react";
import { ACCEPT, readSignatureFile, signatureFromPixels } from "../lib/signatureUpload.js";

/**
 * Upload a photo or PDF of a signature signed on paper. The paper is removed
 * and the ink cropped; `onChange` receives the clean PNG data URL, or "".
 */
export default function SignatureUpload({ onChange, kind = "signature" }) {
  const inputId = useId();
  const inputRef = useRef(null);
  const [pixels, setPixels] = useState(null);
  const [fileName, setFileName] = useState("");
  const [sensitivity, setSensitivity] = useState(0.5);
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const what = kind === "initials" ? "initials" : "signature";

  // Rebuild the image when a file is read or the slider moves.
  useEffect(() => {
    if (!pixels) return undefined;
    const timer = setTimeout(() => {
      try {
        const url = signatureFromPixels(pixels, sensitivity);
        setResult(url);
        setError("");
        onChange(url);
      } catch (err) {
        setResult("");
        setError(err.userMessage ? err.message : "That file could not be read.");
        onChange("");
      }
    }, 120);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pixels, sensitivity]);

  async function choose(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setError("");
    setResult("");
    onChange("");
    try {
      setFileName(file.name);
      setSensitivity(0.5);
      setPixels(await readSignatureFile(file));
    } catch (err) {
      setPixels(null);
      setError(err.userMessage ? err.message : "That file could not be read.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sig-upload">
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={ACCEPT}
        onChange={choose}
        className="sr-only"
      />
      {result ? (
        <div className="sig-upload-preview">
          <img src={result} alt={`Your uploaded ${what}, cleaned up`} />
        </div>
      ) : (
        <button type="button" className="sig-upload-drop" onClick={() => inputRef.current?.click()} disabled={busy}>
          <strong>{busy ? "Reading…" : `Upload a photo or PDF of your ${what}`}</strong>
          <span>Sign in dark ink on plain white paper, then take a close photo or scan it.</span>
        </button>
      )}
      {result && (
        <>
          <label className="label" htmlFor={`${inputId}-ink`} style={{ marginTop: 10 }}>Ink</label>
          <div className="row" style={{ gap: 10 }}>
            <span className="hint">Lighter</span>
            <input
              id={`${inputId}-ink`}
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={sensitivity}
              onChange={(e) => setSensitivity(Number(e.target.value))}
              style={{ flex: 1 }}
              aria-label="Ink: move right to pick up fainter strokes"
            />
            <span className="hint">Darker</span>
          </div>
          <div className="row" style={{ marginTop: 6 }}>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => inputRef.current?.click()} disabled={busy}>
              Choose another file
            </button>
            <span className="hint" title={fileName}>Gaps in the strokes? Move toward Darker. Smudges? Toward Lighter.</span>
          </div>
        </>
      )}
      {error && <div className="error" role="alert">{error}</div>}
    </div>
  );
}
