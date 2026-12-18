/* ══════════════════════════════════════════════════════════════════════════════
   YoloConteo — api/vision.js (función Vercel)

   POST { imagen: "data:image/jpeg;base64,…" }
   → llama a un modelo de visión y devuelve la escena interpretada:

     { ok: true, datos: { suelo, accesos, semaforos }, modelo, uso }

   Claves (Vercel → Settings → Environment Variables):
     NAN_API_KEY   (preferida) → api.nan.builders · qwen4-35b-a3b · ILIMITADA (~13 s)
     NESI_API_KEY  (respaldo)  → api.nesilabs.com  · nesi3-A3B    (~8 s, gasta créditos)

   Por qué curl y no fetch: api.nan.builders y api.nesilabs filtran por huella
   TLS (JA3). Con la misma key, fetch/https.request de node reciben 401 y curl
   200 (sondeado desde este runtime: probe 95e198c). User-Agent de navegador
   obligatorio. Un reintento por si la ventana del WAF pilla una 401 puntual.
   ══════════════════════════════════════════════════════════════════════════════ */

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { interpretarEscena } = require('../web/vision.js');

const PROMPT = `Cámara fija de aforo vial (teléfono o ventana con trípode, mirando una calle o un cruce). Analiza el frame y devuelve SOLO JSON, sin markdown ni comentarios:

{"suelo":{"rectangulo":[[x,y],[x,y],[x,y],[x,y]],"tipo":"carril|calzada|aparcamiento|interseccion|acera","ancho_m":numero,"fondo_m":numero},"accesos":[{"p1":[x,y],"p2":[x,y]}],"semaforos":[[[x1,y1],[x2,y2]]]}

Reglas:
- Coordenadas normalizadas 0-1 respecto al frame (x: izquierda→derecha, y: arriba→abajo).
- suelo.rectangulo: las 4 esquinas de una zona de suelo medible (asfalto, calzada, paso de peatones o plazas de aparcamiento) que forme un trapecio en perspectiva. Orden: inferior-izquierda → inferior-derecha → superior-derecha → superior-izquierda. Elige la zona de asfalto más grande y rectangular visible entre bordillos.
- tipo y medidas: el tipo real de esa zona. Referencias: 1 carril ≈ 3,25 m de ancho; 2 carriles ≈ 6,5-7 m; 3 carriles ≈ 10 m; plaza de aparcamiento ≈ 2,5×5 m; paso de peatones ≈ 3-6 m de fondo. ancho_m es el ancho transversal de la calzada y fondo_m la profundidad desde el borde inferior del frame hacia el punto de fuga.
- accesos: líneas verticales (p1 arriba, p2 abajo) por donde el tráfico cruza y puede contarse, una por sentido o ramal. Colócalas donde se vea claramente el paso y repártelas. Entre 1 y 3.
- semaforos: caja de cada semáforo visible (incluye la carcasa).
- Lo que no se vea, va vacío ([]) o null.`;

/* ── Llamadas al modelo ─────────────────────────────────────────────────── */

async function llamarCurl(url, key, body) {
  const tmp = path.join(os.tmpdir(), 'yc-' + process.pid + '-' + Date.now() + '.json');
  fs.writeFileSync(tmp, JSON.stringify(body));
  try {
    const so = await new Promise(res => execFile('curl', [
      '-s', '--max-time', '55', '-w', '\n%{http_code}',
      '-H', 'Content-Type: application/json',
      '-H', 'Authorization: Bearer ' + key,
      '-A', 'Mozilla/5.0 (X11; Linux x86_64) YoloConteo/2.0',
      '--data-binary', '@' + tmp, url,
    ], { maxBuffer: 4 * 1024 * 1024 }, (e, stdout) => res(e ? null : stdout)));
    if (so == null) return null;
    const i = so.lastIndexOf('\n');
    return { status: +so.slice(i + 1) || 0, data: JSON.parse(so.slice(0, i)) };
  } catch {
    return null;
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

async function llamarFetch(url, key, body) {
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': '***' + key,
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) YoloConteo/2.0',
      },
      body: JSON.stringify(body),
    });
    return { status: r.status, data: await r.json().catch(() => null) };
  } catch {
    return { status: 0, data: null };
  }
}

/* ── Handler ────────────────────────────────────────────────────────────── */

module.exports = async (req, res) => {
  if (req.method !== 'POST')
    return res.status(405).json({ ok: false, error: 'método POST' });

  const { imagen } = req.body || {};
  if (typeof imagen !== 'string' || !/^data:image\/(jpeg|png);base64,/.test(imagen))
    return res.status(400).json({ ok: false, error: 'se necesita «imagen»: dataURL jpeg o png' });
  if (imagen.length > 2_600_000)
    return res.status(413).json({ ok: false, error: 'imagen demasiado grande (máx ~1,9 MB)' });

  const usaNan = !!process.env.NAN_API_KEY;
  const key = process.env.NAN_API_KEY || process.env.NESI_API_KEY;
  if (!key)
    return res.status(501).json({ ok: false, error: 'falta la clave: añade NAN_API_KEY (preferida, ilimitada) o NESI_API_KEY en Vercel → Settings → Environment Variables' });

  const url = usaNan ? 'https://api.nan.builders/v1/chat/completions'
                     : 'https://api.nesilabs.com/v1/chat/completions';
  const body = {
    model: usaNan ? 'qwen4-35b-a3b' : 'nesi3-A3B',
    messages: [{ role: 'user', content: [
      { type: 'text', text: PROMPT },
      { type: 'image_url', image_url: { url: imagen } },
    ] }],
    max_tokens: 4000,
    temperature: 0.1,
  };
  // qwen4-35b-a3b y nesi3-A3B razonan: sin el flag gastan todo en reasoning y devuelven content vacío.
  body.reasoning_effort = 'low';

  // Curl primero (huella); fetch de respaldo. Un reintento si la primera sale mal.
  let r = null;
  for (let intento = 0; intento < 2; intento++) {
    if (intento) await new Promise(x => setTimeout(x, 1500));
    r = (await llamarCurl(url, key, body)) || (await llamarFetch(url, key, body));
    if (r && r.status === 200 && r.data) break;
  }
  if (!r || r.status !== 200 || !r.data)
    return res.status(502).json({ ok: false, error: 'el modelo respondió HTTP ' + (r ? r.status : 0) });

  const d = r.data;
  const texto = (d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || '';
  const interp = interpretarEscena(texto);
  if (!interp.ok)
    return res.status(502).json({ ok: false, error: 'respuesta no interpretable: ' + interp.error, crudo: texto.slice(0, 500) });

  return res.status(200).json({
    ok: true,
    datos: interp.datos,
    modelo: d.model,
    uso: d.usage ? { tokens: d.usage.completion_tokens, coste: d.usage.cost ?? null } : null,
  });
};