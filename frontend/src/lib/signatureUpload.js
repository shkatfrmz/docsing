// Turns a photo or scan of a signature on paper into a clean signature image:
// the paper, shadows and uneven light are removed, the ink is cropped and
// redrawn in dark ink on a transparent background.

export const INK = [11, 31, 58]; // #0b1f3a, the same ink as drawn signatures
const WORK_MAX = 1600; // longest side analysed, in pixels
const OUT_MAX_W = 900;
const OUT_MAX_H = 260;
const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_DATA_URL = 380 * 1024; // the server takes up to 400 KB
export const ACCEPT = "image/png,image/jpeg,image/webp,image/gif,application/pdf";

/**
 * Finds the ink in an RGBA image. Each pixel is compared with the average
 * brightness around it (adaptive thresholding), so shadows and uneven light
 * are ignored. `sensitivity` runs from 0 (only the darkest strokes) to 1
 * (faint strokes too).
 *
 * Returns { alpha, box } where alpha holds 0-255 ink strength per pixel and
 * box is the crop { x, y, w, h } around the ink, or null when there is none.
 */
export function extractInk(rgba, width, height, sensitivity = 0.5) {
  const n = width * height;
  const lum = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i += 1, p += 4) {
    // Transparent pixels count as paper.
    const a = rgba[p + 3] / 255;
    const l = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    lum[i] = l * a + 255 * (1 - a);
  }

  // Summed-area table, for the average brightness of any square in O(1).
  const W1 = width + 1;
  const sat = new Float64Array(W1 * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      row += lum[y * width + x];
      sat[(y + 1) * W1 + x + 1] = sat[y * W1 + x + 1] + row;
    }
  }

  const half = Math.max(8, Math.round(Math.max(width, height) / 24));
  // How much darker than its surroundings a pixel must be to count as ink.
  const s = Math.min(1, Math.max(0, sensitivity));
  const margin = 0.3 - 0.24 * s; // 30% darker at 0, 6% darker at 1
  const alpha = new Uint8ClampedArray(n);
  // How much darker than its surroundings each ink pixel is (0-1).
  const contrast = new Float32Array(n);
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - half);
    const y1 = Math.min(height, y + half + 1);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - half);
      const x1 = Math.min(width, x + half + 1);
      const area = (x1 - x0) * (y1 - y0);
      const sum = sat[y1 * W1 + x1] - sat[y0 * W1 + x1] - sat[y1 * W1 + x0] + sat[y0 * W1 + x0];
      const mean = sum / area;
      const v = lum[y * width + x];
      const cut = mean * (1 - margin);
      // Very bright pixels are paper, whatever their surroundings.
      if (v < cut && v < 225) {
        // Soft edges: full strength once well below the cut.
        const depth = (cut - v) / Math.max(12, mean * 0.25);
        alpha[y * width + x] = Math.round(Math.min(1, 0.35 + depth) * 255);
        contrast[y * width + x] = (mean - v) / Math.max(1, mean);
      }
    }
  }

  // Drop lone specks: ink needs at least two ink neighbours.
  const clean = new Uint8ClampedArray(n);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      if (!alpha[i]) continue;
      let near = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!dx && !dy) continue;
          const xx = x + dx;
          const yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < width && yy < height && alpha[yy * width + xx]) near += 1;
        }
      }
      if (near >= 2) clean[i] = alpha[i];
    }
  }

  dropFaintMarks(clean, contrast, width, height);

  // Crop around the ink, trimming the outermost 0.5% on each side so a stray
  // mark or the edge of the paper does not stretch the box.
  const cols = new Float64Array(width);
  const rows = new Float64Array(height);
  let total = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = clean[y * width + x];
      if (a) {
        cols[x] += a;
        rows[y] += a;
        total += a;
      }
    }
  }
  // Too little ink to be a signature.
  if (total < 255 * 30) return { alpha: clean, box: null };
  const trim = total * 0.005;
  const edge = (arr) => {
    let lo = 0;
    let acc = 0;
    while (lo < arr.length - 1 && acc + arr[lo] <= trim) acc += arr[lo++];
    let hi = arr.length - 1;
    acc = 0;
    while (hi > lo && acc + arr[hi] <= trim) acc += arr[hi--];
    return [lo, hi];
  };
  const [x0, x1] = edge(cols);
  const [y0, y1] = edge(rows);
  const pad = Math.round(Math.max(x1 - x0, y1 - y0) * 0.03) + 2;
  const bx = Math.max(0, x0 - pad);
  const by = Math.max(0, y0 - pad);
  const box = {
    x: bx,
    y: by,
    w: Math.min(width, x1 + pad + 1) - bx,
    h: Math.min(height, y1 + pad + 1) - by,
  };
  return { alpha: clean, box };
}

/**
 * Groups ink pixels into connected marks and removes marks far fainter than
 * the strongest one. Pen strokes stand out sharply from the paper; the edge
 * of a shadow or a fold is only a little darker, so it goes. A faint
 * signature on its own is still its own strongest mark and stays.
 */
function dropFaintMarks(mask, contrast, width, height) {
  const n = width * height;
  const label = new Int32Array(n);
  const sums = [0];
  const counts = [0];
  const stack = new Int32Array(n);
  let next = 0;
  for (let start = 0; start < n; start += 1) {
    if (!mask[start] || label[start]) continue;
    next += 1;
    let sum = 0;
    let count = 0;
    let top = 0;
    stack[top++] = start;
    label[start] = next;
    while (top) {
      const i = stack[--top];
      sum += contrast[i];
      count += 1;
      const x = i % width;
      const y = (i - x) / width;
      for (let dy = -1; dy <= 1; dy += 1) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          const j = yy * width + xx;
          if (mask[j] && !label[j]) {
            label[j] = next;
            stack[top++] = j;
          }
        }
      }
    }
    sums.push(sum);
    counts.push(count);
  }
  let strongest = 0;
  for (let k = 1; k <= next; k += 1) {
    if (counts[k] >= 20) strongest = Math.max(strongest, sums[k] / counts[k]);
  }
  if (!strongest) return;
  const keep = new Uint8Array(next + 1);
  for (let k = 1; k <= next; k += 1) keep[k] = sums[k] / counts[k] >= strongest * 0.5 ? 1 : 0;
  for (let i = 0; i < n; i += 1) if (label[i] && !keep[label[i]]) mask[i] = 0;
}

function fail(message) {
  const err = new Error(message);
  err.userMessage = true;
  return err;
}

async function loadImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw fail("That picture could not be opened. Use a JPG or PNG photo, or a PDF.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function loadPdfPage(file) {
  // Loaded only when someone uploads a PDF, to keep pages light.
  const pdfjs = await import("pdfjs-dist");
  const { default: worker } = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker;
  let doc;
  try {
    doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  } catch {
    throw fail("That PDF could not be opened. Try a photo of the signature instead.");
  }
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(4, WORK_MAX / Math.max(base.width, base.height)) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    return canvas;
  } finally {
    doc.destroy();
  }
}

/**
 * Reads an uploaded file into pixels, ready for signatureFromPixels. Photos
 * follow their camera orientation. PDFs use their first page.
 */
export async function readSignatureFile(file) {
  if (!file) throw fail("Choose a file first.");
  if (file.size > MAX_FILE_BYTES) throw fail("That file is over 15 MB. Use a smaller photo.");
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  if (!isPdf && /heic|heif/i.test(file.type + file.name)) {
    throw fail("iPhone HEIC photos can't be read here. Set the camera to “Most Compatible” or send it as a JPG.");
  }
  if (!isPdf && !/^image\//.test(file.type)) throw fail("Use a photo (JPG or PNG) or a PDF.");
  const source = isPdf ? await loadPdfPage(file) : await loadImage(file);
  const sw = source.naturalWidth || source.width;
  const sh = source.naturalHeight || source.height;
  const scale = Math.min(1, WORK_MAX / Math.max(sw, sh));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { data, width: canvas.width, height: canvas.height };
}

/** Builds the clean signature PNG (a data URL) from pixels. */
export function signatureFromPixels({ data, width, height }, sensitivity = 0.5) {
  const { alpha, box } = extractInk(data, width, height, sensitivity);
  if (!box) {
    throw fail("No signature found. Sign in dark ink on plain white paper, and fill the photo with the signature.");
  }
  const crop = document.createElement("canvas");
  crop.width = box.w;
  crop.height = box.h;
  const cctx = crop.getContext("2d");
  const out = cctx.createImageData(box.w, box.h);
  for (let y = 0; y < box.h; y += 1) {
    for (let x = 0; x < box.w; x += 1) {
      const a = alpha[(box.y + y) * width + box.x + x];
      if (!a) continue;
      const p = (y * box.w + x) * 4;
      out.data[p] = INK[0];
      out.data[p + 1] = INK[1];
      out.data[p + 2] = INK[2];
      out.data[p + 3] = a;
    }
  }
  cctx.putImageData(out, 0, 0);

  let scale = Math.min(1, OUT_MAX_W / box.w, OUT_MAX_H / box.h);
  for (;;) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(box.w * scale));
    canvas.height = Math.max(1, Math.round(box.h * scale));
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(crop, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/png");
    if (url.length <= MAX_DATA_URL || canvas.width < 120) return url;
    scale *= 0.8;
  }
}
