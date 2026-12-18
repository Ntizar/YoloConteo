// Descarga durante el despliegue. El navegador solo solicita modelos locales.
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
const url = 'https://huggingface.co/onnx-community/yolo26n-ONNX/resolve/main/onnx/model.onnx';
try {
  const response = await fetch(url, {signal: AbortSignal.timeout(45000)});
  if (!response.ok) throw Error(response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !==
      'cda08d9440217e243e075ee839f40383c59b3f973e493f9f6c7452922a69436e')
    throw Error('SHA-256 inesperado');
  await writeFile('web/yolo26n.onnx',bytes);
  console.log('YOLO26n verificado');
} catch (error) {
  console.warn('Se mantiene YOLOv8n',error.message);
}
