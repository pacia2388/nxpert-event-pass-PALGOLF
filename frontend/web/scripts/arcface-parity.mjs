import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';

const webRoot = fileURLToPath(new URL('../', import.meta.url));
const engineRoot = fileURLToPath(new URL('../../../facerog-engine/', import.meta.url));
const detector = 'det_10g.onnx';
const embedder = 'w600k_r50.onnx';
const runtime = 'ort-wasm-simd-threaded.jsep';
const { values, positionals } = parseArgs({
  options: { python: { type: 'string' }, browser: { type: 'string' } },
  allowPositionals: true,
});
if (!positionals.length) {
  throw new Error(
    'Usage: node scripts/arcface-parity.mjs [--python path] [--browser path] photo.jpg [...]',
  );
}

const python = values.python
  ? resolve(values.python)
  : join(
      engineRoot,
      process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python',
    );
const { stdout } = await promisify(execFile)(
  python,
  [
    '-B',
    join(engineRoot, 'scripts/arcface_parity.py'),
    ...positionals.map((photo) => resolve(photo)),
  ],
  { maxBuffer: 64 * 1024 * 1024 },
);
const fixtures = JSON.parse(stdout);
const browserEntry = `
import '@angular/compiler';
import { BrowserArcFaceService } from './src/app/core/arcface/browser-arcface.service';
import { ORT_FILE, storeRuntime } from './src/app/core/arcface/ort-runtime';
const area = (face) => (face.bbox[2] - face.bbox[0]) * (face.bbox[3] - face.bbox[1]);
async function resource(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('Could not load ' + path);
  return response;
}
window.runParity = async (gallery, photos) => {
  const cache = await caches.open('eventpass-face-models');
  for (const file of ['det_10g.onnx', 'w600k_r50.onnx']) {
    const path = '/weights/' + file;
    await cache.put(path, await resource(path));
  }
  await storeRuntime(await (await resource('/' + ORT_FILE)).arrayBuffer());
  const service = new BrowserArcFaceService();
  service.setGallery(gallery);
  try {
    const results = [];
    for (const png of photos) {
      const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
      const faces = await service.analyze(image);
      const face = faces.sort((a, b) => area(b) - area(a))[0];
      results.push(face ? { embedding: Array.from(face.embedding), match: service.identify(face.embedding) } : null);
    }
    return results;
  } finally { service.close(); }
};
`;

const bundle = await build({
  absWorkingDir: webRoot,
  stdin: { contents: browserEntry, resolveDir: webRoot, sourcefile: 'arcface-parity.js' },
  outfile: 'parity.js',
  bundle: true,
  write: false,
  format: 'esm',
});
const worker = await build({
  absWorkingDir: webRoot,
  entryPoints: ['src/app/core/arcface/arcface.worker.ts'],
  outfile: 'arcface.worker',
  bundle: true,
  write: false,
  format: 'esm',
  loader: { '.mjs': 'js' },
});
const assets = new Map(
  [...bundle.outputFiles, ...worker.outputFiles].map(({ path, contents }) => [
    '/' + basename(path),
    contents,
  ]),
);
const staticFiles = new Map([
  ['/weights/' + detector, join(engineRoot, 'app/ml/weights', detector)],
  ['/weights/' + embedder, join(engineRoot, 'app/ml/weights', embedder)],
  ['/' + runtime + '.mjs', join(webRoot, 'node_modules/onnxruntime-web/dist', runtime + '.mjs')],
  ['/' + runtime + '.wasm', join(webRoot, 'node_modules/onnxruntime-web/dist', runtime + '.wasm')],
]);
const server = createServer((req, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/') {
    res.setHeader('Content-Type', 'text/html');
    res.end(
      '<!doctype html><title>ArcFace parity</title><script type="module" src="/parity.js"></script>',
    );
    return;
  }
  const asset = assets.get(path);
  if (asset) {
    res.setHeader('Content-Type', 'text/javascript');
    res.end(asset);
    return;
  }
  const source = staticFiles.get(path);
  if (!source) {
    res.writeHead(404).end();
    return;
  }
  const contentType = path.endsWith('.mjs')
    ? 'text/javascript'
    : path.endsWith('.wasm')
      ? 'application/wasm'
      : 'application/octet-stream';
  res.setHeader('Content-Type', contentType);
  createReadStream(source)
    .on('error', (error) => res.destroy(error))
    .pipe(res);
});
await new Promise((ready, reject) => server.once('error', reject).listen(0, '127.0.0.1', ready));
try {
  const browser = await chromium.launch({
    executablePath: values.browser,
    args: ['--disable-webgpu'],
  });
  try {
    const page = await browser.newPage();
    page.on('pageerror', (error) => console.error(error.message));
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.waitForFunction('typeof window.runParity === "function"');
    const results = await page.evaluate(
      ({ gallery, cases }) =>
        window.runParity(
          gallery,
          cases.map((item) => item.png),
        ),
      fixtures,
    );
    let failed = false;
    for (const [index, expected] of fixtures.cases.entries()) {
      const actual = results[index];
      const cosine = actual?.embedding.reduce(
        (sum, value, i) => sum + value * expected.embedding[i],
        0,
      );
      const match = actual?.match?.personId ?? null;
      const scoresAgree = actual?.match
        ? Math.abs(actual.match.similarity - expected.similarity) <= 0.01
        : expected.similarity === null;
      const passed = actual && cosine >= 0.99 && match === expected.match && scoresAgree;
      const score = cosine === undefined ? 'no face' : cosine.toFixed(5);
      console.log(expected.label + ': ' + score + ', ' + (passed ? 'pass' : 'fail'));
      failed ||= !passed;
    }
    if (failed) process.exitCode = 1;
  } finally {
    await browser.close();
  }
} finally {
  server.close();
}
