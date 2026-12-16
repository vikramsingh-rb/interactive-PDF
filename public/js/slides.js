// Shared PDF helpers: load a PDF, render pages as slides, find where images sit on each page.
import * as pdfjsLib from '/pdfjs/pdf.min.mjs';
pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';

// Downloads the PDF in 4 MB pieces (the server never sends more per request, which keeps
// large PDFs working on serverless hosts), then hands the whole file to pdf.js.
const CHUNK = 4 * 1024 * 1024;
async function getRange(url, start, end) {
  const r = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Could not load the PDF (${r.status})`);
  return r;
}
export async function loadPdf(url) {
  const first = await getRange(url, 0, CHUNK - 1);
  const total = Number((first.headers.get('content-range') || '').split('/')[1]) || 0;
  const head = new Uint8Array(await first.arrayBuffer());
  let data = head;
  if (first.status === 206 && total > head.length) {
    data = new Uint8Array(total);
    data.set(head, 0);
    const starts = [];
    for (let s = head.length; s < total; s += CHUNK) starts.push(s);
    await Promise.all(starts.map(async (s) => {
      const r = await getRange(url, s, Math.min(total, s + CHUNK) - 1);
      data.set(new Uint8Array(await r.arrayBuffer()), s);
    }));
  }
  const doc = await pdfjsLib.getDocument({ data: data.slice() }).promise; // pdf.js takes ownership of its copy
  doc.ipdfBytes = data; // original bytes, kept for "Download PDF"
  return doc;
}

// Renders a page into `canvas` so it is sharp at `cssWidth` pixels wide.
const renderTasks = new WeakMap();
export async function renderPage(page, canvas, cssWidth) {
  const base = page.getViewport({ scale: 1 });
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const viewport = page.getViewport({ scale: (cssWidth * dpr) / base.width });
  if (canvas.dataset.w === String(Math.floor(viewport.width))) return; // already rendered at this size
  canvas.dataset.w = Math.floor(viewport.width);
  renderTasks.get(canvas)?.cancel();
  const off = document.createElement('canvas'); // draw off-screen, then swap: avoids flicker
  off.width = Math.floor(viewport.width);
  off.height = Math.floor(viewport.height);
  const task = page.render({ canvasContext: off.getContext('2d'), viewport });
  renderTasks.set(canvas, task);
  try { await task.promise; } catch (e) { if (e?.name === 'RenderingCancelledException') return; throw e; }
  canvas.width = off.width;
  canvas.height = off.height;
  canvas.getContext('2d').drawImage(off, 0, 0);
}

export function pageAspect(page) {
  const v = page.getViewport({ scale: 1 });
  return v.width / v.height;
}

// Walks the page's drawing operations and records the box of every image drawn,
// as fractions (0..1) of the page width/height.
export async function findImages(page) {
  const { OPS, Util } = pdfjsLib;
  const ops = await page.getOperatorList();
  const vp = page.getViewport({ scale: 1 });
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const boxes = [];
  const imageOps = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject,
    OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat].filter((v) => v !== undefined));

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) ctm = Util.transform(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (args?.[0]?.length === 6) ctm = Util.transform(ctm, Array.from(args[0]));
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (imageOps.has(fn)) {
      const m = Util.transform(vp.transform, ctm);
      const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([px, py]) => [px * m[0] + py * m[2] + m[4], px * m[1] + py * m[3] + m[5]]);
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const x0 = Math.max(0, Math.min(...xs)), x1 = Math.min(vp.width, Math.max(...xs));
      const y0 = Math.max(0, Math.min(...ys)), y1 = Math.min(vp.height, Math.max(...ys));
      const box = { x: x0 / vp.width, y: y0 / vp.height, w: (x1 - x0) / vp.width, h: (y1 - y0) / vp.height };
      if (box.w > 0.04 && box.h > 0.04) boxes.push(box); // skip tiny icons / bullets
    }
  }
  // Drop duplicates (same image drawn twice), keep big ones first so small ones sit on top.
  const unique = boxes.filter((b, i) => !boxes.slice(0, i).some((o) =>
    Math.abs(o.x - b.x) < 0.005 && Math.abs(o.y - b.y) < 0.005 && Math.abs(o.w - b.w) < 0.005 && Math.abs(o.h - b.h) < 0.005));
  return unique.sort((a, b) => b.w * b.h - a.w * a.h);
}

export const pct = (v) => `${(v * 100).toFixed(4)}%`;
export function placeBox(el, box) {
  el.style.left = pct(box.x); el.style.top = pct(box.y);
  el.style.width = pct(box.w); el.style.height = pct(box.h);
}

// Renders slide 1 as a small JPEG and stores it on the server for the home page.
export async function saveThumbnail(pdf, docId, headers = {}) {
  const page = await pdf.getPage(1);
  const canvas = document.createElement('canvas');
  await renderPage(page, canvas, 480 / Math.min(window.devicePixelRatio || 1, 2.5));
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.8));
  await fetch(`/api/docs/${docId}/thumb?pages=${pdf.numPages}`, { method: 'POST', headers: { ...headers, 'content-type': 'image/jpeg' }, body: blob });
}
