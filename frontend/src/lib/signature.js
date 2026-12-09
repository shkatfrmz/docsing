// Renders typed text as a signature image, sized to the text so long names
// are never cut off. Returns a PNG data URL, or "" for empty text.
export function typedSignature(text) {
  const value = String(text || "").trim();
  if (!value) return "";
  const font = "italic 54px Georgia, 'Times New Roman', serif";
  const probe = document.createElement("canvas").getContext("2d");
  probe.font = font;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(160, Math.ceil(probe.measureText(value).width) + 48);
  canvas.height = 120;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#0b1f3a";
  ctx.font = font;
  ctx.textBaseline = "middle";
  ctx.fillText(value, 24, 62);
  return canvas.toDataURL("image/png");
}

export function initialsOf(name) {
  return String(name || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => [...part][0])
    .join("")
    .slice(0, 4)
    .toUpperCase();
}
