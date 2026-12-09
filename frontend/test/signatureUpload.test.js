import test from "node:test";
import assert from "node:assert/strict";
import { extractInk } from "../src/lib/signatureUpload.js";

// A synthetic "photo": paper that darkens toward the right edge (a shadow),
// with optional dark strokes drawn as rectangles and scattered specks.
function photo(width, height, { strokes = [], specks = [], shadow = true } = {}) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = (y * width + x) * 4;
      // Paper goes from bright white to a mid-grey shadow.
      const paper = shadow ? 240 - Math.round((x / width) * 110) : 240;
      data[p] = data[p + 1] = data[p + 2] = paper;
      data[p + 3] = 255;
    }
  }
  const paint = (x, y, value) => {
    const p = (y * width + x) * 4;
    data[p] = data[p + 1] = data[p + 2] = value;
  };
  for (const s of strokes) {
    for (let y = s.y; y < s.y + s.h; y += 1) for (let x = s.x; x < s.x + s.w; x += 1) paint(x, y, s.ink ?? 30);
  }
  for (const [x, y] of specks) paint(x, y, 20);
  return data;
}

test("finds the signature and crops around it, ignoring the shadow", () => {
  const data = photo(400, 200, { strokes: [{ x: 100, y: 80, w: 160, h: 4 }, { x: 120, y: 60, w: 4, h: 50 }] });
  const { alpha, box } = extractInk(data, 400, 200, 0.5);
  assert.ok(box, "ink found");
  // The crop hugs the strokes (plus a small margin), not the shadowed paper.
  assert.ok(box.x >= 85 && box.x <= 100, `left ${box.x}`);
  assert.ok(box.x + box.w >= 260 && box.x + box.w <= 275, `right ${box.x + box.w}`);
  assert.ok(box.y >= 45 && box.y <= 60, `top ${box.y}`);
  assert.ok(box.y + box.h >= 110 && box.y + box.h <= 125, `bottom ${box.y + box.h}`);
  // Stroke pixels are solid ink; the shadowed paper on the right stays clear.
  assert.equal(alpha[82 * 400 + 180], 255);
  for (let y = 0; y < 200; y += 10) assert.equal(alpha[y * 400 + 390], 0, `shadow at row ${y}`);
});

test("lone specks are not ink and do not stretch the crop", () => {
  const data = photo(400, 200, {
    strokes: [{ x: 150, y: 90, w: 100, h: 5 }],
    specks: [[5, 5], [395, 195], [10, 190], [390, 8]],
  });
  const { alpha, box } = extractInk(data, 400, 200, 0.5);
  assert.equal(alpha[5 * 400 + 5], 0);
  assert.ok(box.x > 130 && box.x + box.w < 270, `crop ${JSON.stringify(box)}`);
});

test("plain paper, even with a shadow, has no signature", () => {
  const { box } = extractInk(photo(300, 150), 300, 150, 0.5);
  assert.equal(box, null);
});

test("the ink slider decides whether faint strokes count", () => {
  // A faint pencil-like stroke, about 15% darker than the paper.
  const data = photo(300, 150, { shadow: false, strokes: [{ x: 60, y: 70, w: 180, h: 4, ink: 205 }] });
  assert.equal(extractInk(data, 300, 150, 0).box, null, "Lighter ignores it");
  assert.ok(extractInk(data, 300, 150, 1).box, "Darker picks it up");
});

test("transparent areas count as paper", () => {
  const data = photo(200, 100, { shadow: false, strokes: [{ x: 50, y: 40, w: 100, h: 4 }] });
  for (let p = 0; p < data.length; p += 4) {
    if (data[p] > 200) { data[p] = data[p + 1] = data[p + 2] = 0; data[p + 3] = 0; }
  }
  const { box } = extractInk(data, 200, 100, 0.5);
  assert.ok(box && box.w < 130, `crop ${JSON.stringify(box)}`);
});

test("the hard edge of a shadow is not taken for ink", () => {
  const width = 400;
  const height = 200;
  const data = photo(width, height, { shadow: false, strokes: [{ x: 60, y: 120, w: 160, h: 4 }, { x: 80, y: 100, w: 4, h: 40 }] });
  // A hand's shadow over the top-right corner: 35% darker, with a sharp edge.
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if ((x - 400) ** 2 / 150 ** 2 + y ** 2 / 90 ** 2 < 1) {
        const p = (y * width + x) * 4;
        data[p] = data[p + 1] = data[p + 2] = Math.round(data[p] * 0.65);
      }
    }
  }
  const { alpha, box } = extractInk(data, width, height, 0.5);
  assert.ok(box.x + box.w < 240, `crop stops at the signature: ${JSON.stringify(box)}`);
  assert.ok(box.y > 80, `crop stops at the signature: ${JSON.stringify(box)}`);
  // Along the shadow's edge, nothing is ink.
  for (let y = 0; y < 85; y += 5) {
    const x = Math.round(400 - 150 * Math.sqrt(1 - y ** 2 / 90 ** 2));
    for (let dx = -6; dx <= 6; dx += 1) assert.equal(alpha[y * width + x + dx], 0, `edge at ${x + dx},${y}`);
  }
});
