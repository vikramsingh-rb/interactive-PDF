// Interactive PDF — upload a PDF, replace images with videos, share by link.
// Storage: data/db.json + data/files/<docId>/...  (no external database needed)
const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DATA = path.join(__dirname, 'data');
const FILES = path.join(DATA, 'files');
const DB_FILE = path.join(DATA, 'db.json');
const SECRET_FILE = path.join(DATA, 'secret');
// Hosts like Vercel have a read-only disk: the app then runs as a view-only copy of what is in data/.
let READ_ONLY = false;
try {
  fs.mkdirSync(FILES, { recursive: true });
  fs.accessSync(DATA, fs.constants.W_OK);
  fs.writeFileSync(path.join(DATA, '.write-test'), '');
  fs.rmSync(path.join(DATA, '.write-test'));
} catch { READ_ONLY = true; }

// ---------- tiny JSON "database" ----------
let db = fs.existsSync(DB_FILE) ? JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) : { docs: {}, links: {} };

// Secret used to sign private-link access. Set APP_SECRET on your host; otherwise it is kept in data/secret,
// or (read-only host without APP_SECRET) derived from the saved data so every server instance agrees.
function loadSecret() {
  if (process.env.APP_SECRET) return process.env.APP_SECRET;
  if (fs.existsSync(SECRET_FILE)) return fs.readFileSync(SECRET_FILE, 'utf8');
  if (!READ_ONLY) {
    const s = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SECRET_FILE, s);
    return s;
  }
  console.warn('APP_SECRET is not set: private links use a fallback secret. Set APP_SECRET in your host settings.');
  return crypto.createHash('sha256').update('ipdf-fallback:' + Object.values(db.docs).map((d) => d.editKey).join(',')).digest('hex');
}
const SECRET = loadSecret();
const save = () => fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
const id = (n = 9) => crypto.randomBytes(n).toString('base64url');

const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  ({ salt, hash: crypto.scryptSync(pw, salt, 32).toString('hex') });
const checkPw = (pw, { salt, hash }) =>
  crypto.timingSafeEqual(Buffer.from(hash, 'hex'), crypto.scryptSync(pw, salt, 32));
const accessToken = (linkToken) => crypto.createHmac('sha256', SECRET).update('view:' + linkToken).digest('base64url');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public'))); // includes /pdfjs (copied from pdfjs-dist)

// "Owner" = someone using the app on the computer it runs on (and the disk is writable).
// The owner sees and can edit every document; everyone else needs a document's edit key or a share link.
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const isOwner = (req) => !READ_ONLY && LOOPBACK.has(req.socket.remoteAddress) && !req.get('x-forwarded-for');

// Address of the live (hosted) site. Every share link and downloaded-PDF link uses it, so links
// never point at "localhost" (which only works on the computer running the app).
let PUBLIC_URL = process.env.PUBLIC_URL || '';
try { PUBLIC_URL ||= JSON.parse(fs.readFileSync(path.join(__dirname, 'site.config.json'), 'utf8')).publicUrl || ''; } catch {}
PUBLIC_URL = PUBLIC_URL.replace(/\/+$/, '');

app.get('/api/status', (req, res) => res.json({ readOnly: READ_ONLY, owner: isOwner(req), publicUrl: PUBLIC_URL }));

// ---------- publish: put every PDF, video and link on GitHub (the live site redeploys from it) ----------
const { execFile } = require('child_process');
const git = (args) => new Promise((resolve, reject) => execFile('git', args, {
  cwd: __dirname, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout: 10 * 60 * 1000, maxBuffer: 10 * 1024 * 1024,
}, (err, stdout, stderr) => (err ? reject(new Error((stderr || stdout || err.message).trim())) : resolve(stdout.trim()))));
const unpublished = async () => {
  const changed = (await git(['status', '--porcelain', '--', 'data'])).split('\n').filter(Boolean).length;
  await git(['fetch', '-q', 'origin']).catch(() => {});
  const ahead = parseInt(await git(['rev-list', '--count', '@{u}..HEAD']).catch(() => '0'), 10) || 0;
  return { changedFiles: changed, unpushedCommits: ahead };
};
app.get('/api/publish', async (req, res) => {
  if (!isOwner(req)) return res.status(403).json({ error: 'Only available on the computer running the app.' });
  try { res.json(await unpublished()); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/publish', async (req, res) => {
  if (!isOwner(req)) return res.status(403).json({ error: 'Only available on the computer running the app.' });
  try {
    await git(['add', '--', 'data']);
    const staged = await git(['diff', '--cached', '--name-only']);
    if (staged) await git(['commit', '-m', `Update PDFs and videos (${new Date().toISOString().slice(0, 16).replace('T', ' ')})`]);
    await git(['push', 'origin', 'HEAD']);
    res.json({ ok: true, ...(await unpublished()) });
  } catch (e) {
    res.status(500).json({ error: /could not read Username|Authentication failed|403|denied/i.test(e.message)
      ? 'GitHub refused the upload: sign in to GitHub on this Mac (run "git push origin main" in Terminal once), then try again.'
      : `Publishing failed: ${e.message.split('\n').slice(-2).join(' ')}` });
  }
});
// On a read-only host, refuse changes with a clear message (viewing and password unlock still work).
app.use('/api', (req, res, next) => {
  if (READ_ONLY && req.method !== 'GET' && !req.path.endsWith('/unlock'))
    return res.status(503).json({ error: 'This online copy is view-only. Edit on your computer (npm start), then push to GitHub to update it.' });
  next();
});

// ---------- uploads ----------
const upload = (field, exts, maxMb) => multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(FILES, req.params.id || (req.newDocId = id()));
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, field === 'pdf' ? 'document.pdf' : `video-${id(6)}${ext}`);
    },
  }),
  limits: { fileSize: maxMb * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, exts.includes(path.extname(file.originalname).toLowerCase())),
}).single(field);

// Editor access: every document has a secret edit key (kept in the creator's browser).
function editor(req, res, next) {
  const doc = db.docs[req.params.id];
  const key = req.get('x-edit-key') || req.query.k;
  if (!doc || (key !== doc.editKey && !isOwner(req))) return res.status(404).json({ error: 'Document not found' });
  req.doc = doc;
  next();
}
const publicDoc = (doc) => ({ id: doc.id, name: doc.name, createdAt: doc.createdAt, overlays: doc.overlays, pages: doc.pages || null, hasThumb: !!doc.hasThumb });
const linkInfo = (l) => ({ token: l.token, type: l.type, label: l.label, createdAt: l.createdAt, url: `/v/${l.token}` });

// All documents, newest first (owner only)
app.get('/api/docs', (req, res) => {
  if (!isOwner(req)) return res.status(403).json({ error: 'Only available on the computer running the app.' });
  const docs = Object.values(db.docs).sort((a, b) => b.createdAt - a.createdAt).map((d) => ({
    ...publicDoc(d), editKey: d.editKey,
    links: Object.values(db.links).filter((l) => l.docId === d.id).sort((a, b) => b.createdAt - a.createdAt).map(linkInfo),
  }));
  res.json(docs);
});

app.post('/api/docs', upload('pdf', ['.pdf'], 100), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Please choose a PDF file.' });
  const doc = {
    id: req.newDocId, editKey: id(18), name: req.file.originalname.replace(/\.pdf$/i, ''),
    createdAt: Date.now(), overlays: [],
  };
  db.docs[doc.id] = doc;
  save();
  res.json({ id: doc.id, editKey: doc.editKey });
});

app.get('/api/docs/:id', editor, (req, res) => {
  const links = Object.values(db.links).filter((l) => l.docId === req.doc.id).map(linkInfo);
  res.json({ ...publicDoc(req.doc), links });
});

app.get('/api/docs/:id/pdf', editor, (req, res) => sendChunk(req, res, path.join(FILES, req.doc.id, 'document.pdf'), 'application/pdf'));
app.get('/api/docs/:id/video/:file', editor, (req, res) => sendVideo(req, res, req.doc, req.params.file));

// Small preview image of slide 1 for the home page (made in the browser, stored next to the PDF)
app.get('/api/docs/:id/thumb', editor, (req, res) => {
  if (!req.doc.hasThumb) return res.status(404).end();
  res.sendFile(path.join(FILES, req.doc.id, 'thumb.jpg'));
});
app.post('/api/docs/:id/thumb', editor, express.raw({ type: 'image/jpeg', limit: '2mb' }), (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'No image' });
  fs.writeFileSync(path.join(FILES, req.doc.id, 'thumb.jpg'), req.body);
  req.doc.hasThumb = true;
  const pages = parseInt(req.query.pages, 10);
  if (pages > 0) req.doc.pages = pages;
  save();
  res.json({ ok: true });
});

// Add a video over a region of a page. Region is stored as fractions (0..1) of the page size.
app.post('/api/docs/:id/overlays', editor, upload('video', ['.mp4', '.webm'], 500), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Please choose an MP4 or WebM video.' });
  const num = (v) => Math.min(1, Math.max(0, parseFloat(v)));
  const ov = {
    id: id(6), page: parseInt(req.body.page, 10), file: req.file.filename,
    x: num(req.body.x), y: num(req.body.y), w: num(req.body.w), h: num(req.body.h),
    mime: req.file.filename.endsWith('.webm') ? 'video/webm' : 'video/mp4',
  };
  // Replacing the same image again swaps the old video out.
  const old = req.doc.overlays.find((o) => o.page === ov.page && Math.abs(o.x - ov.x) < 0.002 && Math.abs(o.y - ov.y) < 0.002
    && Math.abs(o.w - ov.w) < 0.002 && Math.abs(o.h - ov.h) < 0.002);
  if (old) removeOverlay(req.doc, old.id);
  req.doc.overlays.push(ov);
  save();
  res.json(ov);
});

function removeOverlay(doc, oid) {
  const ov = doc.overlays.find((o) => o.id === oid);
  if (!ov) return false;
  doc.overlays = doc.overlays.filter((o) => o.id !== oid);
  fs.rm(path.join(FILES, doc.id, ov.file), () => {});
  return true;
}
app.delete('/api/docs/:id/overlays/:oid', editor, (req, res) => {
  removeOverlay(req.doc, req.params.oid);
  save();
  res.json({ ok: true });
});

// ---------- share links ----------
app.post('/api/docs/:id/links', editor, (req, res) => {
  const { type, password, label } = req.body || {};
  if (!['public', 'private'].includes(type)) return res.status(400).json({ error: 'Invalid link type.' });
  if (type === 'private' && (!password || password.length < 4))
    return res.status(400).json({ error: 'Private links need a password of at least 4 characters.' });
  const link = {
    token: id(12), docId: req.doc.id, type, createdAt: Date.now(),
    label: (label || '').trim().slice(0, 80) || (type === 'public' ? 'Open-access link' : 'Private link'),
    pw: type === 'private' ? hashPw(password) : null,
  };
  db.links[link.token] = link;
  save();
  res.json(linkInfo(link));
});
app.delete('/api/docs/:id/links/:token', editor, (req, res) => {
  const l = db.links[req.params.token];
  if (l && l.docId === req.doc.id) { delete db.links[l.token]; save(); }
  res.json({ ok: true });
});

// ---------- viewer ----------
app.get('/v/:token', (req, res) => res.sendFile(path.join(__dirname, 'public', 'viewer.html')));
app.get('/preview/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'viewer.html')));
app.get('/edit/:id',(req, res) => res.sendFile(path.join(__dirname, 'public', 'editor.html')));

function viewer(req, res, next) {
  const link = db.links[req.params.token];
  const doc = link && db.docs[link.docId];
  if (!doc) return res.status(404).json({ error: 'This link does not exist or was removed.' });
  req.link = link; req.doc = doc;
  if (link.type === 'private') {
    const at = req.get('x-access') || req.query.at || '';
    const ok = at.length > 0 && crypto.timingSafeEqual(
      crypto.createHash('sha256').update(at).digest(), crypto.createHash('sha256').update(accessToken(link.token)).digest());
    if (!ok) return res.status(401).json({ error: 'password_required', label: link.label });
  }
  next();
}
app.post('/api/view/:token/unlock', (req, res) => {
  const link = db.links[req.params.token];
  if (!link) return res.status(404).json({ error: 'This link does not exist or was removed.' });
  if (link.type !== 'private') return res.json({ access: '' });
  if (!checkPw(String(req.body?.password || ''), link.pw)) return res.status(401).json({ error: 'Wrong password, try again.' });
  res.json({ access: accessToken(link.token) });
});
// View-only site (e.g. Vercel): the home page lists every document that has a share link.
// Each entry points at its share link; private ones still need their password to open.
app.get('/api/shared', (req, res) => {
  if (!READ_ONLY) return res.status(404).json({ error: 'Not available' });
  const list = [];
  for (const d of Object.values(db.docs).sort((a, b) => b.createdAt - a.createdAt)) {
    const links = Object.values(db.links).filter((l) => l.docId === d.id).sort((a, b) => b.createdAt - a.createdAt);
    const link = links.find((l) => l.type === 'public') || links[0];
    if (!link) continue; // never shared: stays hidden
    list.push({
      name: d.name, createdAt: d.createdAt, pages: d.pages || null, videos: d.overlays.length,
      link: linkInfo(link), thumb: link.type === 'public' && d.hasThumb ? `/api/view/${link.token}/thumb` : null,
    });
  }
  res.json(list);
});
app.get('/api/view/:token/thumb', viewer, (req, res) => {
  if (!req.doc.hasThumb) return res.status(404).end();
  res.sendFile(path.join(FILES, req.doc.id, 'thumb.jpg'));
});

app.get('/api/view/:token', viewer, (req, res) => res.json({ ...publicDoc(req.doc), label: req.link.label }));
app.get('/api/view/:token/pdf', viewer, (req, res) => sendChunk(req, res, path.join(FILES, req.doc.id, 'document.pdf'), 'application/pdf'));
app.get('/api/view/:token/video/:file', viewer, (req, res) => sendVideo(req, res, req.doc, req.params.file));

function sendVideo(req, res, doc, file) {
  const ov = doc.overlays.find((o) => o.file === file);
  if (!ov) return res.status(404).end();
  sendChunk(req, res, path.join(FILES, doc.id, file), ov.mime);
}

// Serves a file in pieces of at most 4 MB per request (Range requests), so it stays under
// serverless response limits (Vercel: 4.5 MB). Browsers fetch video in ranges anyway; the
// PDF is fetched in chunks by the page (see public/js/slides.js).
const CHUNK = 4 * 1024 * 1024;
function sendChunk(req, res, file, type) {
  let size;
  try { size = fs.statSync(file).size; } catch { return res.status(404).end(); }
  res.set({ 'Accept-Ranges': 'bytes', 'Content-Type': type, 'Cache-Control': 'private, max-age=3600' });
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (!m) {
    if (size <= CHUNK) { res.set('Content-Length', size); return fs.createReadStream(file).pipe(res); }
    // Too big for one response: send the first piece; the client asks for the rest by Range.
    res.status(206).set({ 'Content-Range': `bytes 0-${CHUNK - 1}/${size}`, 'Content-Length': CHUNK });
    return fs.createReadStream(file, { start: 0, end: CHUNK - 1 }).pipe(res);
  }
  let start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  let end = m[1] !== '' && m[2] !== '' ? Number(m[2]) : size - 1;
  if (start >= size || start > end) return res.status(416).set('Content-Range', `bytes */${size}`).end();
  end = Math.min(end, size - 1, start + CHUNK - 1);
  res.status(206).set({ 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file, { start, end }).pipe(res);
}

app.use((err, req, res, next) => {
  res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 500).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File is too large.' : err.message });
});

app.listen(PORT, () => console.log(`Interactive PDF running at http://localhost:${PORT}`));
