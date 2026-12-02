import { useEffect, useRef, useState } from "react";
import Icon from "./Icon.jsx";

/**
 * A button that opens a short list of actions. `items` are
 * { label, onClick, danger, disabled } or null (skipped).
 */
export default function MenuButton({ label = "More", items, className = "btn btn-ghost" }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const list = items.filter(Boolean);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (e.type === "keydown" && e.key !== "Escape") return;
      if (e.type === "mousedown" && ref.current && ref.current.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  if (!list.length) return null;
  return (
    <div className="menu-anchor" ref={ref}>
      <button type="button" className={className} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {label}
        <Icon name="chevronDown" size={14} />
      </button>
      {open && (
        <div className="menu menu-right" role="menu">
          {list.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              className={`menu-item ${it.danger ? "menu-danger" : ""}`}
              disabled={it.disabled}
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
