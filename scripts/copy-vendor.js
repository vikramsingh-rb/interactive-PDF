// Copies browser builds of pdf.js and pdf-lib into public/ so any static host can serve them.
const fs = require('fs');
const files = [
  ['node_modules/pdfjs-dist/build/pdf.min.mjs', 'public/pdfjs/pdf.min.mjs'],
  ['node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'public/pdfjs/pdf.worker.min.mjs'],
  ['node_modules/pdf-lib/dist/pdf-lib.esm.min.js', 'public/vendor/pdf-lib.esm.min.js'],
];
for (const [from, to] of files) {
  fs.mkdirSync(require('path').dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}
