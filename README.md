# Interactive PDF

Upload a PDF, replace any image on a slide with a playable video, and share it with a public or password-protected link.

## Run it

```bash
npm install
npm start
```

Then open http://localhost:3000

## How it works

1. **Upload** a PDF on the home page.
2. Each page becomes a **slide** (thumbnails on the left).
3. **Hover/click an image** on a slide → **Replace with video**. If an image isn't detected (e.g. a flattened PDF), use **Draw video area**.
4. Pick an **MP4 or WebM**. The video takes exactly the image's position and size (cropped to fill).
5. Viewers get a custom player: play/pause, seekable progress bar, speed (1x / 1.2x / 1.5x / 2x), full screen, and a circular countdown dial (top-left) showing seconds remaining.
6. **Copy share link** → the dropdown lists your links; **Manage share links** creates **Public** (anyone with the link) or **Private** (password required) links.

7. **Download PDF** (editor, shared view, or the home page card) creates a PDF anyone can open. Each video spot shows a frame of the video with a ▶ button and its length; clicking it opens that slide in the online player. Video can't play inside the PDF file itself in most readers (Chrome, Safari, Preview, phones), so the play spot links to the hosted player.
8. The **home page** lists every PDF on the server when you run the app on your own computer (other browsers only see PDFs they uploaded).

`sample.pdf` and `sample.mp4` are included for trying it out.

## Where things are

- `server.js` — Express server: uploads, share links, password check, video streaming (supports seeking).
- `public/js/editor.js` — the editor.
- `public/js/viewer.js` — the shared-link viewer and password screen.
- `public/js/player.js` — the custom video player and countdown dial.
- `public/js/slides.js` — PDF rendering and image detection (pdf.js).
- `data/` — uploaded files and `db.json` (created on first run).

## Notes

- There are no user accounts: the browser that uploads a PDF keeps its secret edit key. To edit from another browser, open `/edit/<id>#k=<editKey>`.
- To share with people outside your network, deploy this to any Node host (Render, Railway, a VPS) and keep the `data/` folder on persistent storage.

## Saved document

`data/` holds the edited document exactly as it was saved (the PDF, its 9 videos and their positions in `data/db.json`, plus its share link). Run `npm install && npm start` and it loads as it was edited. `data/secret` is not stored in git; a new one is created on first run, so viewers of private links just enter the password again.

## Publishing (so links work when your computer is off)

Everything you make is saved on your computer first. Click **Publish** (editor top bar, or the bar on the home page) to upload every PDF, video and link to GitHub; the live site (set in `site.config.json`) redeploys from GitHub in about a minute. The home page shows whether anything is still unpublished.

Share links and downloaded PDFs always point to the live site address from `site.config.json`, never to `localhost`.

## Hosting on Vercel

Vercel's servers can't save files, so the online copy is **view-only**: share links, the viewer and password-protected links work, but uploading or editing is refused with a message. To change the document, edit on your computer (`npm start`), commit the updated `data/` folder and push; Vercel redeploys automatically.

- Set an environment variable **`APP_SECRET`** (any long random text) in Vercel → Project → Settings → Environment Variables. It signs access to private links.
- PDFs and videos are sent in pieces of at most 4 MB per request, which keeps large files within Vercel's response limit.
