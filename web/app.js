/**
 * app.js — YoloConteo v2 Web — Aplicación principal
 *
 * Orquesta: cámara → detección ONNX → tracking → conteo → dibujo → UI
 * Todo se ejecuta en el navegador del usuario. Sin servidor.
 */

'use strict';

/* ══════════════════════════════════════════════════════════════════════════════
   Estado global
   ══════════════════════════════════════════════════════════════════════════════ */

const state = {
  running:  false,
  paused:   false,
  fps:      0,
  backend:  'none',
  location: { name: '', lat: null, lng: null },
  sessionId: '',
  crossLog: [],   // Historial de cruces para CSV
};

/* ── Detección de móvil y config adaptativa ───────────────────────────────── */

const IS_MOBILE = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)
                  || ('ontouchstart' in window && screen.width < 1024);

let detector, tracker, counter, analitica;
let calibracion;              // Calibracion (homografía imagen→suelo)
let semaforos = [];           // Semaforo[]
let semaforosNorm = [];       // ROIs normalizadas persistidas
let semaforosAuto = true;     // YOLO propone semáforos
let umbralQuieto = 3;         // km/h
let modo = 'barra';           // 'barra' (una línea) | 'accesos' (varios ramales / rotonda)
let guiaGates = () => {};     // actualiza la guía de edición (la define configureGates)
let video, canvas, ctx;
let map, mapMarker;

const LS_CAL = 'yoloconteo.calibracion';
const LS_SEM = 'yoloconteo.semaforos';
const LS_CFG = 'yoloconteo.config';


/* ── Helpers DOM ──────────────────────────────────────────────────────────── */

const $ = (id) => document.getElementById(id);
const show = (el) => { if (el) el.style.display = ''; };
const hide = (el) => { if (el) el.style.display = 'none'; };


/* ══════════════════════════════════════════════════════════════════════════════
   Inicialización
   ══════════════════════════════════════════════════════════════════════════════ */

document.addEventListener('DOMContentLoaded', async () => {
  applyStoredTheme();
  bindEvents();
  detector = new Detector();
  tracker = new Tracker();
  counter = new Counter({onCross:logCross,categories:Object.keys(CAT_LABELS)});
  analitica = new Analitica();
  calibracion = new Calibracion();
  cargarPersistencia();
  setupPanel();
  aplicarModo();
  updateUI();
  enumerateCameras();
  if (typeof ort==='undefined' && document.readyState!=='complete')
    await new Promise(resolve=>window.addEventListener('load',resolve,{once:true}));
  await initDetector();
});


async function initDetector() {
  const overlay = $('loading-overlay');
  const text    = $('loading-text');

  show(overlay);
  try {
    const progress = msg => { text.textContent = msg; };
    let name = 'YOLO26n';
    try {
      const controller = new AbortController();
      const timer = setTimeout(()=>controller.abort(), 15000);
      let bytes;
      try {
        let response = await fetch('yolo26n.onnx',{signal:controller.signal});
        if (!response.ok) {
          progress('Descargando YOLO26n…');
          response = await fetch('https://huggingface.co/onnx-community/yolo26n-ONNX/resolve/main/onnx/model.onnx',
            {signal:controller.signal,credentials:'omit'});
        }
        if (!response.ok) throw Error(response.status);
        bytes = new Uint8Array(await response.arrayBuffer());
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
        const hash = Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('');
        if (hash !== 'cda08d9440217e243e075ee839f40383c59b3f973e493f9f6c7452922a69436e')
          throw Error('SHA-256 inesperado');
      } finally {
        clearTimeout(timer);
      }
      await detector.init(bytes, progress);
    } catch (error) {
      console.warn('Modelo de respaldo',error);
      name = 'YOLOv8n';
      await detector.init('yolov8n.onnx',progress);
    }
    $('model').textContent = name + ' · ' + detector.backend.toUpperCase();
    $('btn-start').disabled=false;
    state.backend = detector.backend;
    const badge = $('backend-badge');
    if (badge) badge.textContent = detector.backend.toUpperCase();

  } catch (e) {
    if (text) text.textContent = `Error cargando modelo: ${e.message}`;
    console.error('[initDetector] Error:', e);
    $('model').textContent = 'No se pudo cargar el detector. Comprueba la conexión y recarga.';
    $('btn-start').disabled = true;
    hide(overlay);
    return;
  }
  hide(overlay);
}


/* ── Enumerar cámaras ─────────────────────────────────────────────────────── */

async function enumerateCameras() {
  const select = $('camera-select');
  if (!select) return;

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cameras = devices.filter(d => d.kind === 'videoinput');

    cameras.filter(c=>c.deviceId).forEach((cam,i)=>{
      select.add(new Option(cam.label || 'Cámara '+(i+1),cam.deviceId));
    });
  } catch (e) {
    console.warn('No se pudieron enumerar cámaras:', e.message);
  }
}


/* ══════════════════════════════════════════════════════════════════════════════
   Control de cámara y pipeline
   ══════════════════════════════════════════════════════════════════════════════ */

async function startCamera() {
  const select  = $('camera-select');
  const source  = select ? select.value : '0';

  // Construir constraints según el tipo de fuente
  let constraints;
  // En móvil pedir resolución más baja para reducir carga
  const idealW = 960;
  const idealH = 720;

  if (source === 'environment' || source === 'user') {
    constraints = {
      video: {
        facingMode: source === 'environment' ? { ideal: 'environment' } : 'user',
        width: { ideal: idealW }, height: { ideal: idealH },
      },
    };
  } else {
    constraints = {
      video: {
        deviceId: { exact: source },
        width: { ideal: idealW }, height: { ideal: idealH },
      },
    };
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);

    video = document.createElement('video');
    video.srcObject    = stream;
    video.autoplay     = true;
    video.playsInline  = true;
    video.muted        = true;
    await video.play();

    // Esperar a que el vídeo tenga dimensiones
    await new Promise(r => {
      if (video.videoWidth > 0) return r();
      video.onloadedmetadata = () => r();
    });

    const vw = video.videoWidth;
    const vh = video.videoHeight;

    canvas = $('video-canvas');
    canvas.width  = vw;
    canvas.height = vh;
    ctx = canvas.getContext('2d');

    counter.setFrameSize(vw, vh);
    if (calibracion.puntosNorm) calibracion.rehidratar(vw, vh);
    rehidratarSemaforos(vw, vh);
    state.sessionId = new Date().toISOString().slice(0, 19).replace(/[:-]/g, '');
    state.crossLog  = [];

    return true;
  } catch (e) {
    stopCamera();
    showAlert(`Error de cámara: ${e.message}`, 'danger');
    return false;
  }
}

function stopCamera() {
  if (video && video.srcObject) {
    video.srcObject.getTracks().forEach(t => t.stop());
    video.srcObject = null;
  }
  video = null;

  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawNoSignal();
  }
}


/* ══════════════════════════════════════════════════════════════════════════════
   Loop de detección principal
   ══════════════════════════════════════════════════════════════════════════════ */

let _loopRunning = false;
let epoch = 0, lastSample = 0;
const snapshot = document.createElement('canvas');
let editing = false, first = null, editMode = 'gates', puntosCalib = [];

async function detectionLoop() {
  if (!state.running) { _loopRunning = false; return; }
  _loopRunning = true;
  const token = epoch;
  const now = performance.now();
  if (!state.paused && !document.hidden && video?.readyState >= 2 &&
      now-lastSample >= (IS_MOBILE ? 90 : 50)) {
    try {
      if (canvas.width!==video.videoWidth || canvas.height!==video.videoHeight) {
        throw Error('Ha cambiado el encuadre. Revisa los accesos antes de reiniciar.');
      }
      if (snapshot.width!==canvas.width || snapshot.height!==canvas.height) {
        snapshot.width=canvas.width;
        snapshot.height=canvas.height;
      }
      snapshot.getContext('2d').drawImage(video,0,0);
      const detections = await detector.detect(snapshot,canvas.width,canvas.height);
      if (token===epoch && state.running && !state.paused) {
        const tracked=tracker.update(detections,now);
        const visibles=tracked.filter(d=>CATEGORIES.includes(d.categoria));
        if (!editing) counter.process(visibles);
        analitica.actualizar(visibles,calibracion,now);
        muestrearSemaforos(now);
        asistirSemaforos(tracked,now);
        ctx.drawImage(snapshot,0,0);
        drawAnnotations(ctx,tracked);
        state.fps=lastSample ? Math.round(1000/(now-lastSample)) : 0;
        lastSample=now;
        $('fps-badge').textContent=state.fps+' fps';
        $('live').textContent=tracked.length+' visibles';
      }
    } catch (error) {
      if (token===epoch) {
        stopCounting();
        showAlert(error.message,'danger',6000);
      }
    }
  }
  setTimeout(()=>requestAnimationFrame(detectionLoop), detector.backend==="wasm" ? 65 : 16);
}

function drawAnnotations(ctx, tracked) {
  ctx.save();
  ctx.lineWidth=Math.max(3,canvas.width/240);
  ctx.strokeStyle=ctx.fillStyle='#39f8da';
  ctx.shadowColor='#000';
  ctx.shadowBlur=4;
  for (const {id,x,y,dx,dy,nx,ny} of counter.segments()) {
    ctx.beginPath();
    ctx.moveTo(x,y);
    ctx.lineTo(x+dx,y+dy);
    ctx.stroke();
    ctx.save();
    ctx.translate(x+dx/2,y+dy/2);
    ctx.font='bold '+Math.max(20,canvas.width/32)+'px system-ui';
    ctx.fillText('A'+id,6,-10);
    ctx.rotate(Math.atan2(ny,nx));
    ctx.beginPath();
    ctx.moveTo(32,0);ctx.lineTo(0,-12);ctx.lineTo(0,12);ctx.fill();
    ctx.restore();
  }
  if (first) {
    ctx.beginPath();ctx.arc(first[0]*canvas.width,first[1]*canvas.height,10,0,2*Math.PI);ctx.fill();
  }
  ctx.restore();

  // ── Rejilla de calibración proyectada sobre el suelo ──
  if (calibracion.activa) {
    const paso = _pasoRejilla(calibracion.ancho);
    ctx.save();
    ctx.strokeStyle = 'rgba(57,248,218,.30)';
    ctx.lineWidth = 1;
    for (const [x1,y1,x2,y2] of calibracion.homografia.rejilla(calibracion.ancho,calibracion.fondo,paso)) {
      ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();
    }
    ctx.restore();
  }

  // ── Puntos de calibración en edición ──
  if (editMode==='calibrar') {
    ctx.save();
    ctx.fillStyle='#fbbf24';
    puntosCalib.forEach(([x,y],i)=>{
      ctx.beginPath();ctx.arc(x,y,9,0,2*Math.PI);ctx.fill();
      ctx.fillStyle='#05080d';
      ctx.font='bold 12px system-ui';
      ctx.fillText(String(i+1),x-4,y+4);
      ctx.fillStyle='#fbbf24';
    });
    ctx.restore();
  }

  // ── ROIs de semáforos ──
  for (const s of semaforos) {
    const [x1,y1,x2,y2]=s.roi;
    ctx.save();
    ctx.strokeStyle=s.provisional?'rgba(255,93,93,.55)':'#ff5d5d';
    ctx.lineWidth=2;
    ctx.setLineDash(s.provisional?[6,4]:[]);
    ctx.strokeRect(x1,y1,x2-x1,y2-y1);
    ctx.setLineDash([]);
    const color={rojo:'#ff5d5d',ambar:'#fbbf24',verde:'#32bc91',oscuro:'#93a9bd'}[s.estado];
    ctx.fillStyle=color;
    ctx.font='bold 14px system-ui';
    ctx.fillText('S'+s.id+' '+(SEMAFORO_ETIQUETAS[s.estado]||'').slice(0,6),x1,Math.max(14,y1-6));
    ctx.restore();
  }

  // ── Detecciones ────────────────────────────────────────────────────
  for (const det of tracked) {
    const [x1, y1, x2, y2] = det.bbox;
    const color = det.color;

    ctx.beginPath();
    if (showTrails) for (const [x,y] of det.track.path) ctx.lineTo(x,y);
    ctx.strokeStyle=color;
    ctx.lineWidth=3;
    ctx.stroke();
    // Bbox
    ctx.strokeStyle = color;
    ctx.lineWidth   = 2;
    ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);

    // Centro
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(det.center[0], det.center[1], 4, 0, Math.PI * 2);
    ctx.fill();

    // Etiqueta con fondo
    const label   = `${det.label} #${det.trackId} ${det.confidence.toFixed(2)}`;
    ctx.font      = 'bold 16px system-ui';
    const metrics = ctx.measureText(label);
    const lh      = 21;
    const ly      = Math.max(y1 - lh, 0);

    ctx.fillStyle = color;
    ctx.fillRect(x1, ly, metrics.width + 6, lh);
    ctx.fillStyle = '#000';
    ctx.fillText(label, x1 + 3, ly + 12);

    // Velocidad medida (bajo el bbox)
    const o = analitica.objetos.get(det.trackId);
    if (o && o.vEma != null) {
      const txt = o.vEma < umbralQuieto ? 'quieto' : o.vEma.toFixed(0)+' km/h';
      ctx.font = 'bold 14px system-ui';
      const mw = ctx.measureText(txt).width;
      const my = Math.min(y2 + 4, canvas.height - 20);
      ctx.fillStyle = 'rgba(5,8,13,.75)';
      ctx.fillRect(x1, my, mw + 8, 19);
      ctx.fillStyle = o.vEma < umbralQuieto ? '#93a9bd' : '#39f8da';
      ctx.fillText(txt, x1 + 4, my + 14);
    }
  }
}

function drawNoSignal() {
  if (!canvas || !ctx) return;
  ctx.fillStyle = '#111';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#555';
  ctx.font = '20px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Pulsa "Iniciar" para comenzar', canvas.width / 2, canvas.height / 2);
  ctx.textAlign = 'start';
}


/* ══════════════════════════════════════════════════════════════════════════════
   Actualización de UI
   ══════════════════════════════════════════════════════════════════════════════ */

const classes=Object.values(COCO_CLASSES);
const CAT_LABELS=Object.fromEntries(classes.map(c=>[c.key,c.label]));
const profiles={
  base:['persons','bicycles','cars','motorcycles','buses','trucks'],
  road:['cars','motorcycles','buses','trucks','bicycles'],
  walk:['persons','bicycles','dogs','skateboards'],
  all:Object.keys(CAT_LABELS)
};
let CATEGORIES=profiles.base, showTrails=true;
let elapsed=0, started=null;
function clock(active) {
  const now=performance.now();
  if (started!==null) elapsed+=now-started;
  started=active?now:null;
  renderClock();
}
function renderClock() {
  const sec=Math.floor((elapsed+(started===null?0:performance.now()-started))/1000);
  $('timer').textContent=[Math.floor(sec/3600),Math.floor(sec/60)%60,sec%60].map(n=>String(n).padStart(2,'0')).join(':');
}

function updateUI() {
  const counts = counter.getCounts();

  // FPS
  const fpsEl = $('fps-badge');
  if (fpsEl) fpsEl.textContent = state.running ? `${state.fps} fps` : "— fps";

  // Contadores por categoría
  let totalIn = 0, totalOut = 0;

  CATEGORIES.forEach((cat) => {
    const c     = counts[cat] || { in: 0, out: 0, total: 0 };
    totalIn+=c.in;
    totalOut+=c.out;
  });

  // Totales globales
  const gIn  = $('global-in');
  const gOut = $('global-out');
  const gTot = $('global-total');
  if (gIn)  gIn.textContent  = totalIn;
  if (gOut) gOut.textContent = totalOut;
  if (gTot) gTot.textContent = totalIn + totalOut;

  // Tabla resumen
  updateTable(counts);
  const trips=[...counter.routes.values()].reduce((a,b)=>a+b,0);
  $('trips').textContent=trips+(trips===1?' viaje':' viajes');
  $('routes').replaceChildren();
  if (!counter.routes.size) $('routes').textContent='Sin entradas enlazadas con una salida.';
  for (const [key,n] of counter.routes) {
    const [a,b,cat]=key.split(',');
    const row=document.createElement('p');
    row.textContent='A'+a+' → A'+b+' · '+CAT_LABELS[cat]+' · '+n;
    $('routes').append(row);
  }

  // Slider de línea (no actualizar si se está arrastrando)
  const slider = $('line-slider');
  if (slider && !slider.matches(':active')) {
    slider.value = Math.round(counter.linePos * 100);
  }
}

function updateStatusUI(status) {
  clock(status==='running' && !editing);
  $('video-canvas').hidden=!state.running;
  $('example').hidden=state.running;
  $('add').disabled=!state.running;
  $('btn-calibrar').disabled=!state.running;
  $('btn-semaforo').disabled=!state.running;
  $('btn-auto').disabled=!state.running;
  $('flip').disabled=$('undo').disabled=!counter.gates.length;
  if (!state.running) {
    $('live').textContent='';
    $('fps-badge').textContent='— fps';
    $('simple').hidden=!!counter.gates.length;
    $('guide').textContent = modo==='accesos'
      ? 'Inicia la cámara fija y comprueba los accesos antes de medir.'
      : 'Inicia la cámara fija. La barra vertical ya está lista: mueve el deslizador hasta que cruce la calzada.';
    updateAnaliticaUI();
  }
  const btnStart = $('btn-start');
  const btnPause = $('btn-pause');
  const btnStop  = $('btn-stop');
  const badge    = $('status-badge');

  if (!btnStart) return;

  if (status === 'running') {
    btnStart.disabled = true;
    btnPause.disabled = false;
    btnStop.disabled  = false;
    btnPause.textContent = 'Pausar';
    if (badge) { badge.textContent = 'Activo'; badge.className = 'badge badge-success no-dot'; }
  } else if (status === 'paused') {
    btnStart.disabled = true;
    btnPause.disabled = false;
    btnStop.disabled  = false;
    btnPause.textContent = 'Reanudar';
    if (badge) { badge.textContent = 'Pausado'; badge.className = 'badge badge-warning no-dot'; }
  } else {
    btnStart.disabled = false;
    btnPause.disabled = true;
    btnStop.disabled  = true;
    btnPause.textContent = 'Pausar';
    if (badge) { badge.textContent = 'Detenido'; badge.className = 'badge badge-glass no-dot'; }
  }
}

function updateTable(counts) {
  const tbody = $('summary-tbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  CATEGORIES.forEach((cat) => {
    const c  = counts[cat] || { in: 0, out: 0, total: 0 };
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><i style="background:${classes.find(c=>c.key===cat).color}"></i>${CAT_LABELS[cat]}</td>
      <td class="text-blue">${c.in}</td>
      <td class="text-orange">${c.out}</td>
      <td><strong>${c.total}</strong></td>`;
    tbody.appendChild(tr);
  });
}


/* ══════════════════════════════════════════════════════════════════════════════
   Controles
   ══════════════════════════════════════════════════════════════════════════════ */

async function startCounting() {
  if (state.running) return;

  showAlert('Iniciando cámara…', 'info', 2000);
  if (state.crossLog.length && !confirm('La nueva sesión borrará los resultados. ¿Continuar?')) return;
  $('btn-start').disabled=true;
  const ok = await startCamera();
  if (!ok) { $('btn-start').disabled=false; return; }
  clearStudy();
  video.srcObject.getVideoTracks()[0].onended=stopCounting;
  $('video-card').scrollIntoView({block:'nearest'});
  $('camera-select').disabled=true;

  state.running = true;
  state.paused  = false;
  updateStatusUI('running');

  // Mostrar sección de vídeo
  show($('video-section'));

  if (!_loopRunning) detectionLoop();
}

function pauseCounting() {
  if (!state.running) return;
  epoch++;
  tracker.tracks.clear();
  lastSample=0;
  state.paused = !state.paused;
  updateStatusUI(state.paused ? 'paused' : 'running');
}

function stopCounting() {
  epoch++;
  $('camera-select').disabled=false;
  editing=false;
  first=null;
  $('add').textContent='+ Acceso';
  state.running = false;
  state.paused  = false;
  stopCamera();
  updateStatusUI('stopped');
}

function resetCounters() {
  if (!confirm('¿Reiniciar todos los contadores?')) return;
  clearStudy();
  showAlert('Contadores reiniciados', 'success');
}

function clearStudy() {
  elapsed=0;
  started=null;
  clock(state.running && !state.paused && !editing);
  epoch++;
  lastSample=0;
  analitica.reset();
  $('live').textContent='';
  counter.reset();
  tracker.reset();
  state.crossLog = [];
  updateUI();
}


/* ══════════════════════════════════════════════════════════════════════════════
   Slider de línea
   ══════════════════════════════════════════════════════════════════════════════ */

function onLineSlider(value) {
  const pos = parseInt(value, 10) / 100;
  $('line-val').textContent = value + '%';
  if (state.crossLog.length && !confirm('Cambiar la línea borra los resultados. ¿Continuar?')) {
    $('line-val').textContent=Math.round(counter.linePos*100)+'%';
    updateUI();
    return;
  }
  counter.linePos=pos;
  clearStudy();
}

/* ── Modo de aforo: una barra (por defecto) o varios accesos ─────────────── */

function aplicarModo() {
  const accesos = modo === 'accesos';
  const mb = $('modo-barra'), ma = $('modo-accesos');
  if (!mb || !ma) return;
  mb.classList.toggle('on', !accesos);
  ma.classList.toggle('on', accesos);
  mb.setAttribute('aria-pressed', String(!accesos));
  ma.setAttribute('aria-pressed', String(accesos));
  for (const id of ['add','flip','undo','btn-semaforo','btn-recorridos','origen-destino'])
    $(id).hidden = !accesos;
  $('ejemplo-barra').hidden = accesos;
  $('ejemplo-accesos').hidden = !accesos;
  $('ejemplo-pie').textContent = accesos ? 'Ejemplo · Varios accesos (glorieta)' : 'Ejemplo · Una barra';
  $('lbl-in').textContent = accesos ? 'Entradas' : '→ derecha';
  $('lbl-out').textContent = accesos ? 'Salidas' : '← izquierda';
  $('th-in').textContent = accesos ? 'Entran' : '→';
  $('th-out').textContent = accesos ? 'Salen' : '←';
}

function setModo(nuevo) {
  if (nuevo === modo) return;
  if (nuevo === 'barra' && counter.gates.length) {
    if (!confirm('«Una barra» quita los accesos dibujados y borra el aforo. ¿Continuar?')) return;
    counter.gates = [];
    editing = false; first = null; editMode = 'gates';
    clearStudy();
  }
  modo = nuevo;
  guardarConfig();
  aplicarModo();
  if (state.running) updateStatusUI(state.paused ? 'paused' : 'running');
  guiaGates();
  showAlert(modo === 'accesos'
    ? 'Varios accesos: añade un acceso por ramal con «+ Acceso».'
    : 'Una barra: todo lo que la cruza ya cuenta.', 'info');
}

function configureGates() {
  function guiaBase() {
    return modo==='accesos'
      ? 'Dibuja un acceso por ramal con «+ Acceso». La flecha marca la entrada; en una rotonda, apúntalas todas hacia el centro.'
      : 'La barra ya cuenta todo lo que la cruza. Mueve el deslizador para colocarla sobre la calzada.';
  }
  function guide() {
    clock(state.running && !state.paused && !editing);
    $('flip').disabled=$('undo').disabled=!counter.gates.length || editing;
    $('simple').hidden=counter.gates.length>0 || editing;
    $('add').textContent=editing&&editMode==='gates'?'Cancelar':'+ Acceso';
    $('btn-calibrar').textContent=editing&&editMode==='calibrar'?'Cancelar':'Calibrar';
    $('btn-semaforo').textContent=editing&&editMode==='semaforo'?'Cancelar':'+ Semáforo';
    $('guide').textContent=
      editing && editMode==='calibrar'
        ? (puntosCalib.length<4
            ? `Toca 4 puntos del suelo en este orden: izq-inf → der-inf → der-sup → izq-sup. (${puntosCalib.length+1}/4)`
            : 'Puntos recogidos. Introduce las medidas reales.')
        : editing && editMode==='semaforo'
          ? (first?'Toca la esquina opuesta.':'Toca una esquina del semáforo. Conteo suspendido.')
          : editing
            ? (first?'Toca el extremo final.':'Toca el primer extremo. Conteo suspendido.')
            : guiaBase();
    if (state.running && snapshot.width===canvas.width && snapshot.height===canvas.height) {
      ctx.drawImage(snapshot,0,0);
      drawAnnotations(ctx,[]);
    }
  }
  guiaGates = guide;
  function change(fn) {
    if (state.crossLog.length && !confirm('Editar accesos borra el aforo. ¿Continuar?')) return;
    fn();
    first=null;
    editing=false;
    editMode='gates';
    guide();
    clearStudy();
  }
  function toggleModo(m) {
    if (!state.running) return showAlert('Inicia la cámara primero');
    if (editing && editMode===m) { editing=false; editMode='gates'; first=null; puntosCalib=[]; }
    else {
      editing=true; editMode=m; first=null;
      if (m==='calibrar') puntosCalib=[];
      tracker.tracks.clear();
    }
    guide();
  }

  $('add').onclick=()=>toggleModo('gates');
  $('btn-calibrar').onclick=()=>toggleModo('calibrar');
  $('btn-semaforo').onclick=()=>toggleModo('semaforo');
  $('video-canvas').onclick=e=>{
    if (!editing) return;
    const r=e.currentTarget.getBoundingClientRect();
    const u=(e.clientX-r.left)/r.width, v=(e.clientY-r.top)/r.height;
    if (editMode==='calibrar') {
      puntosCalib.push([u*canvas.width, v*canvas.height]);
      if (puntosCalib.length<4) { guide(); return; }
      $('calibrar').showModal();
      return;
    }
    if (editMode==='semaforo') {
      const point=[u,v];
      if (!first) { first=point; guide(); return; }
      if (Math.hypot((first[0]-point[0])*canvas.width,(first[1]-point[1])*canvas.height)<12)
        return showAlert('Separa más las esquinas');
      const x1=Math.min(first[0],point[0])*canvas.width, x2=Math.max(first[0],point[0])*canvas.width;
      const y1=Math.min(first[1],point[1])*canvas.height, y2=Math.max(first[1],point[1])*canvas.height;
      first=null; editing=false; editMode='gates';
      const s=new Semaforo(semaforos.length+1,[x1,y1,x2,y2]);
      semaforos.push(s);
      guardarSemaforos();
      guide();
      updateSemaforosUI();
      showAlert('Semáforo S'+s.id+' marcado. Leyendo su color…','success');
      return;
    }
    const point=[u,v];
    if (!first) {first=point;guide();return;}
    if (Math.hypot(first[0]-point[0],first[1]-point[1])<.04)
      return showAlert('Separa más los extremos');
    change(()=>counter.gates.push([...first,...point]));
  };
  $('undo').onclick=()=>counter.gates.length && change(()=>counter.gates.pop());
  $('flip').onclick=()=>counter.gates.length && change(()=>{
    const [a,b,c,d]=counter.gates.pop();
    counter.gates.push([c,d,a,b]);
  });
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden && state.running && !state.paused) pauseCounting();
  });
}

/* ══════════════════════════════════════════════════════════════════════════════
   Calibración, semáforos y analítica
   ══════════════════════════════════════════════════════════════════════════════ */

function _pasoRejilla(ancho) {
  const raw=ancho/10;
  for (const p of [0.5,1,2,2.5,5,10,20,25,50,100]) if (p>=raw) return p;
  return Math.ceil(raw/100)*100;
}

function aplicarCalibracion() {
  const ancho=parseFloat(String($('calib-ancho').value).replace(',','.'));
  const fondo=parseFloat(String($('calib-fondo').value).replace(',','.'));
  if (!(ancho>0 && fondo>0)) {
    $('calib-error').textContent='Introduce ancho y fondo en metros.';
    return;
  }
  if (calibracion.fijar(puntosCalib,ancho,fondo,canvas.width,canvas.height)) {
    guardarCalibracion();
    $('calib-error').textContent='';
    showAlert(`Calibrado ${ancho}×${fondo} m · error ${calibracion.errorPx.toFixed(1)} px`,'success');
    if (calibracion.errorPx>20)
      showAlert('La rejilla no encaja bien: revisa los puntos o usa un rectángulo mayor','warning',6000);
  } else {
    $('calib-error').textContent='Puntos degenerados: toca cuatro esquinas bien separadas.';
    return;
  }
  editing=false; editMode='gates'; puntosCalib=[];
  guide();
  updateAnaliticaUI();
}

function quitarCalibracion() {
  if (!calibracion.activa) return showAlert('No hay calibración activa.');
  if (!confirm('¿Quitar la calibración? Las velocidades volverán a estar desactivadas.')) return;
  calibracion.quitar();
  try { localStorage.removeItem(LS_CAL); } catch {}
  guide();
  updateAnaliticaUI();
  showAlert('Calibración quitada','info');
}

/* ── Semáforos ─────────────────────────────────────────────────────────── */

function muestrearSemaforos(now) {
  if (!semaforos.length) return;
  const sctx=snapshot.getContext('2d');
  for (const s of semaforos) s.muestrear(sctx,now);
}

const _semaforoVisto=new Map();
function asistirSemaforos(tracked,now) {
  if (!semaforosAuto) return;
  let nuevos=0;
  for (const d of tracked) {
    if (d.categoria!=='semaforos') continue;
    const [x1,y1,x2,y2]=d.bbox;
    const m=Math.max(8,(x2-x1)*.25);
    const caja=[x1-m,y1-m,x2+m,y2+m];
    for (const s of semaforos) if (s.solapa(caja)) s._ultimaDet=now;
    if (semaforos.some(s=>s.solapa(caja))) continue;
    if (semaforos.filter(s=>s.provisional).length>=4) continue;
    // Estabilidad: dos detecciones seguidas en la misma zona
    const clave=Math.round((x1+x2)/2/48)+','+Math.round((y1+y2)/2/48);
    _semaforoVisto.set(clave,(_semaforoVisto.get(clave)||0)+1);
    if (_semaforoVisto.get(clave)>=2) {
      const s=new Semaforo(semaforos.length+1,caja,true);
      s._ultimaDet=now;
      semaforos.push(s);
      nuevos++;
    }
  }
  const antes=semaforos.length;
  semaforos=semaforos.filter(s=>!s.provisional || now-(s._ultimaDet||0)<10000);
  semaforos.forEach((s,i)=>s.id=i+1);
  if (nuevos || semaforos.length!==antes) { guardarSemaforos(); updateSemaforosUI(now); }
}

function updateSemaforosUI(ahora=performance.now()) {
  const sec=$('semaforos-section');
  if (!sec) return;
  sec.hidden=!semaforos.length;
  $('semaforos-count').textContent=semaforos.length+' ';
  const list=$('semaforos-list');
  list.replaceChildren();
  for (const s of semaforos) {
    const p=document.createElement('p');
    const ult=s._timeline[s._timeline.length-1];
    const hace=ult?Math.round((ahora-ult.t)/1000):null;
    p.textContent=`S${s.id} · ${SEMAFORO_ETIQUETAS[s.estado]}`+
      (hace!=null?' · hace '+hace+' s':'')+(s.provisional?' · auto':'');
    list.append(p);
  }
  if (!semaforos.length)
    list.textContent='Marca un semáforo con «+ Semáforo» o déjalo a la detección automática.';
}

/* ── Persistencia ──────────────────────────────────────────────────────── */

function guardarCalibracion() {
  try { localStorage.setItem(LS_CAL,JSON.stringify(calibracion.aJSON())); } catch {}
}
function guardarSemaforos() {
  if (!canvas) return;
  semaforosNorm=semaforos.map(s=>({roi:s.aNormalizados(canvas.width,canvas.height),provisional:s.provisional}));
  try { localStorage.setItem(LS_SEM,JSON.stringify(semaforosNorm)); } catch {}
}
function guardarConfig() {
  try { localStorage.setItem(LS_CFG,JSON.stringify({semaforosAuto,umbralQuieto,modo})); } catch {}
}
function rehidratarSemaforos(w,h) {
  semaforos=semaforosNorm.map((n,i)=>{
    const [a,b,c,d]=n.roi;
    return new Semaforo(i+1,[a*w,b*h,c*w,d*h],n.provisional);
  });
  _semaforoVisto.clear();
}
function cargarPersistencia() {
  try { const j=JSON.parse(localStorage.getItem(LS_CAL)); if (j) calibracion.deJSON(j); } catch {}
  try { const j=JSON.parse(localStorage.getItem(LS_SEM)); if (Array.isArray(j)) semaforosNorm=j; } catch {}
  try {
    const j=JSON.parse(localStorage.getItem(LS_CFG));
    if (j) { semaforosAuto=j.semaforosAuto!==false; umbralQuieto=j.umbralQuieto||3; }
  } catch {}
  try {
    const j=JSON.parse(localStorage.getItem(LS_CFG));
    if (j && j.modo==='accesos') modo='accesos';
  } catch {}
}

/* ── Panel de velocidad y atascos ──────────────────────────────────────── */

function updateAnaliticaUI() {
  const ahora=performance.now();
  const flujo=analitica.flujoPorMinuto();
  const ult=flujo[flujo.length-1];
  $('vel-flujo').textContent=ult?ult.cruces:0;
  $('vel-quietos').textContent=analitica.enQuieto(ahora);
  $('vel-cola').textContent=analitica.enCola(ahora);
  $('vel-registro').textContent=
    analitica.objetos.size+' objetos · '+analitica.puntosRegistrados()+' puntos registrados';
  const stats=analitica.estadisticasPorClase(ahora);
  const tbody=$('vel-tbody');
  if (tbody) {
    tbody.innerHTML='';
    CATEGORIES.forEach(cat=>{
      const s=stats[cat];
      const tr=document.createElement('tr');
      tr.innerHTML=`
        <td><i style="background:${classes.find(c=>c.key===cat).color}"></i>${CAT_LABELS[cat]}</td>
        <td>${s&&s.media!=null?s.media.toFixed(1):'—'}</td>
        <td>${s&&s.p85!=null?s.p85.toFixed(0):'—'}</td>
        <td>${s?s.quietoMedio.toFixed(0)+' s':'—'}</td>`;
      tbody.appendChild(tr);
    });
  }
  $('cal-note').textContent=calibracion.activa
    ? `Calibrado ${calibracion.ancho}×${calibracion.fondo} m · ${calibracion.errorPx.toFixed(1)} px`
    : 'Sin calibrar';
  updateSemaforosUI(ahora);
}

/* ── Análisis automático de la escena (visión por API) ─────────────────── */

async function analizarEscena() {
  if (!state.running) return showAlert('Inicia la cámara primero');
  if (!snapshot.width) return showAlert('Todavía no hay fotograma');

  const off=document.createElement('canvas');
  const escala=Math.min(1,800/snapshot.width);
  off.width=Math.round(snapshot.width*escala);
  off.height=Math.round(snapshot.height*escala);
  off.getContext('2d').drawImage(snapshot,0,0,off.width,off.height);
  const imagen=off.toDataURL('image/jpeg',0.75);

  showAlert('Analizando la escena… (hasta ~20 s)','info');
  const ctrl=new AbortController();
  const t=setTimeout(()=>ctrl.abort(),90000);
  let j;
  try {
    const r=await fetch('/api/vision',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({imagen}),signal:ctrl.signal});
    j=await r.json().catch(()=>null);
    if (!r.ok || !j || !j.ok) throw new Error((j&&j.error)||'HTTP '+r.status);
  } catch(e) {
    clearTimeout(t);
    return showAlert('Análisis automático: '+e.message,'warning',7000);
  }
  clearTimeout(t);

  const datos=j.datos, w=canvas.width, h=canvas.height;
  const aplicados=[];
  if (datos.suelo && datos.suelo.rectangulo) {
    puntosCalib=datos.suelo.rectangulo.map(([u,v])=>[u*w,v*h]);
    if (datos.suelo.ancho_m) $('calib-ancho').value=datos.suelo.ancho_m;
    if (datos.suelo.fondo_m) $('calib-fondo').value=datos.suelo.fondo_m;
    aplicados.push('suelo ('+datos.suelo.tipo+
      (datos.suelo.ancho_m?', '+datos.suelo.ancho_m+'×'+datos.suelo.fondo_m+' m':'')+')');
  }
  if (datos.accesos.length) {
    if (modo!=='accesos') aplicados.push(datos.accesos.length+' accesos (cámbialos en «Varios accesos»)');
    else if (!counter.gates.length) {
      for (const a of datos.accesos) counter.gates.push([a.p1[0]*w,a.p1[1]*h,a.p2[0]*w,a.p2[1]*h]);
      aplicados.push(datos.accesos.length+' accesos');
    } else aplicados.push(datos.accesos.length+' accesos propuestos (ya hay accesos)');
  }
  if (datos.semaforos.length) {
    for (const [[x1,y1],[x2,y2]] of datos.semaforos) {
      const s=new Semaforo(semaforos.length+1,
        [Math.min(x1,x2)*w,Math.min(y1,y2)*h,Math.max(x1,x2)*w,Math.max(y1,y2)*h],true);
      s._ultimaDet=performance.now();
      semaforos.push(s);
    }
    guardarSemaforos();
    aplicados.push(datos.semaforos.length+' semáforos');
  }
  updateSemaforosUI();
  if (puntosCalib.length===4) {
    editing=true; editMode='calibrar';
    $('calibrar').showModal();
    showAlert('Escena analizada: '+aplicados.join(' · ')+'. Revisa la rejilla y pulsa Calibrar.','success',7000);
  } else {
    showAlert('Escena analizada: '+(aplicados.join(' · ')||'nada útil'),'success',6000);
  }
}

/* ── Excel con la imagen de calibración incrustada ─────────────────────── */

function capturaCalibracion() {
  if (!canvas || !snapshot.width) return null;
  const off=document.createElement('canvas');
  off.width=canvas.width; off.height=canvas.height;
  const c=off.getContext('2d');
  c.fillStyle='#05080d'; c.fillRect(0,0,off.width,off.height);
  c.drawImage(snapshot,0,0);
  try { drawAnnotations(c,[]); } catch(e) {}
  return off.toDataURL('image/jpeg',0.8);
}

function dataUAEBytes(u) {
  const b=atob(u.split(',')[1]);
  const a=new Uint8Array(b.length);
  for (let i=0;i<b.length;i++) a[i]=b.charCodeAt(i);
  return a;
}

function filasEventos() {
  const filas=[['fecha','hora','tipo','direccion','total_tipo','total_dir0','total_dir1',
    'ubicacion','latitude','longitude','sesion_id','id_objeto','acceso','origen','duracion_s',
    'velocidad_kmh','mundo_x','mundo_y','estado','semaforo']];
  for (const r of state.crossLog)
    filas.push([r.fecha,r.hora,r.tipo,r.direccion,r.total_tipo,r.total_dir0,r.total_dir1,
      r.ubicacion,r.latitude,r.longitude,r.sesion_id,r.trackId,r.gate,r.origin,r.seconds,
      r.velocidad,r.mundoX,r.mundoY,r.estado,r.semaforo]);
  return filas;
}

function filasSesion() {
  const f=[['Campo','Valor'],
    ['Sesión',state.sessionId],
    ['Fecha',new Date().toLocaleString('es-ES')],
    ['Ubicación',state.location.name||''],
    ['Calibración',calibracion.activa
      ? `${calibracion.ancho}×${calibracion.fondo} m · error ${calibracion.errorPx.toFixed(1)} px`
      : 'sin calibrar'],
    ['Semáforos',semaforos.length
      ? semaforos.map(s=>'S'+s.id+': '+SEMAFORO_ETIQUETAS[s.estado]).join(' · ')
      : 'ninguno'],
    ['Umbral quieto',umbralQuieto+' km/h'],
    ['','','',''],
    ['Conteo por clase','Entradas','Salidas','Total'],
  ];
  CATEGORIES.forEach(cat=>{
    const c=counter.getCounts()[cat]||{in:0,out:0,total:0};
    f.push([CAT_LABELS[cat],c.in,c.out,c.total]);
  });
  return f;
}

function exportarExcel() {
  if (!state.crossLog.length && !analitica.objetos.size)
    return showAlert('Todavía no hay datos que exportar.');
  const imagen=capturaCalibracion();
  const hojaImg=imagen?{bytes:dataUAEBytes(imagen),anchoPx:canvas.width,altoPx:canvas.height}:null;
  let bytes;
  try {
    bytes=xlsxSesion({
      hojas:[
        {nombre:'Aforo',filas:filasEventos(),
         anchos:[12,10,12,10,11,11,11,14,10,11,16,9,8,8,11,13,9,9,11,10]},
        {nombre:'Sesión',filas:filasSesion(),anchos:[16,14,10,10]},
      ],
      imagen:hojaImg,
    });
  } catch(e) {
    return showAlert('Excel: '+e.message,'danger');
  }
  const blob=new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url; a.download='sesion_'+state.sessionId+'.xlsx'; a.click();
  URL.revokeObjectURL(url);
  showAlert('Excel exportado'+(hojaImg?' · con imagen de calibración':'')+' ✓','success');
}

/* ══════════════════════════════════════════════════════════════════════════════
   Registro de cruces y exportación CSV
   ══════════════════════════════════════════════════════════════════════════════ */

function logCross(categoria, direction, trackId, hit, origin) {
  const now    = new Date();
  const counts = counter.getCounts();
  const cat    = counts[categoria] || { in: 0, out: 0, total: 0 };
  const o      = analitica.objetos.get(trackId);
  const vel    = o?.vEma != null ? +o.vEma.toFixed(1) : '';

  const fila = {
    trackId, gate:hit.gate, origin:origin?.gate ?? '',
    seconds:origin ? ((hit.time-origin.time)/1000).toFixed(2) : '',
    fecha:       localDate(now),
    hora:        now.toTimeString().slice(0, 8),
    tipo:        categoria,
    direccion:   direction === 'in' ? 0 : 1,
    total_tipo:  cat.total,
    total_dir0:  Object.values(counts).reduce((s, c) => s + c.in, 0),
    total_dir1:  Object.values(counts).reduce((s, c) => s + c.out, 0),
    ubicacion:   state.location.name,
    latitude:    state.location.lat ?? '',
    longitude:   state.location.lng ?? '',
    sesion_id:   state.sessionId,
    velocidad:   vel,
    mundoX:      o?.mundo ? +o.mundo[0].toFixed(2) : '',
    mundoY:      o?.mundo ? +o.mundo[1].toFixed(2) : '',
    estado:      o?.vEma != null ? (o.vEma < umbralQuieto ? 'quieto' : 'moviendo') : '',
    semaforo:    semaforos.length ? [...new Set(semaforos.map(s=>s.estadoEn(hit.time)))].join('+') : '',
  };
  state.crossLog.push(fila);
  analitica.registrarCruce(fila.fecha+'T'+fila.hora.slice(0,5), vel===''?null:vel);
  updateUI();
}

function csvCell(value) {
  let s=String(value);
  if (typeof value==='string' && /^\s*[=+@-]/.test(s)) s="'"+s;
  return '"'+s.replaceAll('"','""')+'"';
}

function exportCSV() {
  const counts = counter.getCounts();
  const now    = new Date();
  const ts     = now.toISOString().slice(0, 19).replace(/[:-]/g, '');

  // ── Registros individuales (un row por cada cruce, con física) ──
  let csv = csvEventos(state.crossLog) + '\n';

  // ── Resumen por categoría al final ──
  csv += '\n';
  csv += 'fecha,hora,tipo,entrada,salida,total,ubicacion,latitude,longitude,sesion_id\n';
  let totalIn = 0, totalOut = 0;

  CATEGORIES.forEach(cat => {
    const c = counts[cat];
    totalIn  += c.in;
    totalOut += c.out;
    csv += [
      localDate(now),
      now.toTimeString().slice(0, 8),
      cat, c.in, c.out, c.total,
      state.location.name,
      state.location.lat ?? '',
      state.location.lng ?? '',
      state.sessionId,
    ].map(csvCell).join(',') + '\n';
  });

  // Fila total
  csv += [
    localDate(now),
    now.toTimeString().slice(0, 8),
    'TOTAL', totalIn, totalOut, totalIn + totalOut,
    state.location.name,
    state.location.lat ?? '',
    state.location.lng ?? '',
    state.sessionId,
  ].map(csvCell).join(',') + '\n';

  download(csv,'conteo_'+ts+'.csv');
}

function download(texto,nombre) {
  const json=nombre.endsWith('.json');
  const blob=new Blob(['\uFEFF'+texto],{type:json?'application/json;charset=utf-8;':'text/csv;charset=utf-8;'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url; a.download=nombre; a.click();
  URL.revokeObjectURL(url);

  showAlert((json?'JSON':'CSV')+' exportado ✓','success');
}

function exportRecorridos() {
  if (!analitica.objetos.size) return showAlert('Todavía no hay objetos registrados.');
  download(csvRecorridos(analitica.objetos,state.sessionId),'recorridos_'+state.sessionId+'.csv');
}

function exportJSON() {
  if (!analitica.objetos.size && !state.crossLog.length) return showAlert('Todavía no hay datos que exportar.');
  download(jsonSesion({
    sesionId:state.sessionId,
    fecha:new Date().toISOString(),
    ubicacion:state.location,
    calibracion:calibracion.activa?calibracion.aJSON():null,
    config:{categorias:CATEGORIES,umbral:detector.threshold,umbralQuieto,semaforosAuto,mostrarTrazas:showTrails},
    contadores:counter.getCounts(),
    recorridos:counter.routes,
    semáforos:semaforos,
    analitica,
  }),'sesion_'+state.sessionId+'.json');
}


/* ══════════════════════════════════════════════════════════════════════════════
   Ubicación / GPS / Mapa
   ══════════════════════════════════════════════════════════════════════════════ */

function initMap() {
  if (map) return map.invalidateSize();
  const mapEl = $('location-map');
  if (!mapEl || typeof L === 'undefined') return;

  map = L.map('location-map', {
    center: [40.4168, -3.7038],   // Madrid por defecto
    zoom: 13,
    zoomControl: true,
  });

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© OpenStreetMap',
    maxZoom: 19,
  }).addTo(map);

  // Click en el mapa para seleccionar ubicación
  map.on('click', (e) => {
    setMapMarker(e.latlng.lat, e.latlng.lng);
    state.location.lat = e.latlng.lat;
    state.location.lng = e.latlng.lng;
    updateLocationDisplay();

    // Reverse geocoding simple con Nominatim
    reverseGeocode(e.latlng.lat, e.latlng.lng);
  });

  // Fix: Leaflet necesita invalidateSize cuando el contenedor cambia
  setTimeout(() => map.invalidateSize(), 300);
}

function setMapMarker(lat, lng) {
  if (mapMarker) {
    mapMarker.setLatLng([lat, lng]);
  } else {
    mapMarker = L.marker([lat, lng], { draggable: true }).addTo(map);
    mapMarker.on('dragend', () => {
      const pos = mapMarker.getLatLng();
      state.location.lat = pos.lat;
      state.location.lng = pos.lng;
      updateLocationDisplay();
      reverseGeocode(pos.lat, pos.lng);
    });
  }
  map.setView([lat, lng], Math.max(map.getZoom(), 15));
}

async function reverseGeocode(lat, lng) {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`;
    const res = await fetch(url, { headers: { 'Accept-Language': 'es' } });
    const data = await res.json();
    if (data.display_name) {
      const name = data.display_name.split(',').slice(0, 3).join(',');
      state.location.name = name;
      const input = $('location-input');
      if (input) input.value = name;
      updateLocationDisplay();
    }
  } catch { /* Silently fail — reverse geocoding is optional */ }
}

function requestGPS() {
  if (!navigator.geolocation) {
    showAlert('GPS no disponible en este navegador', 'warning');
    return;
  }
  showAlert('Obteniendo ubicación GPS…', 'info', 3000);

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      state.location.lat = lat;
      state.location.lng = lng;

      if (map) {
        setMapMarker(lat, lng);
        reverseGeocode(lat, lng);
      }

      updateLocationDisplay();
      showAlert('Ubicación GPS actualizada ✓', 'success');
    },
    () => showAlert('No se pudo obtener GPS', 'danger'),
    { timeout: 10000, enableHighAccuracy: true },
  );
}

function setLocationManual() {
  const name = $('location-input')?.value?.trim();
  if (!name) return;
  state.location.name = name;
  updateLocationDisplay();
  showAlert(`Ubicación: ${name}`, 'success');
}

function updateLocationDisplay() {
  const el = $('location-display');
  if (!el) return;
  const { name, lat, lng } = state.location;
  let text = name || '—';
  if (lat !== null && lng !== null) text += ` (${lat.toFixed(5)}, ${lng.toFixed(5)})`;
  el.textContent = text;
}


/* ══════════════════════════════════════════════════════════════════════════════
   Tema
   ══════════════════════════════════════════════════════════════════════════════ */

function toggleTheme() {
  const html = document.documentElement;
  if (html.classList.contains('theme-light')) {
    html.classList.remove('theme-light');
    html.classList.add('theme-dark');
    localStorage.setItem('theme', 'dark');
  } else {
    html.classList.remove('theme-dark');
    html.classList.add('theme-light');
    localStorage.setItem('theme', 'light');
  }
}

function applyStoredTheme() {
  const stored = localStorage.getItem('theme');
  if (stored) document.documentElement.classList.add(`theme-${stored}`);
}


/* ══════════════════════════════════════════════════════════════════════════════
   Alertas
   ══════════════════════════════════════════════════════════════════════════════ */

function showAlert(message, type = 'info', duration = 3000) {
  const container = $('alert-container');
  if (!container) return;

  const iconMap = {
    info:    '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>',
    success: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/>',
    warning: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/>',
    danger:  '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z"/>',
  };

  const div = document.createElement('div');
  div.className = `alert alert-${type} animate-fade-up`;
  div.innerHTML = `
    <svg class="alert-icon" fill="none" viewBox="0 0 24 24" stroke="currentColor">${iconMap[type] || iconMap.info}</svg>
    <div class="alert-content"></div>
    <button class="alert-dismiss" onclick="this.parentElement.remove()">&times;</button>`;
  div.querySelector(".alert-content").textContent=message;
  container.appendChild(div);

  if (duration > 0) setTimeout(() => div.remove(), duration);
}


/* ══════════════════════════════════════════════════════════════════════════════
   Bind de eventos
   ══════════════════════════════════════════════════════════════════════════════ */

function bindEvents() {
  configureGates();
  $('btn-start')?.addEventListener('click', startCounting);
  $('btn-pause')?.addEventListener('click', pauseCounting);
  $('btn-stop')?.addEventListener('click', stopCounting);
  $('btn-reset')?.addEventListener('click', resetCounters);
  $('btn-export')?.addEventListener('click', exportCSV);
  $('btn-gps')?.addEventListener('click', requestGPS);
  $('btn-set-location')?.addEventListener('click', setLocationManual);
  $('btn-theme')?.addEventListener('click', toggleTheme);
  $('modo-barra')?.addEventListener('click', () => setModo('barra'));
  $('modo-accesos')?.addEventListener('click', () => setModo('accesos'));

  $('line-slider')?.addEventListener('change', (e) => onLineSlider(e.target.value));
}

function localDate(date) {
  return [date.getFullYear(),date.getMonth()+1,date.getDate()].map(n=>String(n).padStart(2,'0')).join('-');
}

function setupPanel() {
  setInterval(renderClock,1000);
  $('place').onclick=()=>{
    $('location').showModal();
    initMap();
    if (!map) $('location-map').textContent='Mapa no disponible. Puedes guardar el nombre del lugar.';
  };
  $('leaflet').onload=()=>{if ($('location').open) initMap();};
  $('close-location').onclick=()=>$('location').close();
  $('line-slider').oninput=e=>$('line-val').textContent=e.target.value+'%';
  const config=$('config');
  for (const {key,label} of classes) {
    const item=document.createElement('label');
    const input=document.createElement('input');
    input.type='checkbox';
    input.value=key;
    input.onchange=()=>$('profile').value='custom';
    item.append(input,label);
    $('classes').append(item);
  }
  const boxes=[...$('classes').querySelectorAll('input')];
  const check=keys=>boxes.forEach(b=>b.checked=keys.includes(b.value));
  $('profile').onchange=e=>{
    if (profiles[e.target.value]) check(profiles[e.target.value]);
  };
  $('confidence').oninput=()=>$('pct').textContent=$('confidence').value+' %';
  $('settings').onclick=()=>{
    check(CATEGORIES);
    $('profile').value=Object.keys(profiles).find(k=>profiles[k].length===CATEGORIES.length &&
        profiles[k].every(c=>CATEGORIES.includes(c))) || 'custom';
    $('confidence').value=Math.round(detector.threshold*100);
    $('confidence').oninput();
    $('trails').checked=showTrails;
    $('semaforos-auto').checked=semaforosAuto;
    $('umbral-quieto').value=umbralQuieto;
    $('umbral-val').textContent=umbralQuieto+' km/h';
    const locked=state.running;
    for (const el of [...boxes,$('profile'),$('confidence')]) el.disabled=locked;
    $('config-note').textContent=locked?'Detén la sesión para cambiar las clases o el umbral.':
      'Monopatines se refiere a tablas de skate. El modelo no distingue patinetes eléctricos.';
    config.showModal();
  };
  config.querySelector('form').onsubmit=e=>{
    if (e.submitter?.value!=='save') return;
    const keys=boxes.filter(b=>b.checked).map(b=>b.value);
    if (!keys.length) {
      e.preventDefault();
      $('config-note').textContent='Selecciona al menos una clase.';
      return;
    }
    const threshold=Number($('confidence').value)/100;
    if (threshold!==detector.threshold || keys.length!==CATEGORIES.length ||
        keys.some(k=>!CATEGORIES.includes(k))) {
      if (state.crossLog.length && !confirm('Cambiar el aforo borrará los resultados. ¿Continuar?')) {
        e.preventDefault();
        return;
      }
      CATEGORIES=keys;
      detector.threshold=threshold;
      clearStudy();
    }
    showTrails=$('trails').checked;
    semaforosAuto=$('semaforos-auto').checked;
    umbralQuieto=Number($('umbral-quieto').value)||3;
    analitica.umbralQuieto=umbralQuieto;
    guardarConfig();
  };
  $('umbral-quieto').oninput=e=>$('umbral-val').textContent=e.target.value+' km/h';
  $('interval').onclick=()=>{
    if (!state.crossLog.length) return showAlert('Todavía no hay cruces registrados.');
    $('periods').showModal();
  };
  $('periods').querySelector('form').onsubmit=e=>{
    if (e.submitter?.value!=='save') return;
    const minutes=Number($('minutes').value);
    const rows=groupCrossings(state.crossLog,minutes);
    const header='fecha,hora_inicio,minutos,acceso,clase,entradas,salidas,sesion_id';
    download([header,...rows.map(row=>row.map(csvCell).join(','))].join('\n'),
      'aforo_'+minutes+'min_'+state.sessionId+'.csv');
  };

  /* ── Ayuda, calibración, semáforos y registros ──────────────────────── */
  $('btn-ayuda').onclick=()=>$('ayuda').showModal();
  $('close-ayuda').onclick=()=>$('ayuda').close();
  $('btn-recorridos').onclick=exportRecorridos;
  $('btn-json').onclick=exportJSON;
  $('btn-auto').onclick=analizarEscena;
  $('btn-excel').onclick=exportarExcel;
  $('btn-quitar-cal').onclick=quitarCalibracion;
  $('calib-preset').onchange=e=>{
    const [a,f]=e.target.value.split(',');
    if (a) { $('calib-ancho').value=a; $('calib-fondo').value=f; }
  };
  $('calibrar').querySelector('form').onsubmit=e=>{
    if (e.submitter?.value!=='save') return;
    e.preventDefault();
    aplicarCalibracion();
    if (calibracion.activa) $('calibrar').close();
  };
  setInterval(()=>{ if (state.running) updateAnaliticaUI(); },1000);
}
