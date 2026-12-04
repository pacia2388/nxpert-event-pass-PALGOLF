import { Injectable } from '@angular/core';
import { savedFaceApiFile } from './offline-face.service';
import { faceLog } from './face-log';

// A detected face with everything needed to judge capture quality.
export interface FaceSample {
  score: number;
  box: { x: number; y: number; width: number; height: number };
  // face-api FaceLandmarks68 (has getLeftEye/getRightEye/getNose/... helpers).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  landmarks: any;
  imageWidth: number;
  imageHeight: number;
}

/**
 * Finds a face and its landmarks in the browser via @vladmandic/face-api (lazy-loaded), to check
 * that it is clear, close and front-facing. It never recognizes anyone: that is ArcFace (the face
 * engine, or BrowserArcFaceService offline). Only the detector + landmark models (~0.5 MB) load.
 */
@Injectable({ providedIn: 'root' })
export class FaceService {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private faceapi: any = null;
  private loading?: Promise<void>;
  // Served from the app's own assets so face recognition works offline (cached by the SW).
  private readonly MODEL_URL = 'face-models';

  /** Loads the library + models once (idempotent). */
  async ensureLoaded(): Promise<void> {
    if (this.faceapi) return;
    if (!this.loading) {
      this.loading = (async () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const faceapi: any = await import('@vladmandic/face-api');
        try {
          await faceapi.tf?.setBackend?.('webgl');
        } catch {
          /* fall back to whatever backend is available */
        }
        await faceapi.tf?.ready?.();
        // A check-in PC reads the models saved with the event bundle (no network needed); a
        // phone has none saved and fetches them from face-models/.
        const fetchSaved = async (input: RequestInfo | URL, init?: RequestInit) => {
          const saved = await savedFaceApiFile(String(input));
          faceLog.info(`Face finder file ${String(input)}: ${saved ? 'saved copy' : 'network'}`);
          return saved ?? fetch(input, init);
        };
        try {
          // Pass the whole environment: monkeyPatch otherwise replaces createCanvasElement with
          // `new HTMLCanvasElement()`, which browsers refuse, and every detection fails.
          faceapi.env.monkeyPatch({ ...faceapi.env.getEnv(), fetch: fetchSaved });
        } catch (err) {
          faceLog.warn('Saved face finder files unavailable; loading from face-models/', err);
        }
        const started = performance.now();
        await faceapi.nets.tinyFaceDetector.loadFromUri(this.MODEL_URL);
        await faceapi.nets.faceLandmark68Net.loadFromUri(this.MODEL_URL);
        faceLog.info(
          `Face finder ready (backend ${faceapi.tf?.getBackend?.() ?? '?'}, ${Math.round(performance.now() - started)} ms)`,
        );
        this.faceapi = faceapi;
      })().catch((err: unknown) => {
        faceLog.error('Face finder could not load', err);
        this.loading = undefined; // let the next try load again
        throw err;
      });
    }
    return this.loading;
  }

  /** Find a face without collecting landmarks or matching an identity. */
  async hasFace(input: HTMLVideoElement): Promise<boolean> {
    await this.ensureLoaded();
    const f = this.faceapi;
    return !!(await f.detectSingleFace(
      input,
      new f.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.4 }),
    ));
  }

  /**
   * Detects a single face and returns its geometry (box, landmarks, score),
   * used to judge whether the face is centered, close enough, and facing the camera for
   * auto-capture. Returns null when no face is found.
   */
  async detect(
    input: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  ): Promise<FaceSample | null> {
    await this.ensureLoaded();
    const f = this.faceapi;
    const det = await f
      .detectSingleFace(
        input,
        new f.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.4 }),
      )
      .withFaceLandmarks();
    if (!det) return null;
    const d = det.detection;
    return {
      score: d.score,
      box: { x: d.box.x, y: d.box.y, width: d.box.width, height: d.box.height },
      landmarks: det.landmarks,
      imageWidth: d.imageDims.width,
      imageHeight: d.imageDims.height,
    };
  }

  /**
   * How squarely a detected face looks at the camera: yaw = nose offset from the eye midpoint
   * (in eye-distances, 0 = straight on), roll = eye-line tilt in degrees. Null when landmarks are
   * unavailable. Turned or tilted faces recognize badly, so check-in skips them.
   */
  pose(sample: FaceSample): { yaw: number; roll: number } | null {
    try {
      const centroid = (pts: { x: number; y: number }[]) => ({
        x: pts.reduce((a, p) => a + p.x, 0) / pts.length,
        y: pts.reduce((a, p) => a + p.y, 0) / pts.length,
      });
      const le = centroid(sample.landmarks.getLeftEye());
      const re = centroid(sample.landmarks.getRightEye());
      const nose = centroid(sample.landmarks.getNose());
      const eyeDist = Math.hypot(re.x - le.x, re.y - le.y) || 1;
      return {
        yaw: (nose.x - (le.x + re.x) / 2) / eyeDist,
        roll: Math.abs((Math.atan2(re.y - le.y, re.x - le.x) * 180) / Math.PI),
      };
    } catch {
      return null;
    }
  }
}
