// tests/fisica.cjs — Calibración, velocidades, quietos, semáforos y registro
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const src = (...names) => names.map(n => fs.readFileSync('web/' + n + '.js', 'utf8')).join('\n');
const load = expr => vm.runInNewContext(src('calibracion', 'semaforo', 'analitica', 'registro') + '\n({' + expr + '})', { performance });
const { Homografia, Calibracion, Semaforo, Analitica, csvEventos, csvRecorridos, jsonSesion } =
  load('Homografia,Calibracion,Semaforo,Analitica,csvEventos,csvRecorridos,jsonSesion');

/* ── Ayudantes ─────────────────────────────────────────────────────────── */

function inv3(h) {
  const [a, b, c, d, e, f, g, hi, j] = h;
  const A = e * j - f * hi, B = -(d * j - f * g), C = d * hi - e * g;
  const det = a * A + b * B + c * C;
  return [A / det, (c * hi - b * j) / det, (b * f - c * e) / det,
    B / det, (a * j - c * g) / det, (c * d - a * f) / det,
    C / det, (b * g - a * hi) / det, (a * e - b * d) / det];
}
const aplicar3 = (h, x, y) => {
  const w = h[6] * x + h[7] * y + h[8];
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
};

/** Calibración 48 px/m: frame 960×720 ↔ suelo 20×15 m. */
function cal48() {
  const cal = new Calibracion();
  const ok = cal.fijar([[0, 0], [960, 0], [960, 720], [0, 720]], 20, 15, 960, 720);
  assert.ok(ok);
  return cal;
}

const det = (id, cx, cy, categoria = 'cars') => ({
  trackId: id, categoria, label: categoria,
  bbox: [cx - 20, cy - 40, cx + 20, cy],   // punto de apoyo: (cx, cy)
});

/** ctx falso con un color sólido. */
function ctxSolido(r, g, b) {
  return {
    getImageData: (x, y, w, h) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) { data[i * 4] = r; data[i * 4 + 1] = g; data[i * 4 + 2] = b; data[i * 4 + 3] = 255; }
      return { data };
    },
  };
}

/* ── Homografía ────────────────────────────────────────────────────────── */

test('homografía con perspectiva: ida y vuelta exacta', () => {
  const H = [1, 0.1, 10, 0.05, 1, -5, 0.002, 0.001, 1];   // imagen → mundo
  const Hi = inv3(H);
  const mundo = [[0, 0], [10, 0], [10, 20], [0, 20], [5, 10], [10, 10]];
  const img = mundo.map(([X, Y]) => aplicar3(Hi, X, Y));
  const hg = Homografia.resolver(img, mundo);
  assert.ok(hg, 'resolvió');
  for (let i = 0; i < mundo.length; i++) {
    const [x, y] = hg.aplicar(img[i][0], img[i][1]);
    assert.ok(Math.abs(x - mundo[i][0]) < 1e-6 && Math.abs(y - mundo[i][1]) < 1e-6,
      `punto ${i}: (${x},${y}) ≠ (${mundo[i]})`);
  }
  assert.ok(hg.meta.errorPx < 1e-6, 'error de reproyección ~0');
});

test('calibración sobrevive a un cambio de resolución', () => {
  const cal = cal48();
  const json = JSON.parse(JSON.stringify(cal.aJSON()));
  const cal2 = new Calibracion();
  assert.ok(cal2.deJSON(json));
  assert.ok(cal2.rehidratar(1280, 960));
  // Mismo punto normalizado → mismos metros
  const a = cal.aMetros(480, 360), b = cal2.aMetros(640, 480);
  assert.ok(Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9);
});

test('rejilla proyecta el número esperado de segmentos', () => {
  const cal = cal48();
  const seg = cal.homografia.rejilla(20, 15, 5);
  assert.equal(seg.length, 5 + 4);   // X: 0,5,10,15,20 · Y: 0,5,10,15
});

/* ── Velocidades y quietos ─────────────────────────────────────────────── */

test('coche a 18 km/h medido con calibración', () => {
  const cal = cal48();
  const an = new Analitica();
  // 120 px por frame (2,5 m) cada 500 ms → 5 m/s = 18 km/h
  for (let t = 0; t <= 2000; t += 500)
    an.actualizar([det(1, 100 + 120 * t / 500, 600)], cal, t);
  const o = an.objetos.get(1);
  assert.ok(Math.abs(o.vEma - 18) < 0.5, `vEma=${o.vEma}`);
  assert.ok(o.mundo && Math.abs(o.mundo[0] - 12.083) < 0.01);
});

test('objeto detenido acumula quieto y luego cuenta una parada', () => {
  const cal = cal48();
  const an = new Analitica();
  for (let t = 0; t <= 5500; t += 500) an.actualizar([det(1, 300, 600)], cal, t);
  let o = an.objetos.get(1);
  assert.ok(o.quietoS >= 5 && o.quietoS <= 5.6, `quieto=${o.quietoS}`);
  assert.equal(o.paradas, 0);
  assert.equal(an.enQuieto(5500), 1);
  // Arranca de nuevo
  an.actualizar([det(1, 420, 600)], cal, 6000);
  o = an.objetos.get(1);
  assert.equal(o.paradas, 1, 'episodio ≥ 2 s cuenta como parada');
});

test('dos vehículos parados > 5 s forman cola', () => {
  const cal = cal48();
  const an = new Analitica();
  for (let t = 0; t <= 6000; t += 500)
    an.actualizar([det(1, 300, 600), det(2, 380, 600)], cal, t);
  assert.equal(an.enCola(6000), 2);
});

test('estadísticas por clase: media, p85 y quieto medio', () => {
  const cal = cal48();
  const an = new Analitica();
  for (let t = 0; t <= 2000; t += 500) an.actualizar([det(1, 100 + 120 * t / 500, 600)], cal, t);
  for (let t = 0; t <= 5500; t += 500) an.actualizar([det(2, 300, 600)], cal, t);
  const st = an.estadisticasPorClase(6000);
  assert.ok(Math.abs(st.cars.media - 9) < 1, `media=${st.cars.media}`);
  assert.ok(st.cars.p85 >= 17);
  assert.ok(st.cars.quietoMedio > 2);
  assert.equal(st.cars.objetos, 2);
});

test('flujo por minuto agrupa cruces y velocidades', () => {
  const an = new Analitica();
  an.registrarCruce('2026-12-18T10:00', 30);
  an.registrarCruce('2026-12-18T10:00', 50);
  an.registrarCruce('2026-12-18T10:01', null);
  const f = an.flujoPorMinuto();
  assert.equal(f.length, 2);
  assert.equal(f[0].cruces, 2);
  assert.equal(f[0].vMedia, 40);
  assert.equal(f[1].vMedia, null);
});

/* ── Semáforos ─────────────────────────────────────────────────────────── */

test('semáforo: rojo → verde con suavizado temporal', () => {
  const s = new Semaforo(1, [0, 0, 20, 20]);
  const rojo = ctxSolido(255, 0, 0), verde = ctxSolido(0, 200, 0);
  assert.equal(s.muestrear(rojo, 1000), 'oscuro');    // racha 1
  assert.equal(s.muestrear(rojo, 1400), 'rojo');      // racha 2
  assert.equal(s.muestrear(verde, 1700), 'rojo');     // candidato, racha 1
  assert.equal(s.muestrear(verde, 2100), 'verde');    // racha 2
  assert.equal(s.estadoEn(1900), 'rojo');
  assert.equal(s.estadoEn(2200), 'verde');
  assert.equal(s._timeline.length, 2);
});

test('semáforo: ámbar y oscuro', () => {
  const s = new Semaforo(1, [0, 0, 20, 20]);
  const ambar = ctxSolido(255, 165, 0), gris = ctxSolido(120, 120, 120);
  s.muestrear(ambar, 1000);
  assert.equal(s.muestrear(ambar, 1400), 'ambar');
  s.muestrear(gris, 1800);
  assert.equal(s.muestrear(gris, 2200), 'oscuro');
});

test('semáforo: ROI y segundos por estado', () => {
  const s = new Semaforo(1, [10, 10, 30, 30]);
  assert.ok(s.contiene(20, 20));
  assert.ok(!s.contiene(5, 5));
  assert.ok(s.solapa([0, 0, 50, 50]));
  const rojo = ctxSolido(255, 0, 0), verde = ctxSolido(0, 200, 0);
  s.muestrear(rojo, 1000); s.muestrear(rojo, 1400);
  s.muestrear(verde, 3000); s.muestrear(verde, 3400);
  const t0 = s._timeline[0].t, t1 = s._timeline[1].t;
  assert.ok(s.segundos(t0, t1, 'rojo') >= 0);
  assert.ok(s.segundos(t1, t1 + 5000, 'verde') >= 4.9);
});

/* ── Registro ──────────────────────────────────────────────────────────── */

test('csvEventos añade velocidad, mundo y semáforo', () => {
  const log = [{
    fecha: '2026-12-18', hora: '10:00:01', tipo: 'cars', direccion: 0,
    total_tipo: 1, total_dir0: 1, total_dir1: 0, ubicacion: 'Madrid',
    latitude: 40.4, longitude: -3.7, sesion_id: 's1', trackId: 3, gate: 1,
    origin: '', seconds: '', velocidad: 32.5, mundoX: 4.2, mundoY: 11.8,
    estado: 'moviendo', semaforo: 'verde',
  }];
  const csv = csvEventos(log);
  const lineas = csv.split('\n');
  assert.equal(lineas.length, 2);
  assert.ok(lineas[0].endsWith('semaforo'));
  assert.ok(lineas[1].includes('32.5') && lineas[1].includes('4.2') && lineas[1].includes('"verde"'));
});

test('csvRecorridos y jsonSesion exportan el registro completo', () => {
  const cal = cal48();
  const an = new Analitica();
  for (let t = 0; t <= 1000; t += 500) an.actualizar([det(1, 100 + 120 * t / 500, 600)], cal, t);
  const csv = csvRecorridos(an.objetos, 's1');
  assert.equal(csv.split('\n').length, 4);   // cabecera + 3 puntos

  const s = new Semaforo(1, [0, 0, 10, 10]);
  s.roiNorm = [0, 0, 0.1, 0.1];
  s._timeline.push({ t: 500, estado: 'rojo' });
  const json = JSON.parse(jsonSesion({
    sesionId: 's1', fecha: '2026-12-18', ubicacion: { name: 'Madrid' },
    calibracion: cal.aJSON(), config: { categorias: ['cars'] },
    contadores: { cars: { in: 1, out: 0, total: 1 } },
    recorridos: new Map([['1,2,cars', 3]]),
    semáforos: [s], analitica: an,
  }));
  assert.equal(json.sesion_id, 's1');
  assert.equal(json.objetos.length, 1);
  assert.equal(json.objetos[0].id, 1);
  assert.ok(json.objetos[0].puntos.length >= 3);
  assert.equal(json['semáforos'][0].timeline[0].estado, 'rojo');
  assert.equal(json.recorridos[0].viajes, 3);
});