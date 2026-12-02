import { useEffect, useId, useRef, useState } from "react";
import { api } from "../api.js";
import { initialsOf } from "../lib/status.jsx";

const SOURCE = { entra: "Microsoft 365", ldap: "Directory", contact: "Contact", docysign: "DocySign" };

/**
 * A name or email box that suggests people as you type, like Outlook:
 * contacts, DocySign accounts and the company directory. Picking one fills
 * in both name and email. Arrow keys move, Enter picks, Escape closes.
 */
export default function PeopleInput({ value, onChange, onPick, browse = false, ...props }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [problems, setProblems] = useState([]);
  const [active, setActive] = useState(-1);
  const [loading, setLoading] = useState(false);
  const listId = useId();
  const seq = useRef(0);
  const wrap = useRef(null);
  const query = useRef(value);

  function load(q) {
    const n = ++seq.current;
    setLoading(true);
    api
      .people(q)
      .then((data) => {
        if (n !== seq.current) return;
        setItems(data.people || []);
        setProblems(data.problems || []);
        setActive(-1);
      })
      .catch(() => n === seq.current && setItems([]))
      .finally(() => n === seq.current && setLoading(false));
  }

  useEffect(() => {
    if (!open) return undefined;
    const q = String(value || "").trim();
    if (!q && !browse) {
      setItems([]);
      return undefined;
    }
    const t = setTimeout(() => load(q), q === query.current ? 0 : 200);
    query.current = q;
    return () => clearTimeout(t);
  }, [value, open, browse]);

  useEffect(() => {
    function away(e) {
      if (wrap.current && !wrap.current.contains(e.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, []);

  function pick(person) {
    onPick(person);
    setOpen(false);
    setItems([]);
  }

  function onKeyDown(e) {
    if (!open || !items.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (i + 1) % items.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i <= 0 ? items.length - 1 : i - 1));
    } else if (e.key === "Enter" && active >= 0) {
      e.preventDefault();
      pick(items[active]);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  const show = open && (items.length > 0 || problems.length > 0);
  return (
    <div className="people-input" ref={wrap}>
      <input
        {...props}
        value={value}
        autoComplete="off"
        role="combobox"
        aria-expanded={show}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
      />
      {show && (
        <div className="people-menu">
          <ul id={listId} role="listbox" aria-label="Suggested people">
            {items.map((p, i) => (
              <li
                key={p.email}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className={i === active ? "is-active" : ""}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => pick(p)}
                onMouseEnter={() => setActive(i)}
              >
                <span className="people-avatar" aria-hidden="true">{initialsOf(p.name)}</span>
                <span className="people-text">
                  <b>{p.name}</b>
                  <span>{p.email}{p.detail ? ` · ${p.detail}` : ""}</span>
                </span>
                <span className="people-source">{SOURCE[p.source] || ""}</span>
              </li>
            ))}
          </ul>
          {problems.map((msg) => (
            <p key={msg} className="people-problem">{msg}</p>
          ))}
          {loading && !items.length && <p className="people-problem">Searching…</p>}
        </div>
      )}
    </div>
  );
}
