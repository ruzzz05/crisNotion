import test from 'node:test';
import assert from 'node:assert/strict';
import { breaks, buildPdf } from '../public/js/pdfwrite.js';

test('breaks: cuts at block ends, never leaves a tiny sheet, always covers the whole height', () => {
  assert.deepEqual(breaks(500, 1000, [200]), [0, 500]);
  assert.deepEqual(breaks(2000, 1000, [400, 900, 1500]), [0, 900, 1500, 2000]);
  assert.deepEqual(breaks(2500, 1000, []), [0, 1000, 2000, 2500]);
  assert.deepEqual(breaks(1500, 1000, [300]), [0, 1000, 1500]); // 300 is too early: it would leave a mostly empty sheet
  const c = breaks(5000, 1000, [990, 1900, 2950, 3900]);
  assert.equal(c[0], 0); assert.equal(c.at(-1), 5000);
  for (let i = 1; i < c.length; i++) assert.ok(c[i] - c[i - 1] <= 1000.5);
});

test('buildPdf: a valid structure with one picture per sheet and correct xref offsets', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const bytes = buildPdf([{ jpeg, pxW: 10, pxH: 20, x: 40, y: 40, w: 100, h: 200 }, { jpeg, pxW: 10, pxH: 20, x: 40, y: 40, w: 100, h: 200 }], { title: 'Prueba ñ' });
  const text = new TextDecoder('latin1').decode(bytes);
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.match(text, /\/Count 2/);
  assert.equal((text.match(/\/Subtype \/Image/g) || []).length, 2);
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  const start = Number(/startxref\n(\d+)/.exec(text)[1]);
  assert.ok(text.slice(start).startsWith('xref'));
  const rows = [...text.slice(start).matchAll(/(\d{10}) 00000 n /g)].map(m => Number(m[1]));
  rows.forEach((off, i) => assert.ok(text.slice(off).startsWith(`${i + 1} 0 obj`), `object ${i + 1} sits where the xref says`));
  assert.match(text, /\/Title \(Prueba \?\)/);
});
