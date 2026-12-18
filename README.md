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
2. Para una sección vertical usa el deslizador. Para una sección oblicua o varios ramales, pulsa **+ Acceso** y toca los dos extremos de cada sección. El primer acceso sustituye a la línea vertical.
3. En una rotonda cubre ambos sentidos de cada ramal. Apunta las flechas hacia el interior con **Invertir último**. Evita solapar accesos. Reinicia los contadores una vez terminado el montaje.
4. Cada paso hacia la flecha suma una entrada (0). El sentido opuesto suma una salida (1). Un recorrido completo suma dos cruces. Solo se enlaza la última entrada con la siguiente salida del mismo ID, incluidos retornos al mismo ramal.
5. Exporta antes de editar o cerrar. El CSV incluye hora local, ID temporal, acceso, origen y segundos entre cruces. Los recorridos se agrupan por clase. Las trazas en pantalla muestran las últimas 90 detecciones. No se archivan imágenes ni se identifican personas.

La cámara fija y el encuadre constante son importantes. Las pausas cortan los recorridos. Al cambiar de cámara vuelve a comprobar las líneas. Los ID caducan tras 1,5 s sin detección y se descartan cruces interpolados sobre huecos superiores a 1 s. La asociación por movimiento puede intercambiar ID en aglomeraciones.

| Objeto     | Emoji |
|------------|-------|
| Personas   | 👤    |
| Bicicletas | 🚲    |
| Coches     | 🚗    |
| Motos      | 🏍️    |
| Autobuses  | 🚌    |
| Camiones   | 🚛    |

---

## Rendimiento

Los fps mostrados miden la frecuencia de análisis. Verifica una muestra manual por ramal, clase y sentido, especialmente con vista cenital, poca luz, objetos pequeños o tráfico rápido. Compara los recorridos completos con los observados antes de usar los resultados para dimensionar infraestructura. El sistema no estima velocidades ni distancias físicas.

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
│   ├── app.js              #   Orquestación: cámara, UI, GPS, mapa, CSV
│   ├── station.css          #   Estilos
│   ├── yolov8n.onnx        #   Modelo YOLOv8n (~12 MB)
│   └── serve.py            #   Servidor local de desarrollo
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
