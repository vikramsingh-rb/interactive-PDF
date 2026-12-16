// "Download PDF": a PDF that works in any reader. Where each video sits, it shows a frame of the
// video with a play button and duration; clicking it opens that slide in the online player.
// (PDF readers can't reliably play video themselves: Chrome, Safari, Preview and phones never do.)
import { PDFDocument, PDFName, PDFString, PDFArray } from '/vendor/pdf-lib.esm.min.js';

const ACCENT = '#ff4d2e';

function waitFor(el, event) {
  return new Promise((resolve, reject) => {
    el.addEventListener(event, resolve, { once: true });
    el.addEventListener('error', () => reject(new Error('A video could not be loaded')), { once: true });
  });
}

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

// Grabs one frame of the video, cropped to the box shape, with a play button drawn on top.
async function posterFrame(url, aspect) {
  const video = Object.assign(document.createElement('video'), { muted: true, preload: 'auto', playsInline: true });
  video.src = url;
  await waitFor(video, 'loadeddata');
  video.currentTime = Math.min(1, (video.duration || 2) * 0.1);
  await waitFor(video, 'seeked');

  const W = 1280, H = Math.round(W / aspect);
  const c = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const g = c.getContext('2d');
  // cover-crop like the player does
  const va = video.videoWidth / video.videoHeight;
  let sw = video.videoWidth, sh = video.videoHeight, sx = 0, sy = 0;
  if (va > aspect) { sw = sh * aspect; sx = (video.videoWidth - sw) / 2; } else { sh = sw / aspect; sy = (video.videoHeight - sh) / 2; }
  g.drawImage(video, sx, sy, sw, sh, 0, 0, W, H);
  g.fillStyle = 'rgba(0,0,0,.28)';
  g.fillRect(0, 0, W, H);

  const r = Math.min(W, H) * 0.13;
  g.fillStyle = ACCENT;
  g.beginPath(); g.arc(W / 2, H / 2, r, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#fff';
  g.beginPath();
  g.moveTo(W / 2 - r * 0.32, H / 2 - r * 0.45);
  g.lineTo(W / 2 - r * 0.32, H / 2 + r * 0.45);
  g.lineTo(W / 2 + r * 0.5, H / 2);
  g.closePath(); g.fill();

  // "▶ Play video · 0:46" pill at the bottom
  const fs = Math.max(18, Math.min(W, H) * 0.06);
  g.font = `600 ${fs}px Inter, -apple-system, Segoe UI, sans-serif`;
  const label = `Click to play · ${fmt(video.duration || 0)}`;
  const tw = g.measureText(label).width, ph = fs * 1.9, pw = tw + fs * 1.6;
  const px = (W - pw) / 2, py = H - ph - Math.min(W, H) * 0.06;
  g.fillStyle = 'rgba(0,0,0,.6)';
  g.beginPath(); g.roundRect(px, py, pw, ph, ph / 2); g.fill();
  g.fillStyle = '#fff';
  g.textBaseline = 'middle';
  g.fillText(label, px + fs * 0.8, py + ph / 2);

  video.removeAttribute('src'); video.load();
  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.86));
  return new Uint8Array(await blob.arrayBuffer());
}

function addLink(out, page, [x1, y1, x2, y2], url) {
  const ref = out.context.register(out.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [x1, y1, x2, y2], Border: [0, 0, 0],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) },
  }));
  const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (annots) annots.push(ref); else page.node.set(PDFName.of('Annots'), out.context.obj([ref]));
}

/**
 * pdf: pdf.js document from loadPdf(); overlays: the document's videos;
 * videoUrl(file) -> URL to fetch a video; linkFor(pageNumber) -> absolute URL the play spot opens (or null).
 */
export async function buildInteractivePdf({ pdf, overlays, videoUrl, linkFor, onProgress }) {
  const out = await PDFDocument.load(pdf.ipdfBytes, { ignoreEncryption: true });
  const outPages = out.getPages();
  for (let i = 0; i < overlays.length; i++) {
    onProgress?.(i, overlays.length);
    const ov = overlays[i];
    const jsPage = await pdf.getPage(ov.page);
    const vp = jsPage.getViewport({ scale: 1 });
    const [ax, ay] = vp.convertToPdfPoint(ov.x * vp.width, ov.y * vp.height);
    const [bx, by] = vp.convertToPdfPoint((ov.x + ov.w) * vp.width, (ov.y + ov.h) * vp.height);
    const x1 = Math.min(ax, bx), y1 = Math.min(ay, by), x2 = Math.max(ax, bx), y2 = Math.max(ay, by);
    const img = await out.embedJpg(await posterFrame(videoUrl(ov.file), (ov.w * vp.width) / (ov.h * vp.height)));
    const page = outPages[ov.page - 1];
    page.drawImage(img, { x: x1, y: y1, width: x2 - x1, height: y2 - y1 });
    const url = linkFor(ov.page);
    if (url) addLink(out, page, [x1, y1, x2, y2], url);
  }
  onProgress?.(overlays.length, overlays.length);
  return out.save();
}

export function saveFile(bytes, filename) {
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })), download: filename,
  });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

export const pdfFileName = (name) => `${name.replace(/[\\/:*?"<>|]+/g, '-')} (interactive).pdf`;
