// Minimal PDF writer: every page is one JPEG picture placed inside a margin, over an optional background colour.
// No dependencies; used by export.js to save a page of the notebook as a PDF without the browser's print dialog.

const enc = new TextEncoder();
const num = n => (Math.round(n * 100) / 100).toString();

/** Page break positions (css px, from the top) for a tall content: each page is at most `pageH` high and
 *  ends on one of the `ends` (bottoms of blocks) when one is far enough down, so a block is not cut in two. */
export function breaks(total, pageH, ends = []) {
  const out = [0];
  const sorted = [...new Set(ends)].filter(y => y > 0 && y < total).sort((a, b) => a - b);
  while (total - out.at(-1) > pageH + 0.5) {
    const y0 = out.at(-1), limit = y0 + pageH;
    let cut = limit;
    for (const y of sorted) if (y <= limit + 0.5 && y > y0 + pageH * 0.4) cut = y;
    out.push(cut);
  }
  out.push(total);
  return out;
}

/**
 * pages: [{ jpeg: Uint8Array, pxW, pxH, x, y, w, h, sw?, sh? }]  (x, y, w, h in points from the top-left corner of the sheet;
 *          sw, sh: this sheet's own size when it is not the default one)
 * opts:  { width, height (points; A4 by default), bg: [r, g, b] 0..1 | null }
 * Returns the bytes of the PDF.
 */
export function buildPdf(pages, { width = 595.28, height = 841.89, bg = null, title = '' } = {}) {
  const chunks = [];
  let size = 0;
  const offsets = [];
  const put = d => { const b = typeof d === 'string' ? enc.encode(d) : d; chunks.push(b); size += b.length; };
  const begin = id => { offsets[id] = size; put(`${id} 0 obj\n`); };
  const n = pages.length;
  // 1 catalog, 2 pages, 3 info, then three objects per page: page, content, image
  const pageId = i => 4 + i * 3, contentId = i => 5 + i * 3, imageId = i => 6 + i * 3;
  put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  begin(1); put('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  begin(2); put(`<< /Type /Pages /Count ${n} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>\nendobj\n`);
  const safe = String(title).replace(/[^\x20-\x7e]/g, '?').replace(/[\\()]/g, '');
  begin(3); put(`<< /Title (${safe}) /Producer (Cuaderno) >>\nendobj\n`);
  pages.forEach((p, i) => {
    begin(pageId(i));
    put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(p.sw ?? width)} ${num(p.sh ?? height)}] /Resources << /XObject << /Im0 ${imageId(i)} 0 R >> >> /Contents ${contentId(i)} 0 R >>\nendobj\n`);
    const fill = bg ? `${bg.map(num).join(' ')} rg 0 0 ${num(p.sw ?? width)} ${num(p.sh ?? height)} re f\n` : '';
    const content = `${fill}q ${num(p.w)} 0 0 ${num(p.h)} ${num(p.x)} ${num((p.sh ?? height) - p.y - p.h)} cm /Im0 Do Q\n`;
    begin(contentId(i));
    put(`<< /Length ${content.length} >>\nstream\n${content}endstream\nendobj\n`);
    begin(imageId(i));
    put(`<< /Type /XObject /Subtype /Image /Width ${p.pxW} /Height ${p.pxH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`);
    put(p.jpeg);
    put('\nendstream\nendobj\n');
  });
  const total = 4 + n * 3, xref = size;
  put(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let id = 1; id < total; id++) put(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  put(`trailer\n<< /Size ${total} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}
