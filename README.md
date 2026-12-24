# YoloConteo

<div align="center">

![YOLO26](https://img.shields.io/badge/YOLO26n-ONNX-purple)
![WebGPU](https://img.shields.io/badge/WebGPU-Acelerado-orange)
![License](https://img.shields.io/badge/License-AGPL--3.0-blue)

**Cuenta personas y vehículos en tiempo real desde tu móvil o PC.**
**Abre un enlace, apunta la cámara y listo. Sin instalar nada.**

### [Probar la app en vivo](https://yolo-conteov2.vercel.app)

Creado por **David Antizar**

</div>

---

## ¿Qué es YoloConteo?

YoloConteo es una app web que **detecta y cuenta personas, coches, motos, bicicletas, autobuses y camiones** que cruzan una o varias líneas virtuales en la imagen de la cámara.

Lo que la hace especial:

- **Funciona 100% en el navegador** — no necesita servidor con GPU ni instalación.
- **Cualquier persona con el enlace puede usarla** desde el móvil o el PC.
- **La IA corre en tu dispositivo** usando la GPU local vía WebGPU (o WASM como fallback).
- **Desplegada en Vercel** — accesible desde cualquier lugar con una URL.

La web intenta cargar [YOLO26n](https://huggingface.co/onnx-community/yolo26n-ONNX) y utiliza YOLOv8n si el primero no se descarga o no se inicializa. El panel indica el modelo y el motor activos.

## Configurar una estación

En **Configurar aforo** selecciona movilidad general, carretera, acera y paseo o una selección propia. La configuración inicial mantiene las seis clases habituales. Además puedes activar trenes, barcos, aviones, perros, caballos y monopatines de tabla. Un monopatín de tabla no equivale a un patinete eléctrico. Las clases son detecciones independientes, por lo que un ciclista y su bicicleta pueden generar dos registros.

Ajusta el umbral de confianza antes de iniciar. El cronómetro indica tiempo activo y excluye pausas y edición de accesos. La ilustración inicial es un ejemplo. El análisis empieza al abrir la cámara.

**CSV por intervalos** agrupa los cruces por fecha y hora locales, acceso, clase y sentido en bloques de 5, 15, 30 o 60 minutos. Solo exporta bloques con observaciones. Un bloque parcial no representa una hora completa. El CSV general conserva los eventos individuales y los recorridos.

## Aforos en carretera, acera y rotonda

1. Fija la cámara y pulsa **Iniciar**. Mantén la pestaña visible. Al ocultarla se pausa el conteo.
2. **Una barra (por defecto).** Ya hay una barra vertical: mueve **Posición de la barra** hasta que cruce la calzada y listo. La flecha marca hacia dónde suma «→ derecha»; el otro sentido suma «← izquierda».
3. **Varios accesos (opcional).** Para una sección oblicua o una rotonda cambia a **Varios accesos**, pulsa **+ Acceso** y toca los dos extremos de cada sección. El primer acceso sustituye a la barra vertical.
4. En una rotonda cubre ambos sentidos de cada ramal. Apunta las flechas hacia el interior con **Invertir último**. Evita solapar accesos. Reinicia los contadores una vez terminado el montaje.
5. Cada paso hacia la flecha suma una entrada (0). El sentido opuesto suma una salida (1). Un recorrido completo suma dos cruces. Solo se enlaza la última entrada con la siguiente salida del mismo ID, incluidos retornos al mismo ramal.
6. Exporta antes de editar o cerrar. El CSV incluye hora local, ID temporal, acceso, origen y segundos entre cruces. Los recorridos se agrupan por clase. Las trazas en pantalla muestran las últimas 90 detecciones. No se archivan imágenes ni se identifican personas.

La cámara fija y el encuadre constante son importantes. Las pausas cortan los recorridos. Al cambiar de cámara vuelve a comprobar las líneas. Los ID caducan tras 1,5 s sin detección y se descartan cruces interpolados sobre huecos superiores a 1 s. La asociación por movimiento puede intercambiar ID en aglomeraciones.

| Objeto     | Emoji |
|------------|-------|
| Personas   | 👤    |
| Bicicletas | 🚲    |
| Coches     | 🚗    |
| Motos      | 🏍️    |
| Autobuses  | 🚌    |
| Camiones   | 🚛    |

El detector cubre 14 clases COCO (personas, bicicletas, coches, motos, buses, camiones, aviones, trenes, barcos, semáforos, perros, caballos y monopatines); los perfiles de aforo eligen cuáles suman.

---

## Velocidades, semáforos y atascos

Todo opcional, encima del conteo. La guía completa vive en la app (botón **?**).

**Calibración (km/h y metros).** Pulsa **Calibrar** y toca cuatro puntos del suelo en orden (esquina inferior izquierda → inferior derecha → superior derecha → superior izquierda, todos sobre el asfalto). Introduce las medidas reales del rectángulo (hay presets: carril, calzada, tramo de calle). Una **rejilla verde** se proyecta sobre el suelo para verificar el encaje: si no cuadra, repite con un rectángulo mayor. Con la calibración activa, cada objeto mide su velocidad con una línea base de 0,35–1,2 s (sin acumular jitter: un objeto parado da 0), y el registro guarda la posición de todos los objetos en metros.

**Semáforos.** Pulsa **+ Semáforo** y toca dos esquinas de la luz: la app lee su color cada 300 ms con suavizado de dos muestras (rojo / ámbar / verde). La detección automática también los propone cuando YOLO ve un semáforo (clase 9). Cada cruce del CSV lleva el estado del semáforo en ese instante: los cruces en rojo son los que saltaron.

**Atascos.** El panel **Velocidad y atascos** muestra en vivo: flujo por minuto, vehículos quietos ahora, vehículos **en cola** (parados más de 5 s), y por clase: velocidad media, **P85** y tiempo quieto medio. El umbral de «quieto» se ajusta en Ajustes (1–10 km/h).

**Registro.** Con cámara fija, cada objeto guarda su historial: posición en metros, velocidad y estado, podado a 800 puntos por objeto. Exportaciones: **CSV** (cada cruce con velocidad, posición, estado y semáforo), **CSV por intervalos** (aforo agrupado), **CSV recorridos** (la serie completa de posiciones), **JSON sesión** (config, contadores, semáforos, analítica y recorridos) y **Excel + imagen** (XLSX generado en el cliente con el aforo, la sesión y una captura del frame con la calibración incrustada).

**Análisis automático (✨ Auto).** Un modelo de visión (`nesi3-A3B` vía una función serverless de Vercel, con `nesi-vision`/nan como alternativas) analiza el frame y propone el rectángulo del suelo con sus medidas, los accesos y los semáforos. Se aplican como punto de partida: la rejilla proyectada verifica el encaje y todo queda editable a mano. La función `api/vision.js` necesita la clave en Vercel → Settings → Environment Variables (`NESI_API_KEY` o `NAN_API_KEY`).

**Límites.** La velocidad exige calibración y cámara fija; sin ella se muestra la velocidad aparente en píxeles/s. El semáforo necesita la luz visible y sin saturación. La rejilla proyectada es la forma más rápida de detectar una calibración mala.

Pruebas con `node --test tests/*.cjs`: `traffic.cjs` (tracking, aforo, recorridos) y `fisica.cjs` (homografía, calibración, velocidad, quietos, semáforos, CSV y JSON).

---

## Rendimiento

Los fps mostrados miden la frecuencia de análisis. Verifica una muestra manual por ramal, clase y sentido, especialmente con vista cenital, poca luz, objetos pequeños o tráfico rápido. Compara los recorridos completos con los observados antes de usar los resultados para dimensionar infraestructura. Sin calibración el sistema solo cuenta; con calibración estima velocidades y distancias físicas (ver la sección anterior).

Pruebas de seguimiento y aforo con Node.js 20 o superior mediante `node --test tests/traffic.cjs`.

---

## Ejecutar en local

### Windows

```
doble clic en iniciar.bat
```

### Cualquier SO

```bash
python start.py
```

### Servidor manual

```bash
python web/serve.py       # Puerto 8000
python web/serve.py 3000  # Puerto personalizado
```

Abre `http://localhost:8000` en Chrome o Edge.

---

## Despliegue en producción

Ejecuta `node prepare-model.mjs` desde la raíz antes de servir `web/` para incluir YOLO26n. En el despliegue estático, si falta el modelo local, el navegador lo descarga de Hugging Face sin credenciales y verifica su SHA-256. El script valida el SHA-256 antes de guardar el modelo. Si falla, la copia incluida de YOLOv8n sigue disponible. El navegador necesita conexión para las bibliotecas externas.

- **Vercel** (usado actualmente): conecta el repo, directorio de publicación `web/`, sin comando de compilación.
- **Netlify**: mismo proceso que Vercel.
- **GitHub Pages**: `git subtree push --prefix web origin gh-pages`

> HTTPS es obligatorio en producción para que funcionen la cámara y el GPS.

---

## Estructura del proyecto

```
YoloConteo/
├── web/                    # ★ App web — despliega esta carpeta
│   ├── index.html          #   Interfaz (Ntizar Design System)
│   ├── detector.js         #   YOLO26n y YOLOv8n, inferencia ONNX (WebGPU/WASM)
│   ├── tracker.js          #   Tracking por posición prevista
│   ├── counter.js          #   Conteo bidireccional por cruce de línea
│   ├── calibracion.js      #   Homografía imagen→suelo (DLT) y metros
│   ├── semaforo.js         #   Lectura de color de un ROI (rojo/ámbar/verde)
│   ├── analitica.js        #   Velocidades, quietos, colas y flujo
│   ├── registro.js         #   CSV de eventos, recorridos y JSON de sesión
│   ├── vision.js           #   Interpreta la respuesta del modelo de visión
│   ├── xlsx.js             #   XLSX mínimo con imagen incrustada (sin deps)
│   ├── app.js              #   Orquestación: cámara, UI, GPS, mapa, CSV
│   ├── station.css          #   Estilos
│   ├── yolov8n.onnx        #   Modelo YOLOv8n (~12 MB)
│   └── serve.py            #   Servidor local de desarrollo
├── api/
│   └── vision.js           #   Función Vercel: frame → escena (visión por API)
├── export_model.py         # Exporta yolov8n.pt → web/yolov8n.onnx
├── iniciar.bat             # Lanzador rápido Windows
├── start.py                # Lanzador cross-platform
├── test_counter.py         # Tests unitarios
└── test_api.py             # Tests de integración
```

---

## Licencia

Este proyecto está licenciado bajo **GNU Affero General Public License v3.0 (AGPL-3.0)**.

Esta licencia se aplica porque YoloConteo utiliza [YOLOv8 de Ultralytics](https://github.com/ultralytics/ultralytics), que se distribuye bajo AGPL-3.0.

### ¿Qué puedes hacer?

- Usar la app libremente para cualquier propósito (personal, académico, comercial).
- Estudiar, modificar y distribuir el código fuente.
- Desplegar tu propia instancia pública.

### ¿Qué obligaciones tienes?

- **Publicar el código fuente** de cualquier versión modificada que distribuyas o despliegues como servicio en red.
- Mantener los avisos de licencia y copyright.
- Licenciar tus modificaciones también bajo AGPL-3.0.

### Uso comercial sin AGPL

Si necesitas usar YOLOv8 en un producto comercial de código cerrado, Ultralytics ofrece una [licencia comercial](https://www.ultralytics.com/license). El resto del código de YoloConteo seguiría bajo AGPL-3.0.

Consulta el archivo [LICENSE](LICENSE) para el texto completo.
