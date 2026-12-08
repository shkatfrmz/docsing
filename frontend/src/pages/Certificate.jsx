import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";

const when = (iso) => (iso ? new Date(iso).toLocaleString() : "");
const day = (iso) => (iso ? new Date(iso).toLocaleDateString() : "");

function daysLeft(iso) {
  return Math.floor((new Date(iso).getTime() - Date.now()) / 86400000);
}

// Whether a certificate name such as *.corp.example.com covers this host.
function covers(names, host) {
  const h = String(host || "").toLowerCase();
  return (names || []).some((n) => {
    const name = String(n).toLowerCase();
    if (name.startsWith("*.")) return h.endsWith(name.slice(1)) && h.split(".").length === name.split(".").length;
    return name === h;
  });
}

/** Admin settings for serving DocySign over HTTPS with an uploaded certificate. */
export default function Certificate() {
  const [status, setStatus] = useState(null);
  const [kind, setKind] = useState("pfx");
  const [files, setFiles] = useState({});
  const [passphrase, setPassphrase] = useState("");
  const [port, setPort] = useState(443);
  const [redirectHttp, setRedirectHttp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const formRef = useRef(null);

  function load(data) {
    setStatus(data);
    setPort(data.port || 443);
    setRedirectHttp(!!data.redirectHttp);
  }

  useEffect(() => {
    api.certificate().then(load).catch((e) => setError(e.message));
  }, []);

  const pick = (name) => (e) => setFiles((f) => ({ ...f, [name]: e.target.files[0] || null }));
  const hasFiles = kind === "pfx" ? !!files.pfx : !!(files.cert && files.key);

  async function run(task, message) {
    setBusy(true);
    setError("");
    setOk("");
    try {
      load(await task());
      setOk(message);
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function upload(e) {
    e.preventDefault();
    const done = await run(
      () => api.applyCertificate({ kind, passphrase, port, redirectHttp }, files),
      "Certificate applied. DocySign is now serving HTTPS."
    );
    if (done) {
      setFiles({});
      setPassphrase("");
      if (formRef.current) formRef.current.reset();
    }
  }

  function saveOptions() {
    run(() => api.applyCertificate({ port, redirectHttp }), "HTTPS options saved.");
  }

  function remove() {
    if (!window.confirm("Stop HTTPS and delete the certificate from DocySign? The site stays available over plain HTTP.")) return;
    run(() => api.removeCertificate(), "Certificate removed. HTTPS is off.");
  }

  const info = status && status.info;
  const host = window.location.hostname;
  const httpsUrl = status && `https://${host}${status.port === 443 ? "" : `:${status.port}`}`;
  const left = info ? daysLeft(info.validTo) : null;

  return (
    <>
      <p className="meta" style={{ marginBottom: 16 }}>
        Serve DocySign over HTTPS so sign-ins and documents are encrypted on the network. Upload the certificate for
        the address people use, for example one issued by your company's certificate authority. The plain HTTP address
        keeps working unless you send it to HTTPS.
      </p>

      <div className="card settings-card">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <h3 className="serif" style={{ margin: 0 }}>Current certificate</h3>
          {status && (
            <span className={`badge ${status.running ? "badge-completed" : status.configured ? "badge-declined" : "badge-draft"}`}>
              {status.running ? "HTTPS on" : status.configured ? "Not running" : "Off"}
            </span>
          )}
        </div>
        {!status && <p className="meta">Loading…</p>}
        {status && !info && <p className="meta" style={{ marginBottom: 0 }}>No certificate yet. DocySign is only available over HTTP.</p>}
        {info && (
          <table className="admin-table" style={{ marginTop: 12 }}>
            <tbody>
              <tr><th style={{ width: 160 }}>Issued to</th><td>{info.subject}</td></tr>
              <tr><th>Names</th><td>{info.names.join(", ") || "—"}</td></tr>
              <tr><th>Issued by</th><td>{info.selfSigned ? `${info.issuer} (self-signed)` : info.issuer}</td></tr>
              <tr>
                <th>Valid</th>
                <td>
                  {day(info.validFrom)} to {day(info.validTo)}
                  {left !== null && left < 30 && (
                    <span className="badge badge-declined" style={{ marginLeft: 8 }}>
                      {left < 0 ? "expired" : `expires in ${left} day${left === 1 ? "" : "s"}`}
                    </span>
                  )}
                </td>
              </tr>
              <tr><th>HTTPS address</th><td>{status.running ? <a href={httpsUrl}>{httpsUrl}</a> : `port ${status.port}`}</td></tr>
              <tr><th>Applied</th><td>{when(status.appliedAt)}</td></tr>
              <tr><th>SHA-256</th><td style={{ wordBreak: "break-all", fontSize: 12 }}>{info.fingerprint}</td></tr>
            </tbody>
          </table>
        )}
        {info && !covers(info.names, host) && (
          <p className="hint" style={{ marginTop: 10 }}>
            This certificate is not for <b>{host}</b>, the address you are using now. Browsers will warn people who
            open DocySign at an address the certificate does not name.
          </p>
        )}
        {status && status.error && <div className="error" role="alert">HTTPS problem: {status.error}</div>}
      </div>

      <form ref={formRef} onSubmit={upload} className="card settings-card" style={{ marginTop: 16 }}>
        <h3 className="serif" style={{ marginTop: 0 }}>{info ? "Replace the certificate" : "Upload a certificate"}</h3>

        <label className="label" htmlFor="cert-kind">Format</label>
        <select id="cert-kind" className="input" value={kind} onChange={(e) => { setKind(e.target.value); setFiles({}); }}>
          <option value="pfx">PFX / PKCS#12 (.pfx or .p12, certificate and key in one file)</option>
          <option value="pem">PEM (.crt/.cer/.pem certificate and a .key file)</option>
        </select>

        {kind === "pfx" ? (
          <>
            <label className="label" htmlFor="cert-pfx" style={{ marginTop: 12 }}>Certificate file</label>
            <input id="cert-pfx" className="input" type="file" accept=".pfx,.p12" onChange={pick("pfx")} />
            <p className="hint" style={{ marginTop: 6 }}>
              From Windows: in the Certificates console, export the certificate with its private key as a .pfx file.
            </p>
          </>
        ) : (
          <>
            <label className="label" htmlFor="cert-cert" style={{ marginTop: 12 }}>Certificate</label>
            <input id="cert-cert" className="input" type="file" accept=".crt,.cer,.pem" onChange={pick("cert")} />
            <label className="label" htmlFor="cert-key" style={{ marginTop: 12 }}>Private key</label>
            <input id="cert-key" className="input" type="file" accept=".key,.pem" onChange={pick("key")} />
            <label className="label" htmlFor="cert-chain" style={{ marginTop: 12 }}>Intermediate certificates (optional)</label>
            <input id="cert-chain" className="input" type="file" accept=".crt,.cer,.pem" onChange={pick("chain")} />
          </>
        )}

        <label className="label" htmlFor="cert-pass" style={{ marginTop: 12 }}>
          {kind === "pfx" ? "Password of the .pfx file" : "Password of the private key (if it has one)"}
        </label>
        <input
          id="cert-pass"
          className="input"
          type="password"
          autoComplete="new-password"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
        />

        <label className="label" htmlFor="cert-port" style={{ marginTop: 12 }}>HTTPS port</label>
        <input
          id="cert-port"
          className="input"
          type="number"
          min={1}
          max={65535}
          value={port}
          onChange={(e) => setPort(e.target.value)}
          style={{ maxWidth: 160 }}
        />
        <p className="hint" style={{ marginTop: 6 }}>
          443 is the standard HTTPS port, so the address needs no port number. Other computers can only reach it if
          the server's firewall allows the port.
        </p>

        <label className="check-label" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={redirectHttp} onChange={(e) => setRedirectHttp(e.target.checked)} />
          Send people who open the plain HTTP address to HTTPS
        </label>

        {error && <div className="error" role="alert">{error}</div>}
        {ok && <div className="ok" role="status">{ok}</div>}

        <div className="row" style={{ gap: 10, marginTop: 18, flexWrap: "wrap" }}>
          <button className="btn btn-primary" type="submit" disabled={busy || !hasFiles}>
            {busy ? "Applying…" : "Upload and apply"}
          </button>
          {status && status.configured && (
            <>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={saveOptions}>
                Save port and redirect only
              </button>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={remove}>
                Remove certificate
              </button>
            </>
          )}
        </div>
        <p className="hint" style={{ marginTop: 10 }}>
          DocySign checks the certificate, its password and private key, and that HTTPS answers before switching over.
          If anything is wrong, the current setup stays as it is.
        </p>
      </form>
    </>
  );
}
