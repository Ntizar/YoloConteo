/* tests/vision.cjs — interpretarEscena: extracción, validación y recorte */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function cargar(...nombres) {
  const ctx = { module: { exports: {} }, window: undefined, console };
  ctx.module.exports = {};
  for (const n of nombres) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'web', n), 'utf8');
    vm.runInNewContext(src, ctx, { filename: n });
  }
  return ctx.module.exports;
}

const { interpretarEscena } = cargar('vision.js');

const BUENA = JSON.stringify({
  suelo: { rectangulo: [[0.0, 1.0], [1.0, 1.0], [0.72, 0.72], [0.28, 0.72]], tipo: 'calzada', ancho_m: 13, fondo_m: 30 },
  accesos: [{ p1: [0.42, 0.72], p2: [0.30, 1.0] }, { p1: [0.58, 0.72], p2: [0.72, 1.0] }],
  semaforos: [[[0.228, 0.487], [0.25, 0.543]], [[0.652, 0.502], [0.664, 0.54]]],
});

test('JSON limpio → datos completos', () => {
  const r = interpretarEscena(BUENA);
  assert.equal(r.ok, true);
  assert.equal(r.datos.suelo.tipo, 'calzada');
  assert.equal(r.datos.suelo.rectangulo.length, 4);
  assert.equal(r.datos.accesos.length, 2);
  assert.equal(r.datos.semaforos.length, 2);
});

test('cercas de código ```json … ```', () => {
  const r = interpretarEscena('```json\n' + BUENA + '\n```');
  assert.equal(r.ok, true);
});

test('prosa antes y después del JSON', () => {
  const r = interpretarEscena('Aquí está el análisis:\n' + BUENA + '\nEspero que sirva.');
  assert.equal(r.ok, true);
  assert.equal(r.datos.suelo.ancho_m, 13);
});

test('basura → ok:false con crudo', () => {
  const r = interpretarEscena('El modelo dice que todo va bien, sin JSON.');
  assert.equal(r.ok, false);
  assert.ok(r.crudo);
});

test('vacío → ok:false', () => {
  assert.equal(interpretarEscena('').ok, false);
  assert.equal(interpretarEscena(null).ok, false);
});

test('JSON válido pero sin nada → ok:false', () => {
  const r = interpretarEscena('{"suelo":null,"accesos":[],"semaforos":[]}');
  assert.equal(r.ok, false);
});

test('acceso degenerado (p1≈p2) se descarta', () => {
  const r = interpretarEscena(JSON.stringify({
    accesos: [{ p1: [0.5, 0.2], p2: [0.505, 0.205] }, { p1: [0.3, 0.5], p2: [0.3, 0.9] }],
  }));
  assert.equal(r.ok, true);
  assert.equal(r.datos.accesos.length, 1);
});

test('coordenadas fuera de rango se acotan a 0-1', () => {
  const r = interpretarEscena(JSON.stringify({
    suelo: { rectangulo: [[-0.2, 1.4], [1.0, 1.0], [0.7, 0.7], [0.3, 0.7]] },
  }));
  assert.equal(r.ok, true);
  const [[x1, y1]] = r.datos.suelo.rectangulo;
  assert.equal(x1, 0); assert.equal(y1, 1);
});

test('medidas ausentes → null, tipo por defecto', () => {
  const r = interpretarEscena(JSON.stringify({
    suelo: { rectangulo: [[0, 1], [1, 1], [0.8, 0.7], [0.2, 0.7]] },
  }));
  assert.equal(r.ok, true);
  assert.equal(r.datos.suelo.tipo, 'calzada');
  assert.equal(r.datos.suelo.ancho_m, null);
});

test('semaforos malformados se descartan sin romper', () => {
  const r = interpretarEscena(JSON.stringify({
    accesos: [{ p1: [0.2, 0.4], p2: [0.2, 0.9] }],
    semaforos: [null, [[0.1, 0.1], [0.2, 0.2]], [[0.3, 0.3], 'x'], [0.5, 0.5]],
  }));
  assert.equal(r.ok, true);
  assert.equal(r.datos.semaforos.length, 1);
});