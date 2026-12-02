// Saves a PDF block as a new PDF with everything on it: every page of the original, the pencil and highlighter on each page,
// the pictures placed on it, and the notes in its margins. Each sheet is drawn here with pdf.js and saved as a picture (see pdfwrite.js).
import * as S from './store.js';
import { h, modal } from './ui.js';
import { printTitle, sanitize } from './util.js';
import { sideList, sidesUsed } from './model.js';
import { W, paintInk } from './drawing.js';
import { loadPdfjs, pageInkId } from './pdf.js';
import { buildPdf } from './pdfwrite.js';
import { busyCard, offerPdf } from './export.js';

const SIDE = 0.42, GAP = 0.02;   // width of a margin and the space before it, as a fraction of the page width
const SIDE_UNITS = 400;          // a margin drawing is 400 units wide (as in pdf.js)
const TARGET_PX = 1700;          // pixels across the page: about 200 dpi on A4
const MAX_PIXELS = 12e6;         // inside iOS canvas limits
const FONT = '12px -apple-system, "Helvetica Neue", Arial, sans-serif', LINE = 15, PAD = 6;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const bitmap = async id => { const b = await S.getBlob(id); return b ? createImageBitmap(b).catch(() => null) : null; };
const plain = html => new DOMParser().parseFromString(sanitize(html || '').replace(/<br\s*\/?>|<\/(div|p)>/gi, '\n'), 'text/html').body.textContent.replace(/\n+$/, '');

function wrap(ctx, text, width) {
  const out = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const next = line ? line + ' ' + word : word;
      if (line && ctx.measureText(next).width > width) { out.push(line); line = word; } else line = next;
    }
    out.push(line);
  }
  return out;
}

/** The items of one margin, measured for a column `sw` points wide: [{ item, h, lines?, bmp?, d? }]. */
async function measure(ctx, items, sw) {
  const out = [];
  for (const item of items) {
    if (item.t === 'text') {
      ctx.font = FONT;
      const lines = wrap(ctx, plain(item.html), sw - 2 * PAD);
      out.push({ item, lines, h: lines.length * LINE + 2 * PAD });
    } else if (item.t === 'image') {
      const bmp = await bitmap(item.blob), w = sw * (item.w || 100) / 100;
      if (bmp) out.push({ item, bmp, w, h: w * bmp.height / bmp.width });
    } else if (item.t === 'draw') {
      const d = await S.getDrawing(item.id), u = sw / SIDE_UNITS;
      const imgs = await Promise.all((d?.images || []).map(async m => ({ m, bmp: await bitmap(m.blob) })));
      out.push({ item, d, imgs, u, h: (item.h || 320) * u });
    }
  }
  return out;
}

/** Strokes and pictures of a stored drawing, in its own units, at the origin. */
function inkOnto(ctx, d, imgs) {
  for (const { m, bmp } of imgs) if (bmp) ctx.drawImage(bmp, m.x, m.y, m.w, m.h);
  if (d?.strokes) paintInk(ctx, d.strokes);
}

/** Draws every page and returns the PDF as a Blob. `progress(done, total)` is called after each sheet. */
export async function renderAnnotatedPdf(block, progress = () => {}) {
  const blob = await S.getBlob(block.blob);
  if (!blob) throw new Error('missing file');
  await sleep(600); // ink written a moment ago is saved after a short pause
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
  try {
    const doc = await task.promise, used = sidesUsed(block), pages = [];
    const scratch = document.createElement('canvas').getContext('2d');
    for (let n = 1; n <= doc.numPages; n++) {
      const pg = await doc.getPage(n), vp = pg.getViewport({ scale: 1 }), pw = vp.width, ph = vp.height;
      const sw = pw * SIDE, padL = used.l ? SIDE + GAP : 0, padR = used.r ? SIDE + GAP : 0;
      const left = used.l ? await measure(scratch, sideList(block, n, 'l'), sw) : [], right = used.r ? await measure(scratch, sideList(block, n, 'r'), sw) : [];
      const stack = col => col.reduce((y, c) => y + c.h + 8, 0);
      const totalW = pw * (1 + padL + padR), sheetH = Math.max(ph, stack(left), stack(right));
      const k = Math.min(TARGET_PX / pw, Math.sqrt(MAX_PIXELS / (totalW * sheetH)));
      const cv = document.createElement('canvas');
      cv.width = Math.round(totalW * k); cv.height = Math.round(sheetH * k);
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.setTransform(k, 0, 0, k, 0, 0);

      // The original page, then what was placed on it and written over it.
      const x0 = padL * pw, raster = document.createElement('canvas');
      raster.width = Math.round(pw * k); raster.height = Math.round(ph * k);
      await pg.render({ canvas: raster, viewport: pg.getViewport({ scale: k }) }).promise;
      ctx.drawImage(raster, x0, 0, pw, ph);
      raster.width = raster.height = 0;
      const ink = await S.getDrawing(pageInkId(block.id, n));
      if (ink) {
        const imgs = await Promise.all((ink.images || []).map(async m => ({ m, bmp: await bitmap(m.blob) })));
        ctx.save();
        ctx.beginPath(); ctx.rect(x0, 0, pw, ph); ctx.clip();
        ctx.translate(x0, 0); ctx.scale(pw / W, pw / W);
        inkOnto(ctx, ink, imgs);
        ctx.restore();
      }

      // Margin notes: a pale column on each side with its items stacked from the top.
      const column = (items, x) => {
        ctx.fillStyle = '#f6f6f4'; ctx.fillRect(x, 0, sw, sheetH);
        let y = 0;
        for (const c of items) {
          ctx.save();
          ctx.translate(x, y);
          if (c.lines) { ctx.fillStyle = '#37352F'; ctx.font = FONT; ctx.textBaseline = 'top'; c.lines.forEach((l, i) => ctx.fillText(l, PAD, PAD + i * LINE + 2)); }
          else if (c.bmp) ctx.drawImage(c.bmp, 0, 0, c.w, c.h);
          else if (c.d || c.imgs) { ctx.beginPath(); ctx.rect(0, 0, sw, c.h); ctx.clip(); ctx.scale(c.u, c.u); inkOnto(ctx, c.d, c.imgs); }
          ctx.restore();
          y += c.h + 8;
        }
      };
      if (used.l) column(left, 0);
      if (used.r) column(right, (padL + 1 + GAP) * pw);

      const jpeg = new Uint8Array(await (await new Promise(res => cv.toBlob(res, 'image/jpeg', 0.9))).arrayBuffer());
      pages.push({ jpeg, pxW: cv.width, pxH: cv.height, x: 0, y: 0, w: totalW, h: sheetH, sw: totalW, sh: sheetH });
      cv.width = cv.height = 0;
      pg.cleanup();
      progress(n, doc.numPages);
    }
    return new Blob([buildPdf(pages, { title: block.name || 'Documento' })], { type: 'application/pdf' });
  } finally {
    task.destroy().catch(() => {});
  }
}

/** Button action: builds the annotated PDF and offers to share, open or download it. */
export async function exportAnnotated(block) {
  const card = busyCard();
  let out;
  try {
    out = await renderAnnotatedPdf(block, (d, t) => card.set(`Hoja ${d} de ${t}`));
  } catch (e) {
    console.error(e);
    card.close();
    return modal('No se ha podido guardar el PDF', body => body.append(h('p', null, 'No se ha podido leer el PDF o falta memoria. Prueba otra vez.')));
  }
  card.close();
  offerPdf(out, printTitle((block.name || 'Documento').replace(/\.pdf$/i, '')) + ' (anotado).pdf');
}
