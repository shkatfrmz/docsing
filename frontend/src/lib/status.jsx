// One wording and colour for every envelope and recipient status, so the
// same state reads the same on every page.

const ENVELOPE = {
  draft: ["Draft", "neutral"],
  sent: ["Waiting for others", "warning"],
  completed: ["Completed", "success"],
  declined: ["Declined", "danger"],
  voided: ["Voided", "neutral"],
  expired: ["Expired", "neutral"],
};

const RECIPIENT = {
  pending: ["Not signed yet", "warning"],
  waiting: ["Waiting for turn", "neutral"],
  signed: ["Signed", "success"],
  declined: ["Declined", "danger"],
};

export function envelopeStatus(status) {
  const [label, tone] = ENVELOPE[status] || [status, "neutral"];
  return { label, tone };
}

export function recipientStatus(signer) {
  if (signer.status === "signed" && signer.role === "approver") return { label: "Approved", tone: "success" };
  const [label, tone] = RECIPIENT[signer.status] || [signer.status, "neutral"];
  return { label, tone };
}

export function StatusPill({ label, tone }) {
  return <span className={`pill pill-${tone}`}>{label}</span>;
}

export function initialsOf(name, email) {
  const parts = String(name || email || "?").trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : parts;
  return letters.map((p) => [...p][0]).join("").slice(0, 2).toUpperCase();
}

export function shortDate(value) {
  if (!value) return "";
  const d = new Date(value);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}
