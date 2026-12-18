'use strict';

/**
 * calibracion.js — Homografía imagen → plano del suelo (metros)
 *
 * DLT con normalización de Hartley. Con 4 puntos la solución es exacta;
 * con más de 4 se resuelve por mínimos cuadrados (normales). Sirve para:
 *   · velocidad real de cada objeto (punto de apoyo → mundo → km/h),
 *   · registro de posiciones en metros,
 *   · rejilla proyectada para verificar la calibración sobre el asfalto.
 *
 * Las coordenadas de entrada/salida se trabajan en píxeles del frame.
 * La calibración se guarda normalizada [0-1] para sobrevivir a cambios
 * de resolución.
 */

function _media(pts) {
  let cx = 0, cy = 0;
  for (const [x, y] of pts) { cx += x; cy += y; }
  return [cx / pts.length, cy / pts.length];
}

/** Normalización de Hartley: centro en el centroide, distancia media √2. */
function _normalizar(pts) {
  const [cx, cy] = _media(pts);
  let s = 0;
  for (const [x, y] of pts) s += Math.hypot(x - cx, y - cy);
  s = s > 0 ? Math.SQRT2 * pts.length / s : 1;
  const T = [s, 0, -s * cx, 0, s, -s * cy, 0, 0, 1];
  const out = pts.map(([x, y]) => {
    const nx = s * x - s * cx, ny = s * y - s * cy;
    return [nx, ny];
  });
  return { T, out };
}

/** Invierte una matriz 3×3 por adjunta (fila-mayor). */
function _invierte3(h) {
  const [a, b, c, d, e, f, g, hi, j] = h;
  const A = e * j - f * hi, B = -(d * j - f * g), C = d * hi - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  return [
    A / det, (c * hi - b * j) / det, (b * f - c * e) / det,
    B / det, (a * j - c * g) / det, (c * d - a * f) / det,
    C / det, (b * g - a * hi) / det, (a * e - b * d) / det,
  ];
}

/** Resolución 8×8 por eliminación gaussiana con pivoteo parcial. */
function _resuelve8(A, rhs) {
  const n = 8;
  const M = A.map((fila, i) => [...fila, rhs[i]]);
  for (let col = 0; col < n; col++) {
    let p = col;
    for (let i = col + 1; i < n; i++) if (Math.abs(M[i][col]) > Math.abs(M[p][col])) p = i;
    if (Math.abs(M[p][col]) < 1e-12) return null;
    [M[col], M[p]] = [M[p], M[col]];
    for (let i = col + 1; i < n; i++) {
      const f = M[i][col] / M[col][col];
      for (let j = col; j <= n; j++) M[i][j] -= f * M[col][j];
    }
  }
  const x = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i][n];
    for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
    x[i] = s / M[i][i];
  }
  return x;
}

class Homografia {
  /**
   * @param {number[][]} h 3×3 fila-mayor (h22 = 1).
   * @param {object} meta {puntosImg, puntosMundo, ancho, fondo, errorPx}
   */
  constructor(h, meta = {}) {
    this.h = h;
    this.meta = meta;
  }

  /**
   * Resuelve la homografía a partir de puntos correspondientes.
   * @param {number[][]} ptsImg   Puntos en píxeles del frame (N ≥ 4).
   * @param {number[][]} ptsMundo Puntos reales en metros, mismo orden.
   * @returns {Homografia|null}
   */
  static resolver(ptsImg, ptsMundo) {
    if (ptsImg.length < 4 || ptsMundo.length !== ptsImg.length) return null;

    const { T: Ti, out: imgN } = _normalizar(ptsImg);
    const { T: Tw, out: munN } = _normalizar(ptsMundo);
    const TiInv = _invierte3(Ti), TwInv = _invierte3(Tw);
    if (!TiInv || !TwInv) return null;

    // A·h = b con h22 = 1 (mínimos cuadrados si N > 4)
    const A = [], b = [];
    for (let i = 0; i < ptsImg.length; i++) {
      const [x, y] = imgN[i], [X, Y] = munN[i];
      A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]); b.push(X);
      A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]); b.push(Y);
    }
    const AtA = Array.from({ length: 8 }, () => new Array(8).fill(0));
    const Atb = new Array(8).fill(0);
    for (let i = 0; i < A.length; i++) {
      for (let r = 0; r < 8; r++) {
        Atb[r] += A[i][r] * b[i];
        for (let c = 0; c < 8; c++) AtA[r][c] += A[i][r] * A[i][c];
      }
    }
    const x = _resuelve8(AtA, Atb);
    if (!x) return null;

    // H = TwInv · [x|h22=1] · Ti
    const Hn = [x[0], x[1], x[2], x[3], x[4], x[5], x[6], x[7], 1];
    const mul = (M, N) => {
      const R = new Array(9).fill(0);
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++)
        R[r * 3 + c] = M[r * 3] * N[c] + M[r * 3 + 1] * N[3 + c] + M[r * 3 + 2] * N[6 + c];
      return R;
    };
    const h = mul(mul(TwInv, Hn), Ti);

    // Error de reproyección: mundo → imagen vs puntos dados (px)
    const inv = _invierte3(h);
    let errorPx = 0;
    if (inv) {
      for (let i = 0; i < ptsImg.length; i++) {
        const [X, Y] = ptsMundo[i];
        const w = inv[6] * X + inv[7] * Y + inv[8];
        if (Math.abs(w) < 1e-12) { errorPx = Infinity; break; }
        const px = (inv[0] * X + inv[1] * Y + inv[2]) / w;
        const py = (inv[3] * X + inv[4] * Y + inv[5]) / w;
        errorPx = Math.max(errorPx, Math.hypot(px - ptsImg[i][0], py - ptsImg[i][1]));
      }
    }

    return new Homografia(h, {
      puntosImg: ptsImg.map(p => [...p]),
      puntosMundo: ptsMundo.map(p => [...p]),
      errorPx,
    });
  }

  /** Imagen (px) → suelo (metros). */
  aplicar(x, y) {
    const h = this.h;
    const w = h[6] * x + h[7] * y + h[8];
    if (Math.abs(w) < 1e-12) return null;
    return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
  }

  /** Suelo (metros) → imagen (px). */
  proyectar(X, Y) {
    const inv = this.meta._inv ??= _invierte3(this.h);
    if (!inv) return null;
    const w = inv[6] * X + inv[7] * Y + inv[8];
    if (Math.abs(w) < 1e-12) return null;
    return [(inv[0] * X + inv[1] * Y + inv[2]) / w, (inv[3] * X + inv[4] * Y + inv[5]) / w];
  }

  /**
   * Rejilla del suelo para verificar la calibración.
   * @param {number} ancho metros en X del rectángulo calibrado.
   * @param {number} fondo metros en Y.
   * @param {number} paso  separación de líneas en metros.
   * @returns {number[][][]} segmentos [[x1,y1,x2,y2], …] en píxeles.
   */
  rejilla(ancho, fondo, paso) {
    const seg = [];
    for (let X = 0; X <= ancho + 1e-9; X += paso) {
      const a = this.proyectar(X, 0), b = this.proyectar(X, fondo);
      if (a && b) seg.push([a[0], a[1], b[0], b[1]]);
    }
    for (let Y = 0; Y <= fondo + 1e-9; Y += paso) {
      const a = this.proyectar(0, Y), b = this.proyectar(ancho, Y);
      if (a && b) seg.push([a[0], a[1], b[0], b[1]]);
    }
    return seg;
  }

  /** Puntos normalizados [0-1] para persistir (localStorage). */
  aNormalizados(w, h) {
    return this.meta.puntosImg.map(([x, y]) => [x / w, y / h]);
  }
}

/**
 * Calibración completa: homografía + medidas del rectángulo.
 * Serializa a JSON con puntos normalizados para sobrevivir cambios
 * de resolución del frame.
 */
class Calibracion {
  constructor() {
    this.homografia = null;   // Instancia de Homografia (px del frame actual)
    this.ancho = 0;           // metros
    this.fondo = 0;           // metros
    this.puntosNorm = null;   // [[u,v],…] normalizados [0-1]
    this.errorPx = 0;
  }

  get activa() { return !!(this.homografia && this.ancho > 0 && this.fondo > 0); }

  /**
   * @param {number[][]} ptsImg 4+ puntos en px (orden: izq-inf, der-inf, der-sup, izq-sup).
   * @param {number} ancho metros del lado inferior (calle).
   * @param {number} fondo metros de profundidad.
   * @param {number} w,h tamaño del frame en px.
   */
  fijar(ptsImg, ancho, fondo, w, h) {
    const puntosMundo = [[0, 0], [ancho, 0], [ancho, fondo], [0, fondo]];
    // Con más de 4 puntos, repartir el perímetro proporcionalmente
    if (ptsImg.length > 4) {
      const per = 2 * (ancho + fondo);
      const mundo = [];
      for (let i = 0; i < ptsImg.length; i++) {
        const s = per * i / ptsImg.length;
        if (s < ancho) mundo.push([s, 0]);
        else if (s < ancho + fondo) mundo.push([ancho, s - ancho]);
        else if (s < 2 * ancho + fondo) mundo.push([ancho - (s - ancho - fondo), fondo]);
        else mundo.push([0, fondo - (s - 2 * ancho - fondo)]);
      }
      puntosMundo.length = 0;
      puntosMundo.push(...mundo);
    }
    const hg = Homografia.resolver(ptsImg, puntosMundo);
    if (!hg) return false;
    this.homografia = hg;
    this.ancho = ancho;
    this.fondo = fondo;
    this.errorPx = hg.meta.errorPx;
    this.puntosNorm = ptsImg.map(([x, y]) => [x / w, y / h]);
    return true;
  }

  /** Reconstruye la homografía en px para un frame w×h. */
  rehidratar(w, h) {
    if (!this.puntosNorm) return false;
    return this.fijar(
      this.puntosNorm.map(([u, v]) => [u * w, v * h]),
      this.ancho, this.fondo, w, h,
    );
  }

  /** Imagen (px) → metros, o null. */
  aMetros(x, y) {
    return this.activa ? this.homografia.aplicar(x, y) : null;
  }

  aJSON() {
    return {
      ancho: this.ancho, fondo: this.fondo,
      puntos: this.puntosNorm, errorPx: this.errorPx,
    };
  }

  deJSON(json) {
    if (!json?.puntos?.length) return false;
    this.ancho = json.ancho; this.fondo = json.fondo;
    this.puntosNorm = json.puntos; this.errorPx = json.errorPx || 0;
    return true;
  }

  quitar() {
    this.homografia = null; this.ancho = 0; this.fondo = 0;
    this.puntosNorm = null; this.errorPx = 0;
  }
}

if (typeof module !== 'undefined') module.exports = { Homografia, Calibracion };