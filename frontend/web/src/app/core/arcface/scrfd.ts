import { Box, Detection, Point } from './arcface.types';

// Engine defaults (facerog-engine app/core/config.py) and SCRFD preprocessing (detector.py).
export const DET_INPUT_SIZE = 640;
export const DET_SCORE_THRESHOLD = 0.5;
export const DET_NMS_THRESHOLD = 0.4;
export const MIN_FACE_SIZE_PIXELS = 24;
const DET_MEAN = 127.5;
const DET_STD = 128;

// SCRFD export layouts by output count: strides, anchors per location, has landmarks.
const LAYOUTS: Record<number, { strides: number[]; anchors: number; landmarks: boolean }> = {
  6: { strides: [8, 16, 32], anchors: 2, landmarks: false },
  9: { strides: [8, 16, 32], anchors: 2, landmarks: true },
  10: { strides: [8, 16, 32, 64, 128], anchors: 1, landmarks: false },
  15: { strides: [8, 16, 32, 64, 128], anchors: 1, landmarks: true },
};

/** Scale and drawn size of a frame letterboxed top-left into a square of `inputSize`. */
export function letterbox(width: number, height: number, inputSize = DET_INPUT_SIZE) {
  const scale = inputSize / Math.max(width, height);
  return { scale, width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** RGBA pixels of the letterboxed canvas → NCHW RGB float blob, (p - 127.5) / 128. */
export function detectorBlob(rgba: Uint8ClampedArray, size = DET_INPUT_SIZE): Float32Array {
  const plane = size * size;
  const blob = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    blob[i] = (rgba[i * 4] - DET_MEAN) / DET_STD;
    blob[plane + i] = (rgba[i * 4 + 1] - DET_MEAN) / DET_STD;
    blob[2 * plane + i] = (rgba[i * 4 + 2] - DET_MEAN) / DET_STD;
  }
  return blob;
}

/**
 * Decode SCRFD outputs (in session output order) into faces in frame pixels, highest score
 * first, after NMS. `scale` is the letterbox scale.
 */
export function decodeScrfd(
  outputs: Float32Array[],
  scale: number,
  inputSize = DET_INPUT_SIZE,
  scoreThreshold = DET_SCORE_THRESHOLD,
  nmsThreshold = DET_NMS_THRESHOLD,
): Detection[] {
  const layout = LAYOUTS[outputs.length];
  if (!layout?.landmarks) throw new Error(`Unsupported SCRFD model with ${outputs.length} outputs`);
  const count = layout.strides.length;
  const found: Detection[] = [];
  layout.strides.forEach((stride, f) => {
    const scores = outputs[f];
    const boxes = outputs[f + count];
    const kps = outputs[f + count * 2];
    const cells = Math.floor(inputSize / stride);
    for (let i = 0; i < scores.length; i++) {
      if (scores[i] < scoreThreshold) continue;
      const loc = Math.floor(i / layout.anchors);
      const ax = (loc % cells) * stride;
      const ay = Math.floor(loc / cells) * stride;
      const bbox: Box = [
        (ax - boxes[i * 4] * stride) / scale,
        (ay - boxes[i * 4 + 1] * stride) / scale,
        (ax + boxes[i * 4 + 2] * stride) / scale,
        (ay + boxes[i * 4 + 3] * stride) / scale,
      ];
      const landmarks: Point[] = [];
      for (let k = 0; k < 5; k++) {
        landmarks.push([
          (ax + kps[i * 10 + k * 2] * stride) / scale,
          (ay + kps[i * 10 + k * 2 + 1] * stride) / scale,
        ]);
      }
      found.push({ bbox, score: scores[i], landmarks });
    }
  });
  found.sort((a, b) => b.score - a.score);
  return nonMaxSuppression(
    found.map((d) => d.bbox),
    found.map((d) => d.score),
    nmsThreshold,
  ).map((i) => found[i]);
}

/** Greedy NMS with the engine's +1 pixel box areas. Returns kept indices, best first. */
export function nonMaxSuppression(boxes: Box[], scores: number[], iouThreshold: number): number[] {
  const area = (b: Box) => (b[2] - b[0] + 1) * (b[3] - b[1] + 1);
  let order = scores.map((_, i) => i).sort((a, b) => scores[b] - scores[a]);
  const keep: number[] = [];
  while (order.length) {
    const best = order[0];
    keep.push(best);
    const b = boxes[best];
    order = order.slice(1).filter((r) => {
      const o = boxes[r];
      const w = Math.max(0, Math.min(b[2], o[2]) - Math.max(b[0], o[0]) + 1);
      const h = Math.max(0, Math.min(b[3], o[3]) - Math.max(b[1], o[1]) + 1);
      const inter = w * h;
      return inter / (area(b) + area(o) - inter) <= iouThreshold;
    });
  }
  return keep;
}

/** The engine skips faces too small to recognize (`FaceAnalyzer._is_large_enough`). */
export const isLargeEnough = (d: Detection, minSize = MIN_FACE_SIZE_PIXELS) =>
  Math.min(d.bbox[2] - d.bbox[0], d.bbox[3] - d.bbox[1]) >= minSize;
