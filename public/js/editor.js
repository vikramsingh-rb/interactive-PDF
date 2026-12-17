import { loadPdf, renderPage, pageAspect, findImages, placeBox, saveThumbnail } from '/js/slides.js';
import { createPlayer, pauseAll } from '/js/player.js';
import { icon, esc, toast, copyText, rememberDoc, editKeyFor, uploadWithProgress, linkForDownload, withDownloadButton, siteOrigin, appStatus, isLocal, publishStatus, publish } from '/js/common.js';
import { buildInteractivePdf, saveFile, pdfFileName } from '/js/export.js';

const $ = (s) => document.querySelector(s);
document.querySelectorAll('[data-icon]').forEach((el) => (el.outerHTML = icon[el.dataset.icon]));

// ---------- load ----------
const docId = location.pathname.split('/').pop();
const hashKey = new URLSearchParams(location.hash.slice(1)).get('k');
const editKey = hashKey || editKeyFor(docId);
const H = { 'x-edit-key': editKey || '' };
const api = async (url, opts = {}) => {
  const r = await fetch(url, { ...opts, headers: { ...H, 'content-type': 'application/json', ...(opts.headers || {}) } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || 'Request failed');
  return body;
};

let doc, pdf, pages = [], current = 1, drawMode = false, players = [];
const imageCache = new Map();


const videoUrl = (ov) => `/api/docs/${docId}/video/${ov.file}?k=${encodeURIComponent(editKey)}`;
const overlaysOn = (n) => doc.overlays.filter((o) => o.page === n);

// ---------- slide rail ----------
async function buildRail() {
  const rail = $('#rail');
  rail.innerHTML = pages.map((_, i) => `
    <div class="thumb" data-n="${i + 1}"><span class="n">${i + 1}</span>
      <div class="t"><canvas></canvas><span class="badge hidden">${icon.video}<i></i></span></div></div>`).join('');
  rail.onclick = (e) => { const t = e.target.closest('.thumb'); if (t) show(+t.dataset.n); };
  updateBadges();
  for (let i = 0; i < pages.length; i++) await renderPage(pages[i], rail.children[i].querySelector('canvas'), 150);
}
function updateBadges() {
  document.querySelectorAll('.thumb').forEach((t) => {
    const n = overlaysOn(+t.dataset.n).length;
    const b = t.querySelector('.badge');
    b.classList.toggle('hidden', !n);
    b.querySelector('i').textContent = n;
    t.classList.toggle('on', +t.dataset.n === current);
  });
}

// ---------- main slide ----------
async function show(n) {
  current = n;
  updateBadges();
  document.querySelector('.thumb.on')?.scrollIntoView({ block: 'nearest' });
  players.forEach((p) => p.destroy());
  players = [];

  const page = pages[n - 1];
  const stage = $('#stage');
  const aspect = pageAspect(page);
  const maxW = stage.clientWidth - 64, maxH = stage.clientHeight - 110;
  const w = Math.max(280, Math.min(maxW, maxH * aspect));
  const host = $('#slideHost');
  host.innerHTML = `<div class="slide" style="width:${w}px;height:${w / aspect}px"><canvas></canvas><div class="layer"></div></div>`;
  const slide = host.firstElementChild;
  slide.classList.toggle('drawing', drawMode);
  await renderPage(page, slide.querySelector('canvas'), w);
  if (current !== n) return;
  if (!imageCache.has(n)) imageCache.set(n, await findImages(page).catch(() => []));
  drawLayer(slide.querySelector('.layer'), n);
}

const sameBox = (a, b) => Math.abs(a.x - b.x) < 0.002 && Math.abs(a.y - b.y) < 0.002 && Math.abs(a.w - b.w) < 0.002 && Math.abs(a.h - b.h) < 0.002;

function drawLayer(layer, n) {
  players.forEach((p) => p.destroy());
  players = [];
  layer.innerHTML = '';
  const ovs = overlaysOn(n);
  const imgs = imageCache.get(n).filter((b) => !ovs.some((o) => sameBox(o, b)));
  $('#hint').textContent = imgs.length || ovs.length
    ? 'Click an image on the slide to replace it with a video'
    : 'No images found on this slide — draw a video area instead';

  for (const box of imgs) {
    const el = document.createElement('div');
    el.className = 'hot';
    placeBox(el, box);
    el.innerHTML = `<button class="hot-cta">${icon.video}Replace with video</button>`;
    el.onclick = (e) => {
      e.stopPropagation();
      if (e.target.closest('.hot-cta')) return pickVideo(box, el);
      layer.querySelectorAll('.hot.sel').forEach((h) => h !== el && h.classList.remove('sel'));
      el.classList.toggle('sel');
    };
    layer.append(el);
  }
  for (const ov of ovs) {
    const el = document.createElement('div');
    el.className = 'ov';
    placeBox(el, ov);
    const ph = document.createElement('div');
    el.append(ph);
    el.insertAdjacentHTML('beforeend', '<div class="ov-tools"><button class="rep">Replace</button><button class="del">Remove</button></div>');
    el.querySelector('.rep').onclick = () => pickVideo(ov, el);
    el.querySelector('.del').onclick = async () => {
      await api(`/api/docs/${docId}/overlays/${ov.id}`, { method: 'DELETE' });
      doc.overlays = doc.overlays.filter((o) => o.id !== ov.id);
      drawLayer(layer, n); updateBadges(); toast('Video removed');
      document.dispatchEvent(new Event('ipdf:changed'));
    };
    layer.append(el);
    players.push(createPlayer(ph, videoUrl(ov), ov.mime));
  }
  layer.onclick = () => layer.querySelectorAll('.hot.sel').forEach((h) => h.classList.remove('sel'));
  enableDrawing(layer);
}

// ---------- replace with video ----------
let pending = null;
function pickVideo(box, el, temporary = false) {
  pending = { box, el };
  const input = $('#videoInput');
  input.value = '';
  input.oncancel = () => temporary && el.remove(); // drawn box disappears if no video is chosen
  input.click();
}
$('#videoInput').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file || !pending) return;
  if (!/\.(mp4|webm)$/i.test(file.name)) return toast('Please choose an MP4 or WebM video');
  const { box, el } = pending;
  const page = current;
  const cover = document.createElement('div');
  cover.className = 'uploading';
  cover.innerHTML = `<div>Uploading video…<div class="progress"><div></div></div></div>`;
  el.append(cover);
  const form = new FormData();
  Object.entries({ page, x: box.x, y: box.y, w: box.w, h: box.h }).forEach(([k, v]) => form.append(k, v));
  form.append('video', file);
  try {
    pauseAll();
    const ov = await uploadWithProgress(`/api/docs/${docId}/overlays`, form, H,
      (p) => (cover.querySelector('.progress div').style.width = `${p * 100}%`));
    doc.overlays = doc.overlays.filter((o) => !(o.page === ov.page && sameBox(o, ov)));
    doc.overlays.push(ov);
    toast('Video added');
    document.dispatchEvent(new Event('ipdf:changed'));
  } catch (err) { toast(err.message); }
  if (current === page) drawLayer(document.querySelector('.slide .layer'), page);
  updateBadges();
};

// ---------- draw a custom video area (for PDFs where images can't be detected) ----------
$('#drawBtn').onclick = () => {
  drawMode = !drawMode;
  $('#drawBtn').classList.toggle('on', drawMode);
  document.querySelector('.slide')?.classList.toggle('drawing', drawMode);
  if (drawMode) toast('Drag on the slide to mark where the video goes');
};
function enableDrawing(layer) {
  layer.onpointerdown = (e) => {
    if (!drawMode || e.target !== layer) return;
    const r = layer.getBoundingClientRect();
    const sx = (e.clientX - r.left) / r.width, sy = (e.clientY - r.top) / r.height;
    const boxEl = document.createElement('div');
    boxEl.className = 'draw-box';
    layer.append(boxEl);
    layer.setPointerCapture(e.pointerId);
    let box;
    layer.onpointermove = (ev) => {
      const x = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), y = Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height));
      box = { x: Math.min(sx, x), y: Math.min(sy, y), w: Math.abs(x - sx), h: Math.abs(y - sy) };
      placeBox(boxEl, box);
    };
    layer.onpointerup = () => {
      layer.onpointermove = layer.onpointerup = null;
      if (!box || box.w < 0.03 || box.h < 0.03) return boxEl.remove();
      drawMode = false;
      $('#drawBtn').classList.remove('on');
      layer.parentElement.classList.remove('drawing');
      boxEl.className = 'ov';
      pickVideo(box, boxEl, true);
    };
  };
}

// ---------- navigation ----------
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, .vp') || !$('#linksModal').classList.contains('hidden')) return;
  if ((e.key === 'ArrowDown' || e.key === 'ArrowRight') && current < pages.length) show(current + 1);
  if ((e.key === 'ArrowUp' || e.key === 'ArrowLeft') && current > 1) show(current - 1);
});
let resizeT;
window.addEventListener('resize', () => {
  if (document.fullscreenElement || document.webkitFullscreenElement) return;
  clearTimeout(resizeT); resizeT = setTimeout(() => pages.length && show(current), 200); });

$('#previewBtn').onclick = () => window.open(`/preview/${docId}`, '_blank');

// ---------- download PDF ----------
$('#downloadBtn').onclick = () => {
  if (!pdf) return;
  const link = linkForDownload(doc.links);
  if (doc.overlays.length && !link) {
    toast('Create a share link first: the videos in the PDF open through it');
    return openModal();
  }
  withDownloadButton($('#downloadBtn'), async (progress) => {
    const origin = await siteOrigin();
    const bytes = await buildInteractivePdf({
      pdf, overlays: doc.overlays, videoUrl, onProgress: progress,
      linkFor: (n) => `${origin}${link.url}#${n}`,
    });
    saveFile(bytes, pdfFileName(doc.name));
    toast('PDF downloaded');
  });
};

// ---------- share links ----------
const fullUrl = async (l) => (await siteOrigin()) + l.url;
const sorted = () => [...doc.links].sort((a, b) => b.createdAt - a.createdAt);
async function copyLink(l) {
  await copyText(await fullUrl(l));
  const note = isLocal() && unpublishedCount ? '. Click Publish so it works for others' : '';
  toast((l.type === 'private' ? 'Private link copied — share the password separately' : 'Link copied') + note);
}

$('#copyBtn').onclick = () => {
  const latest = sorted()[0];
  latest ? copyLink(latest) : openModal();
};
$('#chevBtn').onclick = (e) => {
  e.stopPropagation();
  const menu = $('#shareMenu');
  const links = sorted();
  menu.innerHTML = (links.length ? links.map((l) => `
      <button class="item" data-t="${l.token}">
        ${l.type === 'private' ? icon.lock : icon.globe}
        <span class="grow">${l.type === 'private' ? 'To: ' : ''}${esc(l.label)}</span>${icon.copy}</button>`).join('')
    : '<div class="empty">No share links yet</div>')
    + `<div class="sep"></div><button class="item" data-manage>${icon.sliders}<span class="grow">Manage share links</span></button>`;
  menu.classList.toggle('hidden');
};
$('#shareMenu').onclick = (e) => {
  const item = e.target.closest('.item');
  if (!item) return;
  $('#shareMenu').classList.add('hidden');
  if ('manage' in item.dataset) return openModal();
  copyLink(doc.links.find((l) => l.token === item.dataset.t));
};
document.addEventListener('click', (e) => { if (!e.target.closest('.split')) $('#shareMenu').classList.add('hidden'); });

function openModal() {
  renderLinks();
  $('#linksModal').classList.remove('hidden');
  $('#lLabel').focus();
}
const closeModal = () => $('#linksModal').classList.add('hidden');
$('#mClose').onclick = closeModal;
$('#linksModal').onclick = (e) => { if (e.target.id === 'linksModal') closeModal(); };
document.addEventListener('keydown', (e) => e.key === 'Escape' && closeModal());

$('#linkForm').onchange = () => {
  const priv = $('#linkForm').type.value === 'private';
  $('#pwField').classList.toggle('hidden', !priv);
};
$('#linkForm').onsubmit = async (e) => {
  e.preventDefault();
  const type = e.target.type.value;
  $('#lErr').classList.add('hidden');
  try {
    const link = await api(`/api/docs/${docId}/links`, {
      method: 'POST', body: JSON.stringify({ type, label: $('#lLabel').value, password: $('#lPw').value }),
    });
    doc.links.push(link);
    e.target.reset();
    $('#pwField').classList.add('hidden');
    renderLinks();
    copyLink(link);
    document.dispatchEvent(new Event('ipdf:changed'));
  } catch (err) { $('#lErr').textContent = err.message; $('#lErr').classList.remove('hidden'); }
};

function renderLinks() {
  const links = sorted();
  $('#linkList').innerHTML = links.length ? links.map((l) => `
    <div class="link-row" data-t="${l.token}">
      <div class="meta"><b>${esc(l.label)}</b>
        <span class="tag ${l.type}">${l.type === 'private' ? icon.lock + 'Private · password' : icon.globe + 'Public'}</span>
        <span>${new Date(l.createdAt).toLocaleDateString()}</span></div>
      <button class="icon-btn" data-a="open" title="Open">${icon.ext}</button>
      <button class="icon-btn" data-a="copy" title="Copy link">${icon.copy}</button>
      <button class="icon-btn" data-a="del" title="Delete link">${icon.trash}</button>
    </div>`).join('') : '<p style="color:var(--muted);margin:0">No links yet. Create one above.</p>';
}
$('#linkList').onclick = async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const l = doc.links.find((x) => x.token === b.closest('.link-row').dataset.t);
  if (b.dataset.a === 'copy') copyLink(l);
  if (b.dataset.a === 'open') window.open(l.url, '_blank');
  if (b.dataset.a === 'del') {
    if (!confirm(`Delete "${l.label}"? People with this link will lose access.`)) return;
    await api(`/api/docs/${docId}/links/${l.token}`, { method: 'DELETE' });
    doc.links = doc.links.filter((x) => x.token !== l.token);
    renderLinks();
    toast('Link deleted');
    document.dispatchEvent(new Event('ipdf:changed'));
  }
};

// ---------- start ----------
async function init() {
  try {
    doc = await api(`/api/docs/${docId}`);
    if (hashKey) { rememberDoc({ id: docId, editKey, name: doc.name, createdAt: doc.createdAt }); history.replaceState(null, '', location.pathname); }
    $('#docName').textContent = doc.name;
    document.title = `${doc.name} · Interactive PDF`;
    pdf = await loadPdf(`/api/docs/${docId}/pdf?k=${encodeURIComponent(editKey)}`);
    for (let i = 1; i <= pdf.numPages; i++) pages.push(await pdf.getPage(i));
    buildRail();
    show(1);
    if (!doc.hasThumb || doc.pages !== pdf.numPages) saveThumbnail(pdf, docId, H).catch(() => {});
  } catch (e) {
    $('#docName').textContent = '';
    $('#slideHost').innerHTML = `<p style="color:var(--muted)">${esc(e.message)}. You can only edit documents uploaded from this browser.</p>`;
  }
}
init();

// ---------- publish (on the computer running the app) ----------
let unpublishedCount = 0;
async function refreshPublish() {
  if (!(await appStatus()).owner) return;
  const btn = $('#publishBtn');
  btn.classList.remove('hidden');
  const st = await publishStatus().catch(() => null);
  unpublishedCount = st ? st.changedFiles + st.unpushedCommits : 0;
  btn.classList.toggle('attention', unpublishedCount > 0);
  btn.title = unpublishedCount ? 'You have changes that are not online yet: click to publish them' : 'Everything is published';
}
$('#publishBtn').onclick = async () => {
  const btn = $('#publishBtn');
  if (btn.disabled) return;
  btn.disabled = true;
  btn.innerHTML = `${icon.upload}Publishing…`;
  try { await publish(); toast('Published. Your live site updates in about a minute'); }
  catch (e) { toast(e.message); }
  btn.innerHTML = `${icon.upload}Publish`;
  btn.disabled = false;
  refreshPublish();
};
refreshPublish();
// re-check after anything that changes saved data
for (const ev of ['ipdf:changed']) document.addEventListener(ev, () => setTimeout(refreshPublish, 300));
