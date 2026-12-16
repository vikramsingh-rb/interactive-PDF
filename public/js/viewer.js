import { loadPdf, renderPage, pageAspect, placeBox } from '/js/slides.js';
import { createPlayer } from '/js/player.js';
import { icon, esc, editKeyFor } from '/js/common.js';

const $ = (s) => document.querySelector(s);
$('#prev').innerHTML = icon.left;
$('#next').innerHTML = icon.right;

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

let pages = [], overlays = [], current = 1, players = [];

async function open(doc) {
  $('#docName').textContent = doc.name + (isPreview ? ' — preview' : '');
  document.title = doc.name;
  overlays = doc.overlays;
  $('#slideHost').innerHTML = '<p class="notice">Loading…</p>';
  const pdf = await loadPdf(src.pdf);
  for (let i = 1; i <= pdf.numPages; i++) pages.push(await pdf.getPage(i));
  $('#prev').classList.remove('hidden');
  $('#next').classList.remove('hidden');
  const fromHash = parseInt(location.hash.slice(1), 10);
  show(fromHash >= 1 && fromHash <= pages.length ? fromHash : 1);
}

async function show(n) {
  current = n;
  history.replaceState(null, '', `#${n}`);
  $('#count').textContent = `${n} / ${pages.length}`;
  $('#prev').disabled = n === 1;
  $('#next').disabled = n === pages.length;
  players.forEach((p) => p.destroy());
  players = [];

  const page = pages[n - 1];
  const stage = $('#vstage');
  const cs = getComputedStyle(stage);
  const maxW = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const maxH = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const aspect = pageAspect(page);
  const w = Math.min(maxW, maxH * aspect);
  $('#slideHost').innerHTML = `<div class="slide" style="width:${w}px;height:${w / aspect}px"><canvas></canvas><div class="layer"></div></div>`;
  const slide = $('#slideHost .slide');
  const layer = slide.querySelector('.layer');
  for (const ov of overlays.filter((o) => o.page === n)) {
    const el = document.createElement('div');
    el.className = 'ov';
    placeBox(el, ov);
    layer.append(el);
    players.push(createPlayer(el, src.video(ov.file), ov.mime));
  }
  await renderPage(page, slide.querySelector('canvas'), w);
}

const go = (d) => { const n = current + d; if (n >= 1 && n <= pages.length) show(n); };
$('#prev').onclick = () => go(-1);
$('#next').onclick = () => go(1);
document.addEventListener('keydown', (e) => {
  if (!pages.length || e.target.closest('input, .vp')) return;
  if (['ArrowRight', 'ArrowDown', 'PageDown'].includes(e.key)) go(1);
  if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) go(-1);
});
// Swipe between slides on phones (ignore swipes that start on a video)
let touchX = null;
$('#vstage').addEventListener('touchstart', (e) => { touchX = e.target.closest('.vp') ? null : e.touches[0].clientX; }, { passive: true });
$('#vstage').addEventListener('touchend', (e) => {
  if (touchX === null) return;
  const dx = e.changedTouches[0].clientX - touchX;
  if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
  touchX = null;
});
let rt;
window.addEventListener('resize', () => {
  if (document.fullscreenElement || document.webkitFullscreenElement) return; // don't rebuild while a video is fullscreen
  clearTimeout(rt); rt = setTimeout(() => pages.length && show(current), 200);
});

start().catch((e) => notice(e.message));
