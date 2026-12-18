'use strict';

/**
 * analitica.js — Velocidades, tiempo quieto y flujo
 *
 * Recorre los tracks de cada frame y, con la calibración activa,
 * proyecta el punto de apoyo (base del bbox) al plano del suelo en
 * metros. De ahí sale:
 *   · velocidad km/h por objeto (EMA α=0.35, suelo de ruido 0,2 m),
 *   · tiempo quieto acumulado y episodios de parada (≥ 2 s),
 *   · velocidad media y percentil 85 por clase,
 *   · cubos por minuto: flujo, velocidades y quietos.
 *
 * Sin calibración los objetos se registran igual (posiciones en px,
 * conteos y quietos por movimiento aparente) pero la velocidad sale nula.
 */

const VELOCIDAD_UMBRAL_QUIETO = 3;    // km/h por debajo = quieto
const VELOCIDAD_SUELO_M = 0.15;       // desplazamiento mínimo para contar movimiento
const VELOCIDAD_EMA = 0.35;
const PARADA_MIN_S = 2;               // episodio ≥ 2 s cuenta como parada
const COLA_QUIETO_S = 5;              // quieto ≥ 5 s con otros → cola
const BASE_MIN_MS = 350;              // línea base mínima de velocidad

/** Último instantes con dt ≥ BASE_MIN_MS en la historia (más cercano). */
function _lineaBase(hist, ahora) {
  for (let i = hist.length - 2; i >= 0; i--) {
    const dt = (ahora - hist[i][0]) / 1000;
    if (dt * 1000 >= BASE_MIN_MS) return { dt, x: hist[i][1], y: hist[i][2] };
  }
  return null;
}

class Analitica {
  constructor({ umbralQuieto = VELOCIDAD_UMBRAL_QUIETO } = {}) {
    this.umbralQuieto = umbralQuieto;
    this.objetos = new Map();  // trackId → registro
    this.buckets = new Map();  // 'YYYY-MM-DDTHH:MM' → {cruces, vSuma, vN, quietos}
    this._tInicio = performance.now();
  }

  reset() {
    this.objetos.clear();
    this.buckets.clear();
    this._tInicio = performance.now();
  }

  _bucket(fechaHora) {
    if (!this.buckets.has(fechaHora))
      this.buckets.set(fechaHora, { cruces: 0, vSuma: 0, vN: 0, quietos: 0 });
    return this.buckets.get(fechaHora);
  }

  /** Registra un cruce (lo llama logCross). */
  registrarCruce(fechaHora, velocidadKmh) {
    const b = this._bucket(fechaHora);
    b.cruces++;
    if (velocidadKmh != null && isFinite(velocidadKmh)) { b.vSuma += velocidadKmh; b.vN++; }
  }

  /**
   * Procesa los tracks del frame.
   * @param {object[]} tracked detecciones con trackId y track.
   * @param {Calibracion|null} calibracion.
   * @param {number} ahora performance.now().
   */
  actualizar(tracked, calibracion, ahora) {
    const activa = calibracion?.activa;
    for (const d of tracked) {
      const id = d.trackId;
      let o = this.objetos.get(id);
      if (!o) {
        o = {
          id, clase: d.categoria, claseLabel: d.label,
          t0: ahora, tFin: ahora,
          mundo: null, px: null, hist: [],
          vEma: null, vAparente: null, vMax: 0,
          quietoS: 0, _quietoDesde: null, paradas: 0, _quieto: null,
          puntos: [],   // [tSeg, xM|null, yM|null, vKmh, estado]
          cruces: [],
        };
        this.objetos.set(id, o);
      }
      o.clase = d.categoria;
      o.claseLabel = d.label;
      o.tFin = ahora;

      const [x1, y1, x2, y2] = d.bbox;
      const cx = (x1 + x2) / 2, cy = y2;   // punto de apoyo: base del bbox
      o.px = [cx, cy];

      let estado = 'moviendo';
      if (activa) {
        const m = calibracion.aMetros(cx, cy);
        if (m) {
          o.mundo = m;
          o.hist.push([ahora, m[0], m[1]]);
          if (o.hist.length > 10) o.hist.shift();
          // Velocidad con línea base 0,35-1,2 s: el jitter no se acumula
          // y un objeto detenido da v≈0 en vez de congelar la EMA.
          const base = _lineaBase(o.hist, ahora);
          if (base) {
            const dist = Math.hypot(m[0] - base.x, m[1] - base.y);
            const v = dist < VELOCIDAD_SUELO_M ? 0 : dist / base.dt * 3.6;
            o.vEma = o.vEma == null ? v : o.vEma + VELOCIDAD_EMA * (v - o.vEma);
            if (o.vEma > o.vMax) o.vMax = o.vEma;
          }
        }
      } else {
        // Sin calibración: velocidad aparente en px/s (referencia, no km/h)
        o.hist.push([ahora, cx, cy]);
        if (o.hist.length > 10) o.hist.shift();
        const base = _lineaBase(o.hist, ahora);
        if (base) {
          const dist = Math.hypot(cx - base.x, cy - base.y);
          const v = dist / base.dt;
          o.vAparente = o.vAparente == null ? v : o.vAparente + VELOCIDAD_EMA * (v - o.vAparente);
        }
      }
      o._t = ahora;

      // Quietos y paradas
      if (o.vEma != null) {
        if (o.vEma < this.umbralQuieto) {
          if (o._quietoDesde == null) o._quietoDesde = ahora;
          o.quietoS += (ahora - (o._quieto ?? ahora)) / 1000;
          estado = 'quieto';
        } else {
          if (o._quietoDesde != null) {
            if ((ahora - o._quietoDesde) / 1000 >= PARADA_MIN_S) o.paradas++;
            o._quietoDesde = null;
          }
          estado = 'moviendo';
        }
      }
      o._quieto = ahora;

      // Punto de registro (capa 800)
      const tSeg = (ahora - this._tInicio) / 1000;
      o.puntos.push([
        +tSeg.toFixed(2),
        o.mundo ? +o.mundo[0].toFixed(2) : null,
        o.mundo ? +o.mundo[1].toFixed(2) : null,
        o.vEma != null ? +o.vEma.toFixed(1) : null,
        estado,
      ]);
      if (o.puntos.length > 800) o.puntos.splice(0, o.puntos.length - 800);
    }
  }

  /** Objetos quietos ahora mismo (v < umbral con muestra reciente). */
  enQuieto(ahora, ventanaMs = 1500) {
    let n = 0;
    for (const o of this.objetos.values())
      if (o.vEma != null && o.vEma < this.umbralQuieto && ahora - o.tFin < ventanaMs) n++;
    return n;
  }

  /** Vehículos en cola: quietos ≥ COLA_QUIETO_S con al menos otro junto. */
  enCola(ahora) {
    const parados = [...this.objetos.values()].filter(o =>
      o.vEma != null && o.vEma < this.umbralQuieto &&
      o._quietoDesde != null && (ahora - o._quietoDesde) / 1000 >= COLA_QUIETO_S);
    return parados.length;
  }

  /** Estadísticas por clase: {media, p85, quietoMedio, objetos, enQuieto}. */
  estadisticasPorClase(ahora) {
    const porClase = new Map();
    for (const o of this.objetos.values()) {
      if (!porClase.has(o.clase))
        porClase.set(o.clase, { Vs: [], quietos: [], objetos: 0, enQuieto: 0 });
      const c = porClase.get(o.clase);
      c.objetos++;
      if (o.vEma != null) c.Vs.push(o.vEma);   // incluye 0: velocidad de recorrido
      c.quietos.push(o.quietoS);
      if (o.vEma != null && o.vEma < this.umbralQuieto && ahora - o.tFin < 1500) c.enQuieto++;
    }
    const out = {};
    for (const [clase, c] of porClase) {
      const Vs = c.Vs.sort((a, b) => a - b);
      out[clase] = {
        media: Vs.length ? Vs.reduce((a, b) => a + b, 0) / Vs.length : null,
        p85: Vs.length ? Vs[Math.min(Vs.length - 1, Math.floor(Vs.length * 0.85))] : null,
        quietoMedio: c.quietos.length ? c.quietos.reduce((a, b) => a + b, 0) / c.quietos.length : 0,
        objetos: c.objetos,
        enQuieto: c.enQuieto,
      };
    }
    return out;
  }

  /** Flujo por minuto: [{minuto, cruces, vMedia}] ordenados. */
  flujoPorMinuto() {
    return [...this.buckets.entries()]
      .map(([k, b]) => ({
        minuto: k,
        cruces: b.cruces,
        vMedia: b.vN ? b.vSuma / b.vN : null,
      }))
      .sort((a, b) => a.minuto.localeCompare(b.minuto));
  }

  /** Total de puntos de registro acumulados. */
  puntosRegistrados() {
    let n = 0;
    for (const o of this.objetos.values()) n += o.puntos.length;
    return n;
  }
}

if (typeof module !== 'undefined') module.exports = { Analitica };