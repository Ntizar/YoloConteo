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

let detector, tracker, counter;
let video, canvas, ctx;
let map, mapMarker;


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
  setupPanel();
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
let editing = false, first = null;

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
        const tracked=tracker.update(detections.filter(d=>CATEGORIES.includes(d.categoria)),now);
        if (!editing) counter.process(tracked);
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
  $('flip').disabled=$('undo').disabled=!counter.gates.length;
  if (!state.running) {
    $('live').textContent='';
    $('fps-badge').textContent='— fps';
    $('simple').hidden=!!counter.gates.length;
    $('guide').textContent='Inicia la cámara fija y comprueba los accesos antes de medir.';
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

function configureGates() {
  function guide() {
    clock(state.running && !state.paused && !editing);
    $('flip').disabled=$('undo').disabled=!counter.gates.length || editing;
    $('simple').hidden=counter.gates.length>0 || editing;
    $('add').textContent=editing?'Cancelar':'+ Acceso';
    $('guide').textContent=editing ?
      (first?'Toca el extremo final.':'Toca el primer extremo. Conteo suspendido.') :
      'La flecha marca la entrada. Para una rotonda, apunta todas hacia el centro.';
    if (state.running && snapshot.width===canvas.width && snapshot.height===canvas.height) {
      ctx.drawImage(snapshot,0,0);
      drawAnnotations(ctx,[]);
    }
  }
  function change(fn) {
    if (state.crossLog.length && !confirm('Editar accesos borra el aforo. ¿Continuar?')) return;
    fn();
    first=null;
    editing=false;
    guide();
    clearStudy();
  }
  $('add').onclick=()=>{
    if (!state.running) return showAlert('Inicia la cámara primero');
    editing=!editing;
    first=null;
    tracker.tracks.clear();
    guide();
  };
  $('video-canvas').onclick=e=>{
    if (!editing) return;
    const r=e.currentTarget.getBoundingClientRect();
    const point=[(e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height];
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
   Registro de cruces y exportación CSV
   ══════════════════════════════════════════════════════════════════════════════ */

function logCross(categoria, direction, trackId, hit, origin) {
  const now    = new Date();
  const counts = counter.getCounts();
  const cat    = counts[categoria] || { in: 0, out: 0, total: 0 };

  state.crossLog.push({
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
  });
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

  // ── Registros individuales (un row por cada cruce) ──
  let csv = 'fecha,hora,tipo,direccion,total_tipo,total_entrada,total_salida,ubicacion,latitude,longitude,sesion_id,id_objeto,acceso,origen,duracion_s\n';

  for (const row of state.crossLog) {
    csv += [
      row.fecha, row.hora, row.tipo, row.direccion,
      row.total_tipo, row.total_dir0, row.total_dir1,
      row.ubicacion, row.latitude, row.longitude, row.sesion_id,row.trackId,row.gate,row.origin,row.seconds,
    ].map(csvCell).join(',') + '\n';
  }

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

  download(csv,'conteo_'+ts);
}

function download(csv,name) {
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = name+'.csv';
  a.click();
  URL.revokeObjectURL(url);

  showAlert('CSV exportado ✓', 'success');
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
  };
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
      'aforo_'+minutes+'min_'+state.sessionId);
  };
}
