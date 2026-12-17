import { icon, esc, toast, copyText, myDocs, rememberDoc, uploadWithProgress, linkForDownload, withDownloadButton, siteOrigin, publishStatus, publish } from '/js/common.js';

const $ = (s) => document.querySelector(s);
$('#logo').innerHTML = icon.logo;
$('#upIcon').innerHTML = icon.upload;
$('#newBtn').innerHTML = `${icon.upload}Upload PDF`;

// ---------- upload ----------
const drop = $('#drop'), input = $('#file'), prog = $('#prog'), title = $('#dropTitle');
async function send(file) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name)) return toast('Please choose a PDF file');
  const form = new FormData();
  form.append('pdf', file);
  prog.classList.remove('hidden');
  title.textContent = `Uploading ${file.name}…`;
  try {
    const res = await uploadWithProgress('/api/docs', form, {}, (p) => (prog.firstElementChild.style.width = `${p * 100}%`));
    rememberDoc({ id: res.id, editKey: res.editKey, name: file.name.replace(/\.pdf$/i, ''), createdAt: Date.now() });
    location.href = `/edit/${res.id}`;
  } catch (e) {
    toast(e.message);
    title.textContent = 'Drop your PDF here, or click to browse';
    prog.classList.add('hidden');
  }
}
input.onchange = () => send(input.files[0]);
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); send(e.dataTransfer.files[0]); };
$('#newBtn').onclick = () => input.click();

// ---------- documents ----------
let docs = [];
const keyHeader = (d) => ({ 'x-edit-key': d.editKey || '' });

async function loadDocs() {
  const status = await fetch('/api/status').then((r) => r.json()).catch(() => ({}));
  if (status.readOnly) return loadShared();
  if (status.owner) {
    // On the computer running the app: every document on this server
    docs = await fetch('/api/docs').then((r) => r.json());
  } else {
    // Elsewhere: documents uploaded from this browser
    const mine = myDocs();
    docs = (await Promise.all(mine.map((d) => fetch(`/api/docs/${d.id}`, { headers: keyHeader(d) })
      .then((r) => (r.ok ? r.json() : null)).then((x) => x && { ...x, editKey: d.editKey }).catch(() => null)))).filter(Boolean);
  }
  if (status.owner) renderPublishBar(status.publicUrl);
  docs.forEach((d) => rememberDoc({ id: d.id, editKey: d.editKey, name: d.name, createdAt: d.createdAt }));
  render();
  makeMissingThumbs();
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
function render() {
  const has = docs.length > 0;
  $('#docs').classList.toggle('hidden', !has);
  $('#newBtn').classList.toggle('hidden', !has);
  drop.classList.toggle('compact', has);
  $('#docCount').textContent = has ? plural(docs.length, 'document') : '';
  $('#docGrid').innerHTML = docs.map((d) => {
    const link = linkForDownload(d.links);
    const meta = [d.pages && plural(d.pages, 'slide'), plural(d.overlays.length, 'video')].filter(Boolean).join(' · ');
    return `
    <article class="doc-card" data-id="${d.id}">
      <a class="doc-thumb" href="/edit/${d.id}" aria-label="Edit ${esc(d.name)}">
        ${d.hasThumb ? `<img src="/api/docs/${d.id}/thumb?k=${encodeURIComponent(d.editKey || '')}&v=${d.pages || ''}" alt="">` : `<span class="ph">${icon.video}</span>`}
        ${d.overlays.length ? `<span class="badge">${icon.video}${d.overlays.length}</span>` : ''}
      </a>
      <div class="doc-body">
        <a class="doc-title" href="/edit/${d.id}" title="${esc(d.name)}">${esc(d.name)}</a>
        <div class="doc-meta">${meta}</div>
        <div class="doc-meta">${new Date(d.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}
          ${link ? `· <span class="tag ${link.type}">${link.type === 'private' ? icon.lock + 'Private' : icon.globe + 'Shared'}</span>` : '· Not shared yet'}</div>
      </div>
      <div class="doc-actions">
        <a class="btn sm" href="/edit/${d.id}">Edit</a>
        <span class="spacer"></span>
        ${link ? `<button class="icon-btn" data-a="copy" title="Copy share link">${icon.copy}</button>
        <a class="icon-btn" href="${link.url}" target="_blank" title="Open shared view">${icon.ext}</a>` : ''}
        <button class="icon-btn" data-a="download" title="Download PDF">${icon.download}</button>
      </div>
    </article>`;
  }).join('');
}

$('#docGrid').onclick = async (e) => {
  const b = e.target.closest('button[data-a]');
  if (!b) return;
  const d = docs.find((x) => x.id === b.closest('.doc-card').dataset.id);
  const link = linkForDownload(d.links);
  if (b.dataset.a === 'copy') {
    await copyText((await siteOrigin()) + link.url);
    toast(link.type === 'private' ? 'Private link copied — share the password separately' : 'Link copied');
  }
  if (b.dataset.a === 'download') {
    if (d.overlays.length && !link) {
      toast('Create a share link first: the videos in the PDF open through it');
      return setTimeout(() => (location.href = `/edit/${d.id}`), 1200);
    }
    withDownloadButton(b, async (progress) => {
      const origin = await siteOrigin();
      const [{ loadPdf }, { buildInteractivePdf, saveFile, pdfFileName }] = await Promise.all([import('/js/slides.js'), import('/js/export.js')]);
      const k = encodeURIComponent(d.editKey || '');
      const pdf = await loadPdf(`/api/docs/${d.id}/pdf?k=${k}`);
      const bytes = await buildInteractivePdf({
        pdf, overlays: d.overlays, onProgress: progress,
        videoUrl: (f) => `/api/docs/${d.id}/video/${f}?k=${k}`,
        linkFor: (n) => `${origin}${link.url}#${n}`,
      });
      saveFile(bytes, pdfFileName(d.name));
      toast('PDF downloaded');
    });
  }
};

// Documents made before thumbnails existed: create them once, one at a time.
async function makeMissingThumbs() {
  const missing = docs.filter((d) => !d.hasThumb);
  if (!missing.length) return;
  const { loadPdf, saveThumbnail } = await import('/js/slides.js');
  for (const d of missing) {
    try {
      const pdf = await loadPdf(`/api/docs/${d.id}/pdf?k=${encodeURIComponent(d.editKey || '')}`);
      await saveThumbnail(pdf, d.id, keyHeader(d));
      Object.assign(d, { hasThumb: true, pages: pdf.numPages });
      pdf.destroy();
      render();
    } catch { /* keep the placeholder */ }
  }
}

// ---------- publish bar: are all PDFs and videos on GitHub / the live site? ----------
async function renderPublishBar(publicUrl, state) {
  const bar = $('#publishBar');
  bar.classList.remove('hidden');
  const live = publicUrl ? `<a href="${publicUrl}" target="_blank">${publicUrl.replace(/^https?:\/\//, '')}</a>` : 'your live site';
  if (!state) {
    bar.className = 'publish-bar';
    bar.innerHTML = '<span>Checking your live site…</span>';
    state = await publishStatus().catch(() => null);
    if (!state) return bar.classList.add('hidden');
  }
  const pending = state.changedFiles + state.unpushedCommits;
  bar.className = `publish-bar ${pending ? 'pending' : 'ok'}`;
  bar.innerHTML = pending
    ? `<span class="dot"></span><span><b>Not online yet:</b> you have changes that only exist on this computer. Publish to upload every PDF, video and link to GitHub and ${live} (updates in about a minute).</span>
       <button class="btn primary sm" id="publishBtn">${icon.upload}Publish</button>`
    : `<span class="dot"></span><span><b>All published.</b> Every PDF and video is on GitHub and ${live}, so links work even when this computer is off.</span>`;
  $('#publishBtn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.innerHTML = `${icon.upload}Publishing…`;
    try {
      const after = await publish();
      toast('Published. Your live site updates in about a minute');
      renderPublishBar(publicUrl, after);
    } catch (err) {
      toast(err.message);
      btn.disabled = false;
      btn.innerHTML = `${icon.upload}Try again`;
    }
  });
}

// ---------- view-only site (e.g. Vercel): list every shared PDF ----------
let shared = [];
async function loadShared() {
  drop.classList.add('hidden');
  $('#readonly').classList.remove('hidden');
  document.body.classList.add('view-only');
  $('#heroTitle').textContent = 'Interactive PDFs';
  $('#heroLead').textContent = 'Open a document to view it: videos play right inside the slides. You can also download each one as a PDF.';
  document.querySelector('.docs-head h2').textContent = 'All PDFs';
  shared = await fetch('/api/shared').then((r) => (r.ok ? r.json() : []));
  $('#docs').classList.toggle('hidden', !shared.length);
  $('#docCount').textContent = plural(shared.length, 'document');
  $('#docGrid').innerHTML = shared.map((d, i) => `
    <article class="doc-card" data-i="${i}">
      <a class="doc-thumb" href="${d.link.url}" aria-label="Open ${esc(d.name)}">
        ${d.thumb ? `<img src="${d.thumb}" alt="">` : `<span class="ph">${d.link.type === 'private' ? icon.lock : icon.video}</span>`}
        ${d.videos ? `<span class="badge">${icon.video}${d.videos}</span>` : ''}
      </a>
      <div class="doc-body">
        <a class="doc-title" href="${d.link.url}" title="${esc(d.name)}">${esc(d.name)}</a>
        <div class="doc-meta">${[d.pages && plural(d.pages, 'slide'), plural(d.videos, 'video')].filter(Boolean).join(' · ')}</div>
        <div class="doc-meta">${new Date(d.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })} ·
          <span class="tag ${d.link.type}">${d.link.type === 'private' ? icon.lock + 'Password' : icon.globe + 'Public'}</span></div>
      </div>
      <div class="doc-actions">
        <a class="btn sm" href="${d.link.url}">Open</a>
        <span class="spacer"></span>
        <button class="icon-btn" data-a="copy" title="Copy share link">${icon.copy}</button>
        ${d.link.type === 'public' ? `<button class="icon-btn" data-a="download" title="Download PDF">${icon.download}</button>` : ''}
      </div>
    </article>`).join('');
  $('#docGrid').onclick = async (e) => {
    const b = e.target.closest('button[data-a]');
    if (!b) return;
    const d = shared[+b.closest('.doc-card').dataset.i];
    if (b.dataset.a === 'copy') { await copyText((await siteOrigin()) + d.link.url); toast('Link copied'); }
    if (b.dataset.a === 'download') withDownloadButton(b, async (progress) => {
      const origin = await siteOrigin();
      const [{ loadPdf }, { buildInteractivePdf, saveFile, pdfFileName }] = await Promise.all([import('/js/slides.js'), import('/js/export.js')]);
      const api = `/api/view/${d.link.token}`;
      const info = await fetch(api).then((r) => r.json());
      const pdf = await loadPdf(`${api}/pdf`);
      const bytes = await buildInteractivePdf({
        pdf, overlays: info.overlays, onProgress: progress,
        videoUrl: (f) => `${api}/video/${f}`, linkFor: (n) => `${origin}${d.link.url}#${n}`,
      });
      saveFile(bytes, pdfFileName(d.name));
      toast('PDF downloaded');
    });
  };
}

loadDocs().catch((e) => toast(e.message));
