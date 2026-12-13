// Grouping and checks for signing several documents at once.

// Words that change from one copy of a recurring document to the next.
const VARYING = new Set([
  "jan", "january", "feb", "february", "mar", "march", "apr", "april", "may", "jun", "june",
  "jul", "july", "aug", "august", "sep", "sept", "september", "oct", "october", "nov", "november",
  "dec", "december", "week", "wk", "period", "no", "for", "of",
]);

const letters = (w) => w.toLowerCase().replace(/[^\p{L}]+/gu, "");

// The names of the sender and the people on the document, word by word.
function nameWords(env) {
  const names = [env.senderName, ...(env.signers || []).map((s) => s.name)];
  return new Set(names.flatMap((n) => String(n || "").split(/\s+/)).map(letters).filter(Boolean));
}

// The words of a title that say what the document is.
function subjectWords(env) {
  const names = nameWords(env);
  return String(env.title || "").split(/[^\p{L}\d]+/u).map(letters)
    .filter((w) => w && !names.has(w) && !VARYING.has(w));
}

/**
 * What a document is about, without the parts that change from one copy to
 * the next: numbers, dates, months and the names of the people on it. So
 * "Timesheet – Ali – Week 49" and "Timesheet – Sara – Week 50" match.
 */
export function subjectKey(env) {
  return subjectWords(env).join(" ") || String(env.title || "").toLowerCase();
}

/** Groups documents by subject, keeping the order they came in. */
export function groupBySubject(list) {
  const groups = new Map();
  for (const env of list) {
    const key = subjectKey(env);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(env);
  }
  return [...groups.values()];
}

/** A short name for a group: its first title, keeping only the subject words. */
export function groupLabel(list) {
  const keep = new Set(subjectWords(list[0]));
  const label = String(list[0].title || "").split(/\s+/).filter((w) => keep.has(letters(w))).join(" ");
  return label || list[0].title;
}

/**
 * Why this person must sign a document on its own page, or "" when it can be
 * signed together with others: it asks for more than a signature, initials,
 * a date and their name.
 */
export function needsOwnSigning(env, me) {
  const asks = (env.fields || []).some((f) => f.signerId === me.id && (f.type === "text" || f.type === "checkbox") && f.required);
  return asks ? "Has fields to fill in" : "";
}

/** Whether any of these documents has an initials box for this person. */
export function wantsInitials(list, email) {
  return list.some((env) => {
    const me = env.signers.find((s) => s.email.toLowerCase() === email);
    return me && (env.fields || []).some((f) => f.signerId === me.id && f.type === "initials");
  });
}
