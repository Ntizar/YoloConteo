/* tests/xlsx.cjs — xlsxSesion: estructura ZIP, partes OOXML, imagen y CRC */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function cargar(...nombres) {
  const ctx = { module: { exports: {} }, window: undefined, console, TextEncoder };
  for (const n of nombres) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'web', n), 'utf8');
    vm.runInNewContext(src, ctx, { filename: n });
  }
  return ctx.module.exports;
}

const { xlsxSesion, crc32, colLetter } = cargar('xlsx.js');

// JPEG 1×1 blanco (válido, ~700 bytes)
const JPEG = Uint8Array.from(Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPDs0NDT/wAALCAABAAEBAREA/8QAFAABAQAAAAAAAAAAAAAAAAAAAAv/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AmgAAAP/Z',
  'base64'));

// Lector ZIP (store) para verificar
function leerZip(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out = {};
  let p = 0, n = 0;
  while (p + 30 <= buf.length && dv.getUint32(p, true) === 0x04034b50) {
    const nLen = dv.getUint16(p + 26, true);
    const eLen = dv.getUint16(p + 28, true);
    const cSize = dv.getUint32(p + 18, true);
    const crc = dv.getUint32(p + 14, true);
    const nombre = new TextDecoder().decode(buf.subarray(p + 30, p + 30 + nLen));
    const datos = buf.subarray(p + 30 + nLen + eLen, p + 30 + nLen + eLen + cSize);
    out[nombre] = datos;
    p += 30 + nLen + eLen + cSize;
    n++;
  }
  // EOCD
  const eocd = dv.getUint32(buf.length - 22, true);
  assert.equal(eocd, 0x06054b50, 'EOCD');
  assert.equal(dv.getUint16(buf.length - 22 + 8, true), n, 'recuento EOCD');
  return out;
}

const HOJAS = [
  { nombre: 'Aforo', filas: [
    ['fecha', 'hora', 'tipo', 'velocidad_kmh'],
    ['2026-12-18', '12:00:01', 'Coches', 25.3],
    ['2026-12-18', '12:00:04', 'Personas', 4.1],
  ], anchos: [12, 10, 14, 14] },
  { nombre: 'Sesión', filas: [['Sesión', 'abc123'], ['Calibración', '12×20 m · 3.2 px']] },
];

const dec = b => new TextDecoder().decode(b);

test('con imagen: partes, dibujo y media', () => {
  const bytes = xlsxSesion({ hojas: HOJAS, imagen: { bytes: JPEG, anchoPx: 960, altoPx: 720 } });
  const zip = leerZip(bytes);
  const nombres = Object.keys(zip);
  for (const p of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml',
    'xl/_rels/workbook.xml.rels', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml',
    'xl/worksheets/sheet3.xml', 'xl/worksheets/_rels/sheet3.xml.rels',
    'xl/drawings/drawing1.xml', 'xl/drawings/_rels/drawing1.xml.rels',
    'xl/media/image1.jpeg', 'xl/styles.xml'])
    assert.ok(nombres.includes(p), 'falta ' + p);

  const s1 = dec(zip['xl/worksheets/sheet1.xml']);
  assert.ok(s1.includes('fecha'), 'cabecera');
  assert.ok(s1.includes('Coches'), 'fila');
  assert.ok(s1.includes('<v>25.3</v>'), 'número');

  const wb = dec(zip['xl/workbook.xml']);
  assert.ok(wb.includes('name="Aforo"') && wb.includes('name="Sesión"') && wb.includes('name="Calibración"'));

  const s3 = dec(zip['xl/worksheets/sheet3.xml']);
  assert.ok(s3.includes('<drawing r:id="rId1"/>'), 'drawing en hoja imagen');

  const dr = dec(zip['xl/drawings/drawing1.xml']);
  assert.ok(dr.includes('r:embed="rId1"'), 'blip');
  assert.ok(/<xdr:ext cx="\d+" cy="\d+"\/>/.test(dr), 'ext');

  assert.deepEqual(Array.from(zip['xl/media/image1.jpeg']), Array.from(JPEG), 'media idéntica');

  const ct = dec(zip['[Content_Types].xml']);
  assert.ok(ct.includes('Extension="jpeg"'), 'content-type jpeg');
});

test('CRC32 válido en cada archivo', () => {
  const bytes = xlsxSesion({ hojas: HOJAS, imagen: { bytes: JPEG, anchoPx: 640, altoPx: 480 } });
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 0;
  while (p + 30 <= bytes.length && dv.getUint32(p, true) === 0x04034b50) {
    const nLen = dv.getUint16(p + 26, true);
    const eLen = dv.getUint16(p + 28, true);
    const cSize = dv.getUint32(p + 18, true);
    const crc = dv.getUint32(p + 14, true);
    const datos = bytes.subarray(p + 30 + nLen + eLen, p + 30 + nLen + eLen + cSize);
    assert.equal(crc, crc32(datos), 'crc de un archivo');
    p += 30 + nLen + eLen + cSize;
  }
});

test('sin imagen: 2 hojas, sin drawing ni jpeg', () => {
  const bytes = xlsxSesion({ hojas: HOJAS, imagen: null });
  const zip = leerZip(bytes);
  const nombres = Object.keys(zip);
  assert.ok(!nombres.some(n => n.includes('drawing')), 'sin drawing');
  assert.ok(!nombres.some(n => n.includes('media')), 'sin media');
  assert.ok(!nombres.includes('xl/worksheets/sheet3.xml'));
  const ct = dec(zip['[Content_Types].xml']);
  assert.ok(!ct.includes('jpeg'));
});

test('escapes XML en celdas', () => {
  const bytes = xlsxSesion({ hojas: [{ nombre: 'T', filas: [['a & b <c> "d"']] }], imagen: null });
  const zip = leerZip(bytes);
  const s = dec(zip['xl/worksheets/sheet1.xml']);
  assert.ok(s.includes('a &amp; b &lt;c&gt; &quot;d&quot;'), 'escapes');
});

test('colLetter', () => {
  assert.equal(colLetter(0), 'A');
  assert.equal(colLetter(25), 'Z');
  assert.equal(colLetter(26), 'AA');
});

test('crc32 de muestra conocida', () => {
  // "123456789" → 0xCBF43926
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
});

test('imagen grande se escala a ≤640 px de ancho', () => {
  const bytes = xlsxSesion({ hojas: HOJAS, imagen: { bytes: JPEG, anchoPx: 1920, altoPx: 1080 } });
  const zip = leerZip(bytes);
  const dr = dec(zip['xl/drawings/drawing1.xml']);
  const m = dr.match(/<xdr:ext cx="(\d+)" cy="(\d+)"\/>/);
  assert.ok(m);
  assert.ok(+m[1] <= 640 * 9525, 'cx ≤ 640 px');
  assert.ok(Math.abs(+m[1] / +m[2] - 1920 / 1080) < 0.01, 'proporción');
});