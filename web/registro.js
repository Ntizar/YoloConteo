'use strict';

/**
 * registro.js — Exportación del registro completo de una sesión
 *
 * «Mucho registro»: cada objeto trackeado deja serie de posiciones
 * (metros si hay calibración), velocidad y estado (moviendo/quieto),
 * además de los eventos de cruce. Tres formatos:
 *   · CSV de eventos (uno por cruce, con velocidad y mundo),
 *   · CSV de recorridos (uno por punto trackeado),
 *   · JSON de sesión (config + contadores + semáforos + objetos).
 *
 * Las funciones de formateo son puras para poder testearlas en Node.
 */

function csvCellR(value) {
  let s = String(value);
  if (typeof value === 'string' && /^\s*[=+@-]/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}

/**
 * CSV de eventos: una fila por cruce.
 * @param {object[]} crossLog filas de state.crossLog (con velocidad/mundo).
 */
function csvEventos(crossLog) {
  const head = 'fecha,hora,tipo,direccion,total_tipo,total_entrada,total_salida,' +
    'ubicacion,latitude,longitude,sesion_id,id_objeto,acceso,origen,duracion_s,' +
    'velocidad_kmh,mundo_x,mundo_y,estado,semaforo';
  const filas = crossLog.map(r => [
    r.fecha, r.hora, r.tipo, r.direccion,
    r.total_tipo, r.total_dir0, r.total_dir1,
    r.ubicacion, r.latitude, r.longitude, r.sesion_id,
    r.trackId, r.gate, r.origin, r.seconds,
    r.velocidad ?? '', r.mundoX ?? '', r.mundoY ?? '', r.estado ?? '',
    r.semaforo ?? '',
  ].map(csvCellR).join(','));
  return [head, ...filas].join('\n');
}

/**
 * CSV de recorridos: una fila por punto trackeado.
 * @param {Map} objetos analitica.objetos (trackId → registro).
 * @param {string} sesionId.
 */
function csvRecorridos(objetos, sesionId) {
  const head = 'sesion_id,id_objeto,clase,t_seg,x_m,y_m,vel_kmh,estado';
  const filas = [];
  for (const [id, o] of objetos) {
    for (const [t, x, y, v, estado] of o.puntos)
      filas.push([sesionId, id, o.clase, t, x ?? '', y ?? '', v ?? '', estado]
        .map(csvCellR).join(','));
  }
  return [head, ...filas].join('\n');
}

/**
 * JSON de sesión completa.
 * @param {object} datos {config, contadores, recorridos, semáforos, analitica, ubicacion, fecha}.
 */
function jsonSesion(datos) {
  const objetos = [];
  for (const [, o] of datos.analitica.objetos) {
    objetos.push({
      id: o.id, clase: o.clase,
      t_inicio_s: +((o.t0 - datos.analitica._tInicio) / 1000).toFixed(2),
      t_fin_s: +((o.tFin - datos.analitica._tInicio) / 1000).toFixed(2),
      v_media_kmh: o.vEma != null ? +o.vEma.toFixed(1) : null,
      v_max_kmh: +o.vMax.toFixed(1),
      quieto_s: +o.quietoS.toFixed(1),
      paradas: o.paradas,
      cruces: o.cruces,
      puntos: o.puntos,
    });
  }
  return JSON.stringify({
    sesion_id: datos.sesionId,
    fecha: datos.fecha,
    ubicacion: datos.ubicacion,
    calibracion: datos.calibracion,
    config: datos.config,
    contadores: datos.contadores,
    recorridos: [...datos.recorridos.entries()].map(([k, n]) => ({ acceso: k, viajes: n })),
    semáforos: datos.semáforos.map(s => ({
      id: s.id, provisional: s.provisional, estado: s.estado,
      roi_normalizado: s.roiNorm ?? null,
      timeline: s._timeline.map(p => ({ t_s: +(p.t / 1000).toFixed(2), estado: p.estado })),
    })),
    flujo_por_minuto: datos.analitica.flujoPorMinuto(),
    objetos,
  }, null, 1);
}

if (typeof module !== 'undefined') module.exports = { csvEventos, csvRecorridos, jsonSesion };