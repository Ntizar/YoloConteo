'use strict';

/**
 * semaforo.js — Lectura del estado de semáforos en cuadro
 *
 * Dos vías de montaje:
 *   · ROI manual («+ Semáforo»): dos toques definen la caja y la app
 *     muestrea su color cada ~300 ms.
 *   · Detección asistente: YOLO (clase COCO 9) propone cajas; si la
 *     detección es estable, se adjunta un ROI provisional.
 *
 * Clasificación RGB→HSV con contaje de píxeles y suavizado temporal:
 * un estado solo se activa tras 2 muestras consecutivas (≥ 500 ms).
 * La línea de estados alimenta el CSV y los «cruces en rojo».
 */

const SEMAFORO_INTERVALO_MS = 300;   // entre muestreos del ROI
const SEMAFORO_RACHA = 2;            // muestras consecutivas para cambiar

function rgbAhsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 0) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, mx > 0 ? d / mx : 0, mx];
}

/** Clasifica un píxel: 'rojo' | 'ambar' | 'verde' | null. */
function clasificarPíxel(r, g, b) {
  const [h, s, v] = rgbAhsv(r, g, b);
  if (s < 0.35) return null;
  if (v < 0.25) return null;
  if ((h <= 18 || h >= 342) && s >= 0.45 && v >= 0.30) return 'rojo';
  if (h > 18 && h <= 62 && s >= 0.45 && v >= 0.35) return 'ambar';
  if (h >= 75 && h <= 168 && s >= 0.35 && v >= 0.25) return 'verde';
  return null;
}

class Semaforo {
  /**
   * @param {number} id  1-based para la UI (S1, S2…).
   * @param {number[]} roi [x1,y1,x2,y2] en píxeles del frame.
   * @param {boolean} provisional nace de una detección YOLO.
   */
  constructor(id, roi, provisional = false) {
    this.id = id;
    this.roi = roi;
    this.provisional = provisional;
    this.estado = 'oscuro';
    this._candidato = null;
    this._racha = 0;
    this._ultimo = 0;
    this._t0 = performance.now();   // tiempo absoluto de referencia
    this._timeline = [];            // [{t, estado}] t absoluto (performance.now)
    this._ultimaDet = 0;            // última detección YOLO que lo solapó
    this.onCambio = null;           // callback (semaforo, estado, t)
  }

  /** Contiene un punto [x,y] en px. */
  contiene(x, y) {
    const [x1, y1, x2, y2] = this.roi;
    return x >= x1 && x <= x2 && y >= y1 && y <= y2;
  }

  /** Solapa con una caja [x1,y1,x2,y2]. */
  solapa(caja) {
    const [ax1, ay1, ax2, ay2] = this.roi;
    const [bx1, by1, bx2, by2] = caja;
    return ax1 < bx2 && bx1 < ax2 && ay1 < by2 && by1 < ay2;
  }

  /**
   * Muestrea el ROI sobre un canvas 2D y actualiza el estado.
   * @param {CanvasRenderingContext2D} ctx contexto del frame actual.
   * @param {number} ahora performance.now().
   * @returns {string} estado vigente.
   */
  muestrear(ctx, ahora) {
    if (ahora - this._ultimo < SEMAFORO_INTERVALO_MS) return this.estado;
    this._ultimo = ahora;
    const [x1, y1, x2, y2] = this.roi.map(Math.round);
    const w = x2 - x1, h = y2 - y1;
    if (w < 3 || h < 3) return this.estado;

    let data;
    try { data = ctx.getImageData(x1, y1, w, h).data; }
    catch { return this.estado; }   // canvas en otra origine, etc.

    const conteo = { rojo: 0, ambar: 0, verde: 0 };
    let total = 0;
    for (let py = 0; py < h; py += 2) {
      for (let px = 0; px < w; px += 2) {
        const i = (py * w + px) * 4;
        const c = clasificarPíxel(data[i], data[i + 1], data[i + 2]);
        if (c) conteo[c]++;
        total++;
      }
    }

    const { rojo, ambar, verde } = conteo;
    let nuevo = 'oscuro';
    if (rojo >= total * 0.05 && rojo >= verde * 1.8 && rojo >= ambar * 1.8) nuevo = 'rojo';
    else if (ambar >= total * 0.04 && ambar >= rojo * 1.6 && ambar >= verde * 1.6) nuevo = 'ambar';
    else if (verde >= total * 0.04 && verde >= rojo * 1.6 && verde >= ambar * 1.6) nuevo = 'verde';

    if (nuevo === this._candidato) this._racha++;
    else { this._candidato = nuevo; this._racha = 1; }

    if (this._racha >= SEMAFORO_RACHA && nuevo !== this.estado) {
      this._timeline.push({ t: ahora, estado: nuevo });
      if (this._timeline.length > 2000) this._timeline.shift();
      this.estado = nuevo;
      this.onCambio?.(this, nuevo, ahora);
    }
    return this.estado;
  }

  /** Estado vigente en un instante t (performance.now). */
  estadoEn(t) {
    let estado = 'oscuro';
    for (const p of this._timeline) {
      if (p.t <= t) estado = p.estado;
      else break;
    }
    return estado;
  }

  /** Segundos con un estado dado desde t0. */
  segundos(t0, t1, estado) {
    let total = 0, inicio = null;
    for (const p of this._timeline) {
      if (p.estado === estado && p.t <= t1) {
        if (inicio === null) inicio = Math.max(p.t, t0);
      } else if (inicio !== null) {
        total += Math.min(p.t, t1) - inicio;
        inicio = null;
      }
    }
    if (inicio !== null) total += t1 - inicio;
    return total / 1000;
  }

  aNormalizados(w, h) {
    const [x1, y1, x2, y2] = this.roi;
    return [x1 / w, y1 / h, x2 / w, y2 / h];
  }
}

const SEMAFORO_ETIQUETAS = { rojo: '🔴 Rojo', ambar: '🟡 Ámbar', verde: '🟢 Verde', oscuro: '⚫ Oscuro' };

if (typeof module !== 'undefined') module.exports = { Semaforo, rgbAhsv, clasificarPíxel };