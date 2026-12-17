import { loadPdf, renderPage, pageAspect, placeBox } from '/js/slides.js';
import { createPlayer } from '/js/player.js';
import { icon, esc, editKeyFor, toast, linkForDownload, withDownloadButton, siteOrigin } from '/js/common.js';
import { buildInteractivePdf, saveFile, pdfFileName } from '/js/export.js';

const $ = (s) => document.querySelector(s);

const [, mode, ref] = location.pathname.split('/'); // /v/<token>  or  /preview/<docId>
const isPreview = mode === 'preview';
const ACCESS_KEY = `ipdf.access.${ref}`;
let src; // how to reach the document + its files

function setup() {
  if (isPreview) {
    const k = encodeURIComponent(editKeyFor(ref) || '');
    src = {
      meta: () => fetch(`/api/docs/${ref}`, { headers: { 'x-edit-key': editKeyFor(ref) || '' } }),
      pdf: `/api/docs/${ref}/pdf?k=${k}`,
      video: (f) => `/api/docs/${ref}/video/${f}?k=${k}`,
    };
  } else {
    const at = sessionStorage.getItem(ACCESS_KEY) || '';
    const q = at ? `?at=${encodeURIComponent(at)}` : '';
    src = {
      meta: () => fetch(`/api/view/${ref}`, { headers: { 'x-access': at } }),
      pdf: `/api/view/${ref}/pdf${q}`,
      video: (f) => `/api/view/${ref}/video/${f}${q}`,
    };
  }
}

async function start() {
  setup();
  const r = await src.meta();
  const body = await r.json().catch(() => ({}));
  if (r.status === 401 && body.error === 'password_required') return showGate(body.label);
  if (!r.ok) return notice(body.error || 'This link is not available.');
  open(body);
}

function notice(msg) { $('#vstage').innerHTML = `<p class="notice">${esc(msg)}</p>`; }

function showGate(label, error = '') {
  $('#slideHost').innerHTML = `
    <form class="gate" id="gate">
      <div class="lock">${icon.lock}</div>
      <h2>This document is private</h2>
      <p>Enter the password to view${label ? ` <b>${esc(label)}</b>` : ''}.</p>
      <div class="field"><input type="password" id="pw" placeholder="Password" autocomplete="current-password" required autofocus></div>
      ${error ? `<div class="err">${esc(error)}</div>` : ''}
      <button class="btn primary" type="submit">View document</button>
    </form>`;
  $('#gate').onsubmit = async (e) => {
    e.preventDefault();
    const r = await fetch(`/api/view/${ref}/unlock`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: $('#pw').value }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return showGate(label, body.error || 'Something went wrong');
    sessionStorage.setItem(ACCESS_KEY, body.access);
    start();
  };
}

let pages = [], overlays = [], slides = [], pdf = null, docInfo = null;

async function open(doc) {
  $('#docName').textContent = doc.name + (isPreview ? ' — preview' : '');
  document.title = doc.name;
  overlays = doc.overlays;
  $('#slideHost').innerHTML = '<p class="notice">Loading…</p>';
  docInfo = doc;
  pdf = await loadPdf(src.pdf);
  $('#downloadBtn').innerHTML = `${icon.download}Download PDF`;
  $('#downloadBtn').classList.remove('hidden');
  for (let i = 1; i <= pdf.numPages; i++) pages.push(await pdf.getPage(i));
  build();
  const fromHash = parseInt(location.hash.slice(1), 10);
  if (fromHash > 1 && fromHash <= pages.length) slides[fromHash - 1].el.scrollIntoView({ block: 'start' });
  updateCounter();
}

// All slides are stacked vertically; scroll with mouse wheel, touchpad, keyboard or touch.
// Each slide is drawn (and its videos created) only when it comes near the screen.
function slideWidth(aspect) {
  const availW = Math.min(document.documentElement.clientWidth - 32, 1400);
  const availH = window.innerHeight - 56 - 32; // minus top bar and spacing
  return Math.min(availW, availH * aspect);    // each slide fits on screen
}

function build() {
  const host = $('#slideHost');
  host.innerHTML = '';
  slides = pages.map((page, i) => {
    const aspect = pageAspect(page);
    const el = document.createElement('div');
    el.className = 'slide';
    el.dataset.n = i + 1;
    el.innerHTML = '<canvas></canvas><div class="layer"></div>';
    host.append(el);
    return { page, aspect, el, players: null };
  });
  sizeSlides();
  nearObserver.disconnect(); visibleObserver.disconnect();
  slides.forEach((s) => { nearObserver.observe(s.el); visibleObserver.observe(s.el); });
}

function sizeSlides() {
  for (const s of slides) {
    s.w = slideWidth(s.aspect);
    s.el.style.width = `${s.w}px`;
    s.el.style.height = `${s.w / s.aspect}px`;
    if (s.players) renderPage(s.page, s.el.querySelector('canvas'), s.w); // re-render sharp at new size
  }
}

function activate(s) {
  if (s.players) return;
  const layer = s.el.querySelector('.layer');
  const n = +s.el.dataset.n;
  s.players = overlays.filter((o) => o.page === n).map((ov) => {
    const box = document.createElement('div');
    box.className = 'ov';
    placeBox(box, ov);
    layer.append(box);
    return createPlayer(box, src.video(ov.file), ov.mime);
  });
  renderPage(s.page, s.el.querySelector('canvas'), s.w);
}
const bySlide = (el) => slides[+el.dataset.n - 1];

// Draw slides shortly before they scroll into view
const nearObserver = new IntersectionObserver((entries) => {
  entries.forEach((e) => e.isIntersecting && activate(bySlide(e.target)));
}, { rootMargin: '100% 0px' });
// Pause videos once their slide has scrolled off screen
const visibleObserver = new IntersectionObserver((entries) => {
  entries.forEach((e) => !e.isIntersecting && bySlide(e.target).players?.forEach((p) => p.pause()));
});

// Page counter: the slide closest to the middle of the screen
let ticking = false;
function updateCounter() {
  ticking = false;
  if (!slides.length) return;
  const mid = window.innerHeight / 2;
  let best = slides[0], bestDist = Infinity;
  for (const s of slides) {
    const r = s.el.getBoundingClientRect();
    const d = r.top <= mid && r.bottom >= mid ? 0 : Math.min(Math.abs(r.top - mid), Math.abs(r.bottom - mid));
    if (d < bestDist) { best = s; bestDist = d; }
  }
  const n = best.el.dataset.n;
  $('#count').textContent = `${n} / ${slides.length}`;
  if (location.hash !== `#${n}`) history.replaceState(null, '', `#${n}`);
}
window.addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(updateCounter); } }, { passive: true });

let rt;
window.addEventListener('resize', () => {
  if (document.fullscreenElement || document.webkitFullscreenElement) return; // don't resize while a video is fullscreen
  clearTimeout(rt);
  rt = setTimeout(() => {
    if (!slides.length) return;
    const current = +location.hash.slice(1) || 1;
    sizeSlides();
    slides[current - 1]?.el.scrollIntoView({ block: 'start' });
  }, 200);
});

// Download a PDF whose video spots open this document's online player
$('#downloadBtn').onclick = () => withDownloadButton($('#downloadBtn'), async (progress) => {
  const origin = await siteOrigin();
  const base = isPreview ? (linkForDownload(docInfo.links) && origin + linkForDownload(docInfo.links).url)
    : origin + location.pathname;
  const bytes = await buildInteractivePdf({
    pdf, overlays, videoUrl: src.video, onProgress: progress, linkFor: (n) => (base ? `${base}#${n}` : null),
  });
  saveFile(bytes, pdfFileName(docInfo.name));
  toast('PDF downloaded');
});

start().catch((e) => notice(e.message));
