import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api.js";
import { useAuth } from "../auth.jsx";
import DownloadButton from "../components/DownloadButton.jsx";
import Icon from "../components/Icon.jsx";
import { StatusPill, envelopeStatus, shortDate } from "../lib/status.jsx";
import { folderById } from "../lib/folders.js";
import BatchSign from "../components/BatchSign.jsx";
import { groupBySubject, groupLabel, needsOwnSigning, subjectKey } from "../lib/batch.js";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const TABS = [
  { id: "sent", label: "Sent by me" },
  { id: "inbox", label: "Sent to me" },
  { id: "completed", label: "Completed" },
];

// The part this person can sign now: their own, or one they stand in for as
// someone's backup (then with the backup's own link).
function myPending(env, email) {
  if (env.status !== "sent") return null;
  const own = env.signers.find((s) => s.email.toLowerCase() === email && s.token && s.status === "pending");
  if (own) return own;
  const stand = env.signers.find((s) => s.status === "pending" && s.backup && s.backup.token && s.backup.email.toLowerCase() === email);
  return stand ? { ...stand, token: stand.backup.token, standingInFor: stand.name } : null;
}

// This person's part, when their backup signed it for them.
function signedForMe(env, email) {
  return env.signers.find((s) => s.email.toLowerCase() === email && s.status === "signed" && s.signedBy && s.signedBy.backup) || null;
}

function recipientsText(env) {
  if (!env.signers.length) return "No recipients yet";
  const names = env.signers.map((s) => s.name || s.email);
  return names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", ");
}

// " · from Ali Hassan, Sara Owner +2", for a stack of documents.
function senders(group) {
  const names = [...new Set(group.map((env) => env.senderName).filter(Boolean))];
  if (!names.length) return "";
  return ` · from ${names.slice(0, 2).join(", ")}${names.length > 2 ? ` +${names.length - 2}` : ""}`;
}

function progressText(env) {
  if (env.status === "draft" || !env.signers.length) return "—";
  const done = env.signers.filter((s) => s.status === "signed").length;
  return `${done} of ${env.signers.length} signed`;
}

export default function Dashboard() {
  const nav = useNavigate();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "templates" ? "templates" : "envelopes";
  const folder = view === "envelopes" ? folderById(params.get("folder")) : null;
  const fileRef = useRef(null);
  const [tab, setTab] = useState("sent");
  const [list, setList] = useState(null);
  const [inbox, setInbox] = useState([]);
  const [library, setLibrary] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(() => new Set());
  const [openGroups, setOpenGroups] = useState(() => new Set());
  const [batch, setBatch] = useState(null);

  async function refresh() {
    try {
      const [mine, incoming, done, tpls] = await Promise.all([
        api.list(),
        api.inbox(),
        api.library(),
        api.templates(),
      ]);
      setList(mine);
      setInbox(incoming);
      setLibrary(done);
      setTemplates(tpls);
    } catch (e) {
      setError(e.message);
      setList((prev) => prev || []);
    }
  }

  // Fresh lists whenever another folder is opened, so they match the counts.
  useEffect(() => { refresh(); }, [folder?.id]);
  useEffect(() => { setQuery(""); }, [folder?.id]);

  async function run(action) {
    setBusy(true);
    setError("");
    try {
      const env = await action();
      nav(`/prepare/${env.id}`);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  function handleFile(file) {
    if (!file) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") {
      setError("Only PDF files can be sent for signature.");
      return;
    }
    run(() => api.create(file, file.name.replace(/\.pdf$/i, "")));
  }

  async function removeTemplate(id) {
    if (!window.confirm("Delete this template?")) return;
    setError("");
    try {
      await api.deleteTemplate(id);
      setTemplates(await api.templates());
    } catch (e) {
      setError(e.message);
    }
  }

  const email = user.email.toLowerCase();
  const all = list || [];
  const toSign = inbox.filter((env) => myPending(env, email));
  const signable = toSign.map((env) => {
    const me = myPending(env, email);
    return { ...env, me, own: needsOwnSigning(env, me) };
  });
  const canBatch = signable.filter((env) => !env.own);
  const chosen = canBatch.filter((env) => picked.has(env.id));

  function togglePick(ids, on) {
    setPicked((prev) => {
      const next = new Set(prev);
      for (const id of ids) on ? next.add(id) : next.delete(id);
      return next;
    });
  }

  function toggleGroup(key) {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  }

  function signRow(env, { nested = false } = {}) {
    return (
      <div key={env.id} className={`action-row${nested ? " action-row-nested" : ""}`}>
        <input
          type="checkbox"
          className="action-pick"
          aria-label={`Select ${env.title}`}
          disabled={!!env.own}
          checked={!env.own && picked.has(env.id)}
          onChange={(e) => togglePick([env.id], e.target.checked)}
        />
        <div className="action-row-text">
          <strong>{env.title}</strong>
          <span>
            Updated {shortDate(env.updatedAt)}{env.expiresAt ? ` · expires ${shortDate(env.expiresAt)}` : ""}
            {env.me.standingInFor ? ` · as ${env.me.standingInFor}'s backup` : ""}
            {env.own ? ` · ${env.own}, sign it on its own` : ""}
          </span>
        </div>
        <Link className={`btn btn-sm ${nested ? "btn-ghost" : "btn-primary"}`} to={`/sign/${env.me.token}`}>Sign</Link>
      </div>
    );
  }
  const waiting = all.filter((env) => env.status === "sent");
  const expiring = waiting.filter((env) => env.expiresAt && new Date(env.expiresAt).getTime() - Date.now() < WEEK_MS);

  const q = query.trim().toLowerCase();
  const match = (env) =>
    !q ||
    env.title.toLowerCase().includes(q) ||
    (env.fileName || "").toLowerCase().includes(q) ||
    env.signers.some((s) => (s.name || "").toLowerCase().includes(q) || (s.email || "").toLowerCase().includes(q));
  const CLOSED = ["declined", "voided", "expired"];
  const closed = [...all, ...inbox.filter((env) => !all.some((m) => m.id === env.id))].filter((env) => CLOSED.includes(env.status));
  const inFolder = {
    action: toSign,
    waiting,
    drafts: all.filter((env) => env.status === "draft"),
    completed: library,
    closed,
  };
  const source = folder ? inFolder[folder.id] : tab === "inbox" ? inbox : tab === "completed" ? library : all;
  const rows = source.filter(match).sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  const nothingYet = list !== null && !all.length && !inbox.length && !library.length;

  const envelopeTable = (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">Document</th>
            <th scope="col">Recipients</th>
            <th scope="col">Status</th>
            <th scope="col">Progress</th>
            <th scope="col">Updated</th>
            <th scope="col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((env) => {
            const me = myPending(env, email);
            const covered = !me && env.status === "sent" ? signedForMe(env, email) : null;
            const status = me
              ? { label: me.standingInFor ? "Sign as backup" : "Needs your signature", tone: "brand" }
              : covered ? { label: `Signed by ${covered.signedBy.name}`, tone: "success" } : envelopeStatus(env.status);
            const href = env.status === "draft" ? `/prepare/${env.id}` : `/envelope/${env.id}`;
            return (
              <tr key={env.id}>
                <td>
                  <Link className="cell-link" to={href}>{env.title}</Link>
                  <div className="cell-sub">{env.fileName}</div>
                </td>
                <td>{recipientsText(env)}</td>
                <td><StatusPill {...status} /></td>
                <td>{progressText(env)}</td>
                <td className="cell-muted">{shortDate(env.updatedAt)}</td>
                <td className="cell-actions">
                  {me ? (
                    <Link className="btn btn-primary btn-sm" to={`/sign/${me.token}`}>Sign</Link>
                  ) : env.status === "completed" ? (
                    <DownloadButton id={env.id} className="btn btn-ghost btn-sm">Download</DownloadButton>
                  ) : (
                    <Link className="btn btn-ghost btn-sm" to={href}>{env.status === "draft" ? "Edit" : "Open"}</Link>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  // Select all and Sign selected, for Home and the Needs my signature folder.
  const batchActions = canBatch.length > 1 && (
    <div className="panel-head-actions">
      <label className="check-label">
        <input
          type="checkbox"
          checked={chosen.length === canBatch.length}
          onChange={(e) => togglePick(canBatch.map((env) => env.id), e.target.checked)}
        />
        Select all
      </label>
      <button type="button" className="btn btn-primary btn-sm" disabled={!chosen.length} onClick={() => setBatch(chosen)}>
        Sign selected{chosen.length ? ` (${chosen.length})` : ""}
      </button>
    </div>
  );

  // Documents to sign, with same-subject ones stacked (see lib/batch.js).
  function stackRows(items) {
    return (
      <>
      {groupBySubject(items).map((group) => {
        if (group.length === 1) return signRow(group[0]);
        const key = subjectKey(group[0]);
        const open = openGroups.has(key);
        const ready = group.filter((env) => !env.own);
        const allPicked = ready.length > 0 && ready.every((env) => picked.has(env.id));
        return (
          <div key={key} className={`action-stack${open ? " open" : ""}`}>
            <div className="action-row action-stack-head">
              <input
                type="checkbox"
                className="action-pick"
                aria-label={`Select all ${group.length} ${groupLabel(group)} documents`}
                disabled={!ready.length}
                checked={allPicked}
                onChange={(e) => togglePick(ready.map((env) => env.id), e.target.checked)}
              />
              <button type="button" className="action-stack-toggle" aria-expanded={open} onClick={() => toggleGroup(key)}>
                <span className="action-stack-count">{group.length}</span>
                <span className="action-row-text">
                  <strong>{groupLabel(group)}</strong>
                  <span>{group.length} documents{senders(group)}</span>
                </span>
                <Icon name="chevronDown" size={16} />
              </button>
              {ready.length > 0 && (
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setBatch(ready)}>
                  Sign all{ready.length < group.length ? ` ${ready.length}` : ""}
                </button>
              )}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => toggleGroup(key)}>
                {open ? "Hide" : "Sign one by one"}
              </button>
            </div>
            {open && group.map((env) => signRow(env, { nested: true }))}
          </div>
        );
      })}
      </>
    );
  }

  const picker = (
    <input ref={fileRef} type="file" accept="application/pdf" hidden onChange={(e) => handleFile(e.target.files[0])} />
  );

  if (view === "templates") {
    return (
      <div className="page">
        <div className="page-title">
          <h1>Templates</h1>
        </div>
        <p className="meta" style={{ marginTop: -8 }}>
          A template keeps a document, its recipients and where their fields go. Create one from any envelope with More, then Save as template.
        </p>
        {error && <div className="error" role="alert">{error}</div>}
        <section className="panel">
          {!templates.length ? (
            <div className="panel-empty">
              <strong>No templates yet</strong>
              <span>Open an envelope you send often and choose More, then Save as template.</span>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr><th scope="col">Name</th><th scope="col">File</th><th scope="col">Recipients</th><th scope="col">Fields</th><th scope="col"><span className="sr-only">Actions</span></th></tr>
                </thead>
                <tbody>
                  {templates.map((t) => (
                    <tr key={t.id}>
                      <td className="cell-strong">{t.title}</td>
                      <td>{t.fileName}</td>
                      <td>{t.signerCount}</td>
                      <td>{t.fieldCount}</td>
                      <td className="cell-actions">
                        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => run(() => api.useTemplate(t.id))}>Use</button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => removeTemplate(t.id)}>Delete</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    );
  }

  return (
    <div
      className={`page ${over ? "drop-over" : ""}`}
      onDragOver={(e) => {
        if (![...e.dataTransfer.types].includes("Files")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        handleFile(e.dataTransfer.files[0]);
      }}
    >
      {picker}
      <div className="page-title">
        <h1>{folder ? folder.label : "Home"}</h1>
        <div className="page-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => run(() => api.sample())}>Sample NDA</button>
          <button type="button" className="btn btn-ghost" onClick={() => setParams({ view: "templates" })}>Use a template</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => fileRef.current.click()}>
            <Icon name="plus" size={16} />
            {busy ? "Working…" : "New envelope"}
          </button>
        </div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {over && <div className="drop-hint" aria-hidden="true">Drop the PDF to start a new envelope</div>}

      {folder ? (
        <section className="panel">
          <div className="panel-toolbar">
            <span className="meta">{list === null ? "" : `${source.length} ${source.length === 1 ? "document" : "documents"}`}</span>
            <label className="sr-only" htmlFor="folder-search">Search {folder.label}</label>
            <input
              id="folder-search"
              className="input input-search"
              type="search"
              placeholder="Search by title, file, name or email"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {list === null ? (
            <div className="panel-empty"><span>Loading…</span></div>
          ) : !rows.length ? (
            <div className="panel-empty">
              <strong>{q ? "No matching documents" : folder.empty}</strong>
              <span>{q ? "Try a different title, name or email." : folder.emptyHint}</span>
            </div>
          ) : folder.id === "action" ? (
            <>
              {batchActions && <div className="panel-head panel-head-bar">{batchActions}</div>}
              {stackRows(signable.filter(match))}
            </>
          ) : (
            envelopeTable
          )}
        </section>
      ) : nothingYet ? (
        <section className="panel panel-start">
          <Icon name="upload" size={32} />
          <h2>Send your first document for signature</h2>
          <p className="meta">Upload a PDF, add who needs to sign, and place their fields. PDF only, up to 20 MB.</p>
          <div className="page-actions" style={{ justifyContent: "center" }}>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => fileRef.current.click()}>Upload a PDF</button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => run(() => api.sample())}>Try the sample NDA</button>
          </div>
          <p className="hint">You can also drag a PDF onto this page.</p>
        </section>
      ) : (
        <>
          <div className="tiles">
            <Link className="tile tile-link" to="/app?folder=action"><span>Needs your signature</span><b className={toSign.length ? "tile-attention" : ""}>{toSign.length}</b></Link>
            <Link className="tile tile-link" to="/app?folder=waiting"><span>Waiting for others</span><b>{waiting.length}</b></Link>
            <div className="tile"><span>Expiring within 7 days</span><b>{expiring.length}</b></div>
            <Link className="tile tile-link" to="/app?folder=completed"><span>Completed</span><b>{library.length}</b></Link>
          </div>

          {toSign.length > 0 && (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">Needs your signature</h2>
                {batchActions}
              </div>
              {stackRows(signable)}
            </section>
          )}

          <section className="panel">
            <div className="panel-toolbar">
              <div className="tab-strip" role="tablist" aria-label="Envelopes">
                {TABS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={tab === t.id}
                    className={`tab-button ${tab === t.id ? "active" : ""}`}
                    onClick={() => setTab(t.id)}
                  >
                    {t.label}
                    <span className="tab-count">{(t.id === "inbox" ? inbox : t.id === "completed" ? library : all).length}</span>
                  </button>
                ))}
              </div>
              <label className="sr-only" htmlFor="env-search">Search envelopes</label>
              <input
                id="env-search"
                className="input input-search"
                type="search"
                placeholder="Search by title, file, name or email"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            {list === null ? (
              <div className="panel-empty"><span>Loading…</span></div>
            ) : !rows.length ? (
              <div className="panel-empty">
                <strong>
                  {q ? "No matching envelopes" : tab === "inbox" ? "Nothing sent to you yet" : tab === "completed" ? "No completed documents yet" : "You haven't sent anything yet"}
                </strong>
                <span>
                  {q
                    ? "Try a different title, name or email."
                    : tab === "inbox"
                      ? "Documents other people send you for signature appear here."
                      : tab === "completed"
                        ? "When everyone has signed, the final PDF appears here for every participant."
                        : "Choose New envelope to upload a PDF."}
                </span>
              </div>
            ) : (
              envelopeTable
            )}
          </section>
        </>
      )}

      {batch && (
        <BatchSign
          items={batch}
          user={user}
          onClose={() => setBatch(null)}
          onDone={() => {
            setBatch(null);
            setPicked(new Set());
            refresh();
          }}
        />
      )}
    </div>
  );
}
