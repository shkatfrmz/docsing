import { useEffect, useState } from "react";
import { api } from "../api.js";

/** Admin setting for the address used in links in DocySign's emails. */
export default function SiteAddress() {
  const [site, setSite] = useState(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");

  function load(data) {
    setSite(data);
    setValue(data.appUrl || "");
  }

  useEffect(() => {
    api.site().then(load).catch((e) => setError(e.message));
  }, []);

  async function save(next, message) {
    setBusy(true);
    setError("");
    setOk("");
    try {
      load(await api.saveSite({ appUrl: next }));
      setOk(message);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function submit(e) {
    e.preventDefault();
    save(value, value.trim() ? "Site address saved. New emails use it from now on." : "Site address cleared.");
  }

  const insecure = /^http:\/\//i.test(value.trim());

  return (
    <form onSubmit={submit} className="card settings-card" style={{ marginBottom: 16 }}>
      <h3 className="serif" style={{ marginTop: 0 }}>Site address</h3>
      <p className="hint" style={{ marginTop: 0 }}>
        The address people use to open DocySign. Every link in DocySign's emails (signing requests, reminders and
        completed documents) starts with it, so it must work for everyone who receives them, including people outside
        your network if you send to them.
      </p>

      <label className="label" htmlFor="site-url">Public address</label>
      <input
        id="site-url"
        className="input"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={site && site.envAppUrl ? site.envAppUrl : "https://docysign.example.com"}
        autoComplete="off"
        spellCheck={false}
      />
      {site && (
        <p className="hint" style={{ marginTop: 6 }}>
          {site.appUrl ? (
            <>Links use <b>{site.appUrl}</b>.</>
          ) : site.envAppUrl ? (
            <>Not set here, so links use <b>{site.envAppUrl}</b> from the server's .env file. An address saved here takes its place.</>
          ) : (
            <>Not set, so links use the address the sender had open when they sent the document.</>
          )}
          {site.effective && (
            <>
              {" "}
              <a href={site.effective} target="_blank" rel="noreferrer">Open it</a> to check it works.
            </>
          )}
        </p>
      )}
      {insecure && (
        <p className="hint" style={{ marginTop: 6 }}>
          This is a plain http:// address, so signing links will not be encrypted. Use https:// once the certificate is in
          place.
        </p>
      )}

      {error && <div className="error" role="alert">{error}</div>}
      {ok && <div className="ok" role="status">{ok}</div>}

      <div className="row" style={{ gap: 10, marginTop: 14, flexWrap: "wrap" }}>
        <button className="btn btn-primary" type="submit" disabled={busy || !site || value.trim() === (site.appUrl || "")}>
          {busy ? "Saving…" : "Save address"}
        </button>
        {site && site.appUrl && (
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => save("", "Site address cleared.")}>
            Clear
          </button>
        )}
      </div>
    </form>
  );
}

/**
 * Admin setting for the address in the QR code on signed documents. People
 * outside the company scan it, so it must be reachable from the internet. It
 * can be changed at any time; documents already signed keep the address they
 * were signed with.
 */
export function VerifyAddress() {
  const [site, setSite] = useState(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");

  function load(data) {
    setSite(data);
    setValue(data.verifyUrl || "");
  }

  useEffect(() => {
    api.site().then(load).catch((e) => setError(e.message));
  }, []);

  async function save(next, message) {
    setBusy(true);
    setError("");
    setOk("");
    try {
      load(await api.saveSite({ verifyUrl: next }));
      setOk(message);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function submit(e) {
    e.preventDefault();
    save(
      value,
      value.trim()
        ? "Verification address saved. Documents signed from now on use it in their QR code."
        : "Verification address cleared."
    );
  }

  const example = site && site.verifyEffective ? `${site.verifyEffective}/verify` : "";

  return (
    <form onSubmit={submit} className="card settings-card" style={{ marginBottom: 16 }}>
      <h3 className="serif" style={{ marginTop: 0 }}>Public verification address</h3>
      <p className="hint" style={{ marginTop: 0 }}>
        The address in the QR code printed on every signed document, and in the links sent to people who ask for a
        verified copy. Use your public address (for example your Cloudflare one) so people outside your network can
        scan it. Leave it empty to use the Site address.
      </p>

      <label className="label" htmlFor="verify-url">Verification address</label>
      <input
        id="verify-url"
        className="input"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={site && site.effective ? site.effective : "https://docysign.example.com"}
        autoComplete="off"
        spellCheck={false}
      />
      {site && (
        <p className="hint" style={{ marginTop: 6 }}>
          {site.verifyUrl ? (
            <>QR codes point to <b>{example}</b>.</>
          ) : site.verifyEffective ? (
            <>Not set, so QR codes use the Site address: <b>{example}</b>.</>
          ) : (
            <>Not set, so QR codes use the address the sender had open when they sent the document.</>
          )}
          {example && (
            <>
              {" "}
              <a href={example} target="_blank" rel="noreferrer">Open it</a> from outside your network to check it works.
            </>
          )}
        </p>
      )}
      <p className="hint" style={{ marginTop: 6 }}>
        You can change it at any time. Documents signed earlier keep the address that was printed on them.
      </p>

      {error && <div className="error" role="alert">{error}</div>}
      {ok && <div className="ok" role="status">{ok}</div>}

      <div className="row" style={{ gap: 10, marginTop: 14, flexWrap: "wrap" }}>
        <button className="btn btn-primary" type="submit" disabled={busy || !site || value.trim() === (site.verifyUrl || "")}>
          {busy ? "Saving…" : "Save address"}
        </button>
        {site && site.verifyUrl && (
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => save("", "Verification address cleared.")}>
            Clear
          </button>
        )}
      </div>
    </form>
  );
}
