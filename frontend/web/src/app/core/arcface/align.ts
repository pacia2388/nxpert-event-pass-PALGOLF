import { Point } from './arcface.types';

// aligner.py / embedder.py
export const ALIGNED_SIZE = 112;
const ARCFACE_MEAN = 127.5;
const ARCFACE_STD = 127.5;
export const ARCFACE_TEMPLATE: readonly Point[] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

/** 2x3 affine matrix, row-major: [a, b, c, d, e, f] maps (x, y) to (ax + by + c, dx + ey + f). */
export type Affine = [number, number, number, number, number, number];

/**
 * Least-squares similarity transform from `source` onto `target`. In 2-D the Umeyama solution
 * the engine computes with an SVD (no reflection, uniform scale) has this closed form.
 */
export function similarityTransform(source: readonly Point[], target: readonly Point[]): Affine {
  const n = source.length;
  const mean = (pts: readonly Point[], k: 0 | 1) => pts.reduce((s, p) => s + p[k], 0) / n;
  const [sx, sy, tx, ty] = [mean(source, 0), mean(source, 1), mean(target, 0), mean(target, 1)];
  let dot = 0;
  let cross = 0;
  let norm = 0;
  for (let i = 0; i < n; i++) {
    const [px, py] = [source[i][0] - sx, source[i][1] - sy];
    const [qx, qy] = [target[i][0] - tx, target[i][1] - ty];
    dot += px * qx + py * qy;
    cross += px * qy - py * qx;
    norm += px * px + py * py;
  }
  const a = dot / norm;
  const b = cross / norm;
  return [a, -b, tx - (a * sx - b * sy), b, a, ty - (b * sx + a * sy)];
}

export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * Warp the face onto the 112x112 ArcFace template (cv2.warpAffine, bilinear, replicated border)
 * and return the embedder's NCHW RGB blobs, (p - 127.5) / 127.5, for the face and its mirror.
 */
export function alignedBlobs(
  image: Pixels,
  landmarks: readonly Point[],
): [Float32Array, Float32Array] {
  const [a, b, c, d, e, f] = similarityTransform(landmarks, ARCFACE_TEMPLATE);
  const det = a * e - b * d;
  const [ia, ib, id, ie] = [e / det, -b / det, -d / det, a / det];
  const [ic, iff] = [-(ia * c + ib * f), -(id * c + ie * f)];
  const size = ALIGNED_SIZE;
  const plane = size * size;
  const face = new Float32Array(3 * plane);
  const mirror = new Float32Array(3 * plane);
  const { data, width, height } = image;
  const clampX = (x: number) => Math.min(Math.max(x, 0), width - 1);
  const clampY = (y: number) => Math.min(Math.max(y, 0), height - 1);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = ia * x + ib * y + ic;
      const v = id * x + ie * y + iff;
      const x0 = Math.floor(u);
      const y0 = Math.floor(v);
      const fx = u - x0;
      const fy = v - y0;
      const p00 = (clampY(y0) * width + clampX(x0)) * 4;
      const p01 = (clampY(y0) * width + clampX(x0 + 1)) * 4;
      const p10 = (clampY(y0 + 1) * width + clampX(x0)) * 4;
      const p11 = (clampY(y0 + 1) * width + clampX(x0 + 1)) * 4;
      const out = y * size + x;
      const outMirror = y * size + (size - 1 - x);
      for (let ch = 0; ch < 3; ch++) {
        const top = data[p00 + ch] * (1 - fx) + data[p01 + ch] * fx;
        const bottom = data[p10 + ch] * (1 - fx) + data[p11 + ch] * fx;
        // Rounded like the engine's uint8 crop before normalising.
        const value = (Math.round(top * (1 - fy) + bottom * fy) - ARCFACE_MEAN) / ARCFACE_STD;
        face[ch * plane + out] = value;
        mirror[ch * plane + outMirror] = value;
      }
    }
  }
  return [face, mirror];
}
