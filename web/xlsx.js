/* ══════════════════════════════════════════════════════════════════════════════
   YoloConteo — XLSX mínimo con imagen incrustada (puro, sin dependencias)

   xlsxSesion({ hojas, imagen }) → Uint8Array, un .xlsx que abre Excel/LibreOffice.

   · hojas: [{ nombre, filas: [[celda,…],…], anchos?: [ancho,…] }]
   · imagen: { bytes: Uint8Array, anchoPx, altoPx } | null — se incrusta en una
     hoja extra «Calibración» anclada en A1 (unaCellAnchor, EMU = px×9525).

   ZIP en modo store (sin compresión, válido para OOXML) + CRC32. Sin DOM.
   ══════════════════════════════════════════════════════════════════════════════ */

/* ── CRC32 (tabla) ──────────────────────────────────────────────────────── */
const _TAB = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = _TAB[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/* ── ZIP store ──────────────────────────────────────────────────────────── */
function zipStore(archivos) {
  const enc = new TextEncoder();
  const ahora = new Date();
  const dosTime = ((ahora.getHours() << 11) | (ahora.getMinutes() << 5) | (ahora.getSeconds() >> 1)) & 0xFFFF;
  const dosDate = (((ahora.getFullYear() - 1980) << 9) | ((ahora.getMonth() + 1) << 5) | ahora.getDate()) & 0xFFFF;

  const partes = [], centro = [];
  let offset = 0;

  for (const a of archivos) {
    const nombre = enc.encode(a.nombre);
    const crc = crc32(a.datos);
    const local = new Uint8Array(30 + nombre.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);            // versión
    lv.setUint16(6, 0, true);             // flags
    lv.setUint16(8, 0, true);             // método: store
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, a.datos.length, true);
    lv.setUint32(22, a.datos.length, true);
    lv.setUint16(26, nombre.length, true);
    local.set(nombre, 30);
    partes.push(local, a.datos);

    const cen = new Uint8Array(46 + nombre.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true); cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true); cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, a.datos.length, true); cv.setUint32(24, a.datos.length, true);
    cv.setUint16(28, nombre.length, true);
    cv.setUint32(42, offset, true);
    cen.set(nombre, 46);
    centro.push(cen);

    offset += local.length + a.datos.length;
  }

  let cdSize = 0;
  for (const c of centro) cdSize += c.length;
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, archivos.length, true); ev.setUint16(10, archivos.length, true);
  ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cdSize + 22);
  let p = 0;
  for (const b of partes) { out.set(b, p); p += b.length; }
  for (const c of centro) { out.set(c, p); p += c.length; }
  out.set(eocd, p);
  return out;
}

/* ── XML de hoja ────────────────────────────────────────────────────────── */
function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function colLetter(i) {
  let s = '', n = i + 1;
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; }
  return s;
}

function celda(ref, val) {
  if (val == null || val === '') return `<c r="${ref}"/>`;
  if (typeof val === 'number' && Number.isFinite(val)) return `<c r="${ref}"><v>${val}</v></c>`;
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(val)}</t></is></c>`;
}

function xmlHoja(filas, anchos, conDibujo) {
  let xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"' +
    (conDibujo ? ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"' : '') + '>';
  if (anchos && anchos.length)
    xml += '<cols>' + anchos.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols>';
  xml += '<sheetData>';
  filas.forEach((fila, r) => {
    xml += `<row r="${r + 1}">` + fila.map((v, c) => celda(colLetter(c) + (r + 1), v)).join('') + '</row>';
  });
  xml += '</sheetData>';
  if (conDibujo) xml += '<drawing r:id="rId1"/>';
  return xml + '</worksheet>';
}

/* ── Dibujo (imagen anclada en A1) ──────────────────────────────────────── */
const _EMU_PX = 9525;          // 96 dpi
const _EMU_MAX = 640 * 9525;   // ancho máximo en hoja

function xmlDibujo(anchoPx, altoPx) {
  const f = Math.min(1, _EMU_MAX / (anchoPx * _EMU_PX));
  const cx = Math.round(anchoPx * _EMU_PX * f), cy = Math.round(altoPx * _EMU_PX * f);
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"' +
    ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
    '<xdr:oneCellAnchor>' +
    '<xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>' +
    `<xdr:ext cx="${cx}" cy="${cy}"/>` +
    '<xdr:pic>' +
    '<xdr:nvPicPr><xdr:cNvPr id="1" name="Calibración" descr="Calibración de YoloConteo"/>' +
    '<xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>' +
    '<xdr:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rId1"/>' +
    '<a:stretch><a:fillRect/></a:stretch></xdr:blipFill>' +
    `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>' +
    '</xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>';
}

const _STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>' +
  '</styleSheet>';

/* ── Ensamblado ─────────────────────────────────────────────────────────── */
function xlsxSesion({ hojas, imagen }) {
  const enc = new TextEncoder();
  const conImagen = !!(imagen && imagen.bytes && imagen.bytes.length);
  const nombres = hojas.map(h => h.nombre || 'Hoja');
  if (conImagen) nombres.push('Calibración');
  const n = nombres.length;
  const ridStyles = 'rId' + (n + 1);

  const archivos = [];

  // [Content_Types].xml
  let ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>';
  if (conImagen) ct += '<Default Extension="jpeg" ContentType="image/jpeg"/>';
  ct += '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>';
  for (let i = 1; i <= n; i++)
    ct += `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`;
  ct += '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>';
  if (conImagen)
    ct += '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>';
  ct += '</Types>';
  archivos.push({ nombre: '[Content_Types].xml', datos: enc.encode(ct) });

  // _rels/.rels
  archivos.push({ nombre: '_rels/.rels', datos: enc.encode(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>') });

  // xl/workbook.xml
  archivos.push({ nombre: 'xl/workbook.xml', datos: enc.encode(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"' +
    ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<sheets>' + nombres.map((nom, i) =>
      `<sheet name="${esc(nom)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets>' +
    '</workbook>') });

  // xl/_rels/workbook.xml.rels
  let wrels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">';
  for (let i = 1; i <= n; i++)
    wrels += `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i}.xml"/>`;
  wrels += `<Relationship Id="${ridStyles}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`;
  wrels += '</Relationships>';
  archivos.push({ nombre: 'xl/_rels/workbook.xml.rels', datos: enc.encode(wrels) });

  // Hojas
  hojas.forEach((h, i) => {
    archivos.push({
      nombre: `xl/worksheets/sheet${i + 1}.xml`,
      datos: enc.encode(xmlHoja(h.filas || [], h.anchos, false)),
    });
  });
  if (conImagen) {
    const iImg = n;   // última hoja
    archivos.push({
      nombre: `xl/worksheets/sheet${iImg}.xml`,
      datos: enc.encode(xmlHoja([], null, true)),
    });
    archivos.push({
      nombre: `xl/worksheets/_rels/sheet${iImg}.xml.rels`,
      datos: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>' +
        '</Relationships>'),
    });
    archivos.push({ nombre: 'xl/drawings/drawing1.xml', datos: enc.encode(xmlDibujo(imagen.anchoPx, imagen.altoPx)) });
    archivos.push({
      nombre: 'xl/drawings/_rels/drawing1.xml.rels',
      datos: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.jpeg"/>' +
        '</Relationships>'),
    });
    archivos.push({ nombre: 'xl/media/image1.jpeg', datos: imagen.bytes });
  }

  archivos.push({ nombre: 'xl/styles.xml', datos: enc.encode(_STYLES) });

  return zipStore(archivos);
}

if (typeof module !== 'undefined' && module.exports) module.exports = { xlsxSesion, crc32, zipStore, xmlHoja, xmlDibujo, colLetter, esc };
if (typeof window !== 'undefined') window.xlsxSesion = xlsxSesion;