/* ══════════════════════════════════════════════════════════════════════════════
   YoloConteo — interpretación de la respuesta de un modelo de visión (puro)

   El modelo devuelve texto (a veces con cercas de código, a veces prosa).
   interpretarEscena(texto) extrae el JSON de escena y lo valida:

     { suelo:  { rectangulo: [[x,y]×4], tipo, ancho_m, fondo_m },
       accesos: [ { p1:[x,y], p2:[x,y] } ],
       semaforos: [ [ [x1,y1], [x2,y2] ] ] }

   Coordenadas normalizadas 0-1 respecto al frame. Sin DOM: testeable en Node.
   ══════════════════════════════════════════════════════════════════════════════ */

function _extraerJson(texto) {
  if (typeof texto !== 'string' || !texto.trim()) return null;
  let t = texto.trim();
  // Cercas de código: ```json … ``` o ``` … ```
  const valla = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (valla) t = valla[1].trim();
  // Del primer '{' al último '}' (tolera prosa antes y después)
  const i = t.indexOf('{'), j = t.lastIndexOf('}');
  if (i < 0 || j <= i) return null;
  try { return JSON.parse(t.slice(i, j + 1)); } catch { return null; }
}

function _par(v) {
  // [x, y] con números finitos; si no, null
  return Array.isArray(v) && v.length >= 2 &&
    Number.isFinite(+v[0]) && Number.isFinite(+v[1])
    ? [+v[0], +v[1]] : null;
}

function _acotar(v) {
  return Math.min(1, Math.max(0, v));
}

function interpretarEscena(texto) {
  const j = _extraerJson(texto);
  if (!j) return { ok: false, error: 'no se encontró JSON en la respuesta', crudo: String(texto || '').slice(0, 400) };

  const datos = { suelo: null, accesos: [], semaforos: [] };

  // ── Suelo ──
  const s = j.suelo || j.suelo_rectangulo || null;
  const rect = Array.isArray(s) ? s : (s && s.rectangulo);
  if (Array.isArray(rect) && rect.length >= 4) {
    const pts = rect.slice(0, 4).map(_par);
    if (pts.every(p => p)) {
      datos.suelo = {
        rectangulo: pts.map(([x, y]) => [_acotar(x), _acotar(y)]),
        tipo: (s && typeof s.tipo === 'string') ? s.tipo : 'calzada',
        ancho_m: s && Number.isFinite(+s.ancho_m) && +s.ancho_m > 0 ? +s.ancho_m : null,
        fondo_m: s && Number.isFinite(+s.fondo_m) && +s.fondo_m > 0 ? +s.fondo_m : null,
      };
    }
  }

  // ── Accesos ──
  if (Array.isArray(j.accesos)) {
    for (const a of j.accesos) {
      const p1 = a && _par(a.p1), p2 = a && _par(a.p2);
      if (p1 && p2) {
        const dx = Math.abs(p1[0] - p2[0]), dy = Math.abs(p1[1] - p2[1]);
        if (dx + dy < 0.02) continue;           // degenerado
        datos.accesos.push({
          p1: [_acotar(p1[0]), _acotar(p1[1])],
          p2: [_acotar(p2[0]), _acotar(p2[1])],
        });
      }
    }
  }

  // ── Semáforos ──
  if (Array.isArray(j.semaforos)) {
    for (const b of j.semaforos) {
      if (!Array.isArray(b) || b.length < 2) continue;
      const p1 = _par(b[0]), p2 = _par(b[1]);
      if (!p1 || !p2) continue;
      datos.semaforos.push([[_acotar(p1[0]), _acotar(p1[1])], [_acotar(p2[0]), _acotar(p2[1])]]);
    }
  }

  if (!datos.suelo && !datos.accesos.length && !datos.semaforos.length)
    return { ok: false, error: 'JSON válido pero sin suelo, accesos ni semáforos', crudo: String(texto).slice(0, 400) };

  return { ok: true, datos };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { interpretarEscena };
if (typeof window !== 'undefined') window.interpretarEscena = interpretarEscena;