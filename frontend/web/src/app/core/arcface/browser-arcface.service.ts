import { Injectable } from '@angular/core';
import { ArcFaceReply, ArcFaceRequest, Box, BrowserFace } from './arcface.types';
import { isMatch, l2Normalize, rankCandidates } from './matcher';
import { faceLog } from '../face-log';

export type { BrowserFace } from './arcface.types';

/** An event's face data, as `OfflineFaceService` saves it (engine `/events/{id}/templates`). */
export interface ArcFaceGallery {
  matchThreshold: number;
  topK: number;
  people: { personId: string; name: string; templates: number[][] }[];
}

export interface ArcFaceMatch {
  personId: string;
  name: string;
  similarity: number;
}

type Pending = {
  onDetected?: (boxes: Box[]) => void;
  resolve: (faces: BrowserFace[]) => void;
  reject: (err: Error) => void;
};

/**
 * The face engine's recognition (SCRFD + ArcFace) on this device, for check-in while the engine
 * can't be reached. The models run in a Web Worker from the files `OfflineFaceService` saved.
 */
@Injectable({ providedIn: 'root' })
export class BrowserArcFaceService {
  private worker?: Worker;
  private ready?: Promise<void>;
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  private gallery?: {
    matrix: Float32Array;
    personIds: string[];
    names: Map<string, string>;
    threshold: number;
    topK: number;
  };

  /** Load the models (once). Rejects when this browser can't run them or they aren't downloaded. */
  init(): Promise<void> {
    return (this.ready ??= this.start()
      .then(() => faceLog.info('Device ArcFace models loaded'))
      .catch((err: unknown) => {
        faceLog.error('Device ArcFace models could not load', err);
        this.close();
        throw err;
      }));
  }

  available(): Promise<boolean> {
    return this.init().then(
      () => true,
      () => false,
    );
  }

  /** Faces in the frame, best detection first. An ImageBitmap is transferred (closed) to the worker. */
  async analyze(
    frame: ImageBitmap | ImageData,
    onDetected?: (boxes: Box[]) => void,
  ): Promise<BrowserFace[]> {
    await this.init();
    return this.call(
      { id: 0, type: 'analyze', frame, preview: !!onDetected },
      frame instanceof ImageBitmap ? [frame] : [],
      onDetected,
    );
  }

  setGallery(data: ArcFaceGallery): void {
    const templates = data.people.flatMap((p) =>
      p.templates.map((t) => ({ personId: p.personId, t: l2Normalize(t) })),
    );
    const dim = templates[0]?.t.length ?? 0;
    const matrix = new Float32Array(templates.length * dim);
    templates.forEach(({ t }, i) => matrix.set(t, i * dim));
    this.gallery = {
      matrix,
      personIds: templates.map((x) => x.personId),
      names: new Map(data.people.map((p) => [p.personId, p.name])),
      threshold: data.matchThreshold,
      topK: data.topK,
    };
  }

  /** The best-matching person at or above the event's threshold, or null. */
  identify(embedding: Float32Array): ArcFaceMatch | null {
    const g = this.gallery;
    if (!g) return null;
    const [best] = rankCandidates(embedding, g.matrix, g.personIds, g.topK);
    if (!best || !isMatch(best.similarity, g.threshold)) return null;
    return {
      personId: best.personId,
      name: g.names.get(best.personId) ?? '',
      similarity: best.similarity,
    };
  }

  /** Stop the worker and free the models' memory; the next call loads them again. */
  close(): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.ready = undefined;
    this.failAll(new Error('Face recognition was closed'));
  }

  private async start(): Promise<void> {
    if (
      typeof WebAssembly === 'undefined' ||
      typeof Worker === 'undefined' ||
      typeof OffscreenCanvas === 'undefined'
    ) {
      throw new Error(
        'This browser cannot run face recognition (needs WebAssembly, Web Workers and OffscreenCanvas)',
      );
    }
    const worker = new Worker(new URL('./arcface.worker', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<ArcFaceReply>) => {
      const p = this.pending.get(data.id);
      if ('boxes' in data) {
        p?.onDetected?.(data.boxes);
        return;
      }
      this.pending.delete(data.id);
      if (data.ok) p?.resolve(data.faces ?? []);
      else p?.reject(new Error(data.error));
    };
    worker.onerror = (e) => this.failAll(new Error(e.message || 'Face recognition worker failed'));
    this.worker = worker;
    await this.call({ id: 0, type: 'init' }, []);
  }

  private call(
    req: ArcFaceRequest,
    transfer: Transferable[],
    onDetected?: (boxes: Box[]) => void,
  ): Promise<BrowserFace[]> {
    const worker = this.worker;
    if (!worker) return Promise.reject(new Error('Face recognition is not running'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onDetected });
      worker.postMessage({ ...req, id }, transfer);
    });
  }

  private failAll(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }
}
