import { savedRuntime } from './ort-runtime';
import * as ort from 'onnxruntime-web';
import { alignedBlobs, ALIGNED_SIZE, Pixels } from './align';
import { ArcFaceReply, ArcFaceRequest, BrowserFace } from './arcface.types';
import { estimateHeadPose, isAngled } from './head-pose';
import { l2Normalize } from './matcher';
import { decodeScrfd, DET_INPUT_SIZE, detectorBlob, isLargeEnough, letterbox } from './scrfd';

// Same cache and file names as OfflineFaceService.downloadModels.
const MODEL_CACHE = 'eventpass-face-models';
const DETECTOR_FILE = 'det_10g.onnx';
const EMBEDDER_FILE = 'w600k_r50.onnx';

let sessions:
  Promise<{ detector: ort.InferenceSession; embedder: ort.InferenceSession }> | undefined;
// ONNX sessions run one call at a time.
let queue: Promise<unknown> = Promise.resolve();

async function modelBytes(cache: Cache, file: string): Promise<ArrayBuffer> {
  // Keys are URLs resolved against the page that saved them, so match on the file name.
  const key = (await cache.keys()).find((r) => new URL(r.url).pathname.endsWith(`/${file}`));
  const res = key && (await cache.match(key));
  if (!res) throw new Error(`Face model ${file} is not downloaded on this device`);
  return res.arrayBuffer();
}

function getSessions() {
  return (sessions ??= load().catch((err: unknown) => {
    sessions = undefined; // let a later call retry, e.g. after the models are downloaded
    throw err;
  }));
}

async function load() {
  if (typeof caches === 'undefined') throw new Error('This browser has no Cache API');
  const runtime = await savedRuntime();
  if (!runtime) throw new Error('Download or import the offline face runtime first.');
  ort.env.wasm.wasmBinary = await runtime.arrayBuffer();
  const cache = await caches.open(MODEL_CACHE);
  const [det, emb] = await Promise.all([
    modelBytes(cache, DETECTOR_FILE),
    modelBytes(cache, EMBEDDER_FILE),
  ]);
  const create = async (provider: 'webgpu' | 'wasm') => {
    const options: ort.InferenceSession.SessionOptions = {
      executionProviders: [provider],
      graphOptimizationLevel: 'all',
    };
    return {
      detector: await ort.InferenceSession.create(det, options),
      embedder: await ort.InferenceSession.create(emb, options),
    };
  };
  if ('gpu' in navigator) {
    try {
      return await create('webgpu');
    } catch (err) {
      // Some GPUs / drivers can't run these models (ORT throws a bare number): use the CPU.
      console.warn('[face] WebGPU unavailable for face recognition; using WebAssembly', err);
    }
  }
  return create('wasm');
}

function pixelsOf(bitmap: ImageBitmap, width: number, height: number, size?: number): Pixels {
  const canvas = new OffscreenCanvas(size ?? width, size ?? height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('No 2D canvas in this browser');
  ctx.drawImage(bitmap, 0, 0, width, height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

async function embed(session: ort.InferenceSession, blob: Float32Array): Promise<Float32Array> {
  const input = new ort.Tensor('float32', blob, [1, 3, ALIGNED_SIZE, ALIGNED_SIZE]);
  const out = await session.run({ [session.inputNames[0]]: input });
  return l2Normalize(out[session.outputNames[0]].data as Float32Array);
}

async function analyze({
  id,
  frame,
  preview,
}: Extract<ArcFaceRequest, { type: 'analyze' }>): Promise<BrowserFace[]> {
  const bitmap = frame instanceof ImageData ? await createImageBitmap(frame) : frame;
  try {
    const { detector, embedder } = await getSessions();
    const box = letterbox(bitmap.width, bitmap.height);
    const boxed = pixelsOf(bitmap, box.width, box.height, DET_INPUT_SIZE);
    const input = new ort.Tensor('float32', detectorBlob(boxed.data), [
      1,
      3,
      DET_INPUT_SIZE,
      DET_INPUT_SIZE,
    ]);
    const out = await detector.run({ [detector.inputNames[0]]: input });
    const detections = decodeScrfd(
      detector.outputNames.map((n) => out[n].data as Float32Array),
      box.scale,
    ).filter((d) => isLargeEnough(d));
    if (preview) {
      const reply: ArcFaceReply = { id, boxes: detections.map((d) => d.bbox) };
      postMessage(reply);
    }
    if (!detections.length) return [];
    const image =
      frame instanceof ImageData ? frame : pixelsOf(bitmap, bitmap.width, bitmap.height);
    const faces: BrowserFace[] = [];
    for (const d of detections) {
      const [face, mirror] = alignedBlobs(image, d.landmarks);
      const a = await embed(embedder, face);
      const b = await embed(embedder, mirror);
      const headPose = estimateHeadPose(d.landmarks);
      faces.push({
        ...d,
        headPose,
        isAngled: isAngled(headPose),
        embedding: l2Normalize(a.map((v, i) => v + b[i])),
      });
    }
    return faces;
  } finally {
    bitmap.close();
  }
}

addEventListener('message', (e: MessageEvent<ArcFaceRequest>) => {
  const req = e.data;
  const run = () => (req.type === 'init' ? getSessions().then(() => undefined) : analyze(req));
  queue = queue.then(run).then(
    (faces) => {
      const reply: ArcFaceReply = { id: req.id, ok: true, faces: faces ?? undefined };
      postMessage(reply, { transfer: faces?.map((f) => f.embedding.buffer as ArrayBuffer) ?? [] });
    },
    (err: unknown) => {
      const reply: ArcFaceReply = {
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
      postMessage(reply);
    },
  );
});
