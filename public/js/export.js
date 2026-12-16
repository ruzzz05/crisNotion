// Saves the page on screen as a PDF file without the browser's print dialog (which on iPhone and iPad hides the file behind a pinch gesture).
// The page is drawn with html2canvas in slices (one per sheet, cut between blocks), the slices become JPEG sheets of a PDF (pdfwrite.js),
// and the finished file goes out through the share sheet ("Guardar en Archivos", AirDrop, Mail…), a plain link, or a download.
import { h, icon, modal } from './ui.js';
import { printTitle } from './util.js';
import { breaks, buildPdf } from './pdfwrite.js';

const WIDTH = 700;          // layout width in css px: the text comes out around 12 pt on the sheet
const SCALE = 2;            // pixels per css px of each slice (keeps one slice well inside iOS canvas limits)
const SHEET = [595.28, 841.89]; // A4 in points
const MARGIN = 40;

const rgb = c => {
  const m = /rgba?\(([^)]+)\)/.exec(c || '');
  if (!m) return null;
  const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
  return a < 0.5 ? null : [r / 255, g / 255, b / 255];
};

/** Draws the open page and returns its PDF as a Blob. `progress(done, total)` is called after each sheet. */
export async function renderPdf(title, progress = () => {}) {
  const el = document.querySelector('.scroll');
  if (!el) throw new Error('no page');
  const { default: html2canvas } = await import('../vendor/html2canvas/html2canvas-pro.esm.js');
  let info = null;
  // The drawing happens on a copy of the page laid out like a sheet: no side bar, no toolbars, light colours, fixed width.
  const prepare = doc => {
    doc.documentElement.classList.add('exporting');
    doc.documentElement.dataset.theme = 'white';
    const sc = doc.querySelector('.scroll'), r = sc.getBoundingClientRect(), win = doc.defaultView;
    const all = [...sc.querySelectorAll('.blocks > .blk')];
    const top = b => b.top - r.top, bot = b => b.bottom - r.top;
    const heads = [...sc.querySelectorAll('.page-head, .page-cover')].map(b => bot(b.getBoundingClientRect()));
    // Text blocks may be cut between two lines; every other block only at its bottom (columns put blocks side by side).
    const lines = [], solid = [], blockEnds = [];
    for (const b of all) {
      const box = b.getBoundingClientRect(), c = b.querySelector(':scope .content');
      if (!c) { solid.push(box); blockEnds.push(bot(box)); continue; }
      const rg = doc.createRange();
      rg.selectNodeContents(c);
      for (const q of rg.getClientRects()) if (q.height > 1) lines.push(q);
      blockEnds.push(bot(box));
    }
    const inside = (y, b) => y > top(b) + 1 && y < bot(b) - 1;
    const ends = [...blockEnds, ...heads, ...lines.map(q => bot(q))].filter(y => !solid.some(b => inside(y, b)) && !lines.some(q => inside(y, q)));
    info = { left: r.left + win.pageXOffset, top: r.top + win.pageYOffset, width: r.width, height: Math.max(r.height, sc.scrollHeight), ends, bg: rgb(win.getComputedStyle(sc).backgroundColor) };
  };
  const base = { useCORS: true, logging: false, backgroundColor: '#ffffff', windowWidth: 1000, windowHeight: 1400, imageTimeout: 15000, onclone: prepare };
  await html2canvas(el, { ...base, scale: 0.05 }); // a tiny first pass only measures the laid-out copy
  if (!info || !info.width) throw new Error('no layout');
  const pt = (SHEET[0] - 2 * MARGIN) / info.width;               // points per css px
  const cuts = breaks(info.height, (SHEET[1] - 2 * MARGIN) / pt, info.ends);
  const pages = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const y0 = cuts[i], y1 = cuts[i + 1];
    const canvas = await html2canvas(el, { ...base, scale: SCALE, x: info.left, y: info.top + y0, width: info.width, height: y1 - y0 });
    const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.92));
    pages.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), pxW: canvas.width, pxH: canvas.height, x: MARGIN, y: MARGIN, w: info.width * pt, h: (y1 - y0) * pt });
    canvas.width = canvas.height = 0; // lets the browser free the picture's memory at once
    progress(i + 1, cuts.length - 1);
  }
  return new Blob([buildPdf(pages, { width: SHEET[0], height: SHEET[1], bg: info.bg, title })], { type: 'application/pdf' });
}

/** A card over the app while a PDF is being made; `set(text)` changes the second line, `close()` removes it. */
export function busyCard() {
  const el = h('div', { class: 'exp-busy', role: 'status' }, h('div', { class: 'exp-card' }, h('strong', null, 'Preparando el PDF…'), h('span', { class: 'exp-n muted' }, 'Puede tardar unos segundos')));
  document.body.append(el);
  return { set: t => { el.querySelector('.exp-n').textContent = t; }, close: () => el.remove() };
}

/** The finished file: share sheet ("Guardar en Archivos"…), download or open. It must be a tap, because the share sheet only opens from one. */
export function offerPdf(blob, name) {
  const url = URL.createObjectURL(blob);
  const canShare = !!navigator.canShare?.({ files: [new File([blob], 'a.pdf', { type: 'application/pdf' })] });
  modal('PDF listo', (body, close) => {
    const input = h('input', { type: 'text', class: 'exp-name', 'aria-label': 'Nombre del archivo', value: name.replace(/\.pdf$/i, ''), autocomplete: 'off', spellcheck: 'false' });
    // The name typed in the box (without .pdf) is what the file gets, whichever way it leaves the app.
    const fileName = () => (input.value.normalize('NFC').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Documento') + '.pdf';
    const dl = h('a', { class: 'btn' + (canShare ? '' : ' primary'), href: url, download: name }, 'Descargar');
    const open = h('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener' }, 'Abrir');
    input.addEventListener('input', () => { dl.download = fileName(); });
    body.append(
      h('label', { class: 'exp-label' }, 'Nombre del archivo', h('span', { class: 'exp-namebox' }, input, h('span', { class: 'muted' }, '.pdf'))),
      h('div', { class: 'exp-actions' },
        canShare && h('button', {
          class: 'btn primary', type: 'button', onclick: async () => {
            const f = fileName();
            try { await navigator.share({ files: [new File([blob], f, { type: 'application/pdf' })] }); close(); } catch (e) { if (e?.name !== 'AbortError') console.error(e); }
          },
        }, icon('down'), 'Compartir o guardar en Archivos'),
        dl, open));
  });
  setTimeout(() => URL.revokeObjectURL(url), 10 * 60e3);
}

/** Menu action: builds the PDF and offers to share, open or download it. */
export async function exportPdf(title) {
  const card = busyCard();
  let blob;
  try {
    blob = await renderPdf(title, (d, t) => card.set(`Hoja ${d} de ${t}`));
  } catch (e) {
    console.error(e);
    card.close();
    return modal('No se ha podido crear el PDF', body => body.append(h('p', null, 'Prueba con «Imprimir…» del menú de la página.')));
  }
  card.close();
  offerPdf(blob, printTitle(title) + '.pdf');
}
