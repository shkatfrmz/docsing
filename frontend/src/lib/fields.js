// Shared names and order for fields, used by the signing and prepare pages.

export const FIELD_LABELS = {
  signature: "Signature",
  initials: "Initials",
  name: "Full name",
  date: "Date signed",
  text: "Text",
  checkbox: "Checkbox",
};

// What the main button says when this field is next.
export const FIELD_ACTIONS = {
  signature: "Sign here",
  initials: "Initial here",
  name: "Add your name",
  date: "Add the date",
  text: "Fill in text",
  checkbox: "Tick the box",
};

export function fieldLabel(type) {
  return FIELD_LABELS[type] || "Field";
}

// Reading order: page by page, top to bottom, then left to right.
export function byPosition(a, b) {
  return (a.page - b.page) || (a.y - b.y) || (a.x - b.x);
}

// One colour per recipient, in the order they were added. Dark enough for
// borders and labels to stand out on the page.
export const RECIPIENT_COLORS = ["#2f6fde", "#c2570c", "#0f8a5f", "#8b3fd1", "#c0267a", "#1f7a8c", "#8a6a00"];

export function recipientColor(index) {
  return RECIPIENT_COLORS[((index % RECIPIENT_COLORS.length) + RECIPIENT_COLORS.length) % RECIPIENT_COLORS.length];
}
