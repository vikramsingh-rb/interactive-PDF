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
fs.mkdirSync(FILES, { recursive: true });

if (!fs.existsSync(SECRET_FILE)) fs.writeFileSync(SECRET_FILE, crypto.randomBytes(32).toString('hex'));
const SECRET = fs.readFileSync(SECRET_FILE, 'utf8');

// ---------- tiny JSON "database" ----------
let db = fs.existsSync(DB_FILE) ? JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) : { docs: {}, links: {} };
const save = () => fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
const id = (n = 9) => crypto.randomBytes(n).toString('base64url');

const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  ({ salt, hash: crypto.scryptSync(pw, salt, 32).toString('hex') });
const checkPw = (pw, { salt, hash }) =>
  crypto.timingSafeEqual(Buffer.from(hash, 'hex'), crypto.scryptSync(pw, salt, 32));
const accessToken = (linkToken) => crypto.createHmac('sha256', SECRET).update('view:' + linkToken).digest('base64url');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/pdfjs', express.static(path.join(__dirname, 'node_modules/pdfjs-dist/build')));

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
  if (!doc || key !== doc.editKey) return res.status(404).json({ error: 'Document not found' });
  req.doc = doc;
  next();
}
const publicDoc = (doc) => ({ id: doc.id, name: doc.name, createdAt: doc.createdAt, overlays: doc.overlays });
const linkInfo = (l) => ({ token: l.token, type: l.type, label: l.label, createdAt: l.createdAt, url: `/v/${l.token}` });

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

app.get('/api/docs/:id/pdf', editor, (req, res) => res.sendFile(path.join(FILES, req.doc.id, 'document.pdf')));
app.get('/api/docs/:id/video/:file', editor, (req, res) => sendVideo(req.doc, req.params.file, res));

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
app.get('/api/view/:token', viewer, (req, res) => res.json({ ...publicDoc(req.doc), label: req.link.label }));
app.get('/api/view/:token/pdf', viewer, (req, res) => res.sendFile(path.join(FILES, req.doc.id, 'document.pdf')));
app.get('/api/view/:token/video/:file', viewer, (req, res) => sendVideo(req.doc, req.params.file, res));

function sendVideo(doc, file, res) {
  if (!doc.overlays.some((o) => o.file === file)) return res.status(404).end();
  res.sendFile(path.join(FILES, doc.id, file)); // supports Range requests for seeking
}

app.use((err, req, res, next) => {
  res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 500).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File is too large.' : err.message });
});

app.listen(PORT, () => console.log(`Interactive PDF running at http://localhost:${PORT}`));
