import type { Box } from './arcface/arcface.types';
import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { firstValueFrom, timeout } from 'rxjs';
import { BrowserArcFaceService } from './arcface/browser-arcface.service';
import { FaceEngineService } from './face-engine.service';
import { FaceDataStatus, OfflineFaceService } from './offline-face.service';
import { OfflineService } from './offline.service';
import { faceLog } from './face-log';

/**
 * Where faces are recognized (label states, plan "Labels"):
 * - 'server' = "Face match: server" — the face engine, while server + engine answer quickly;
 * - 'device' = "Face match: this device" (+ "(slow connection)" while slow) — ArcFace in this
 *   browser on the saved face data;
 * - 'off'    = "Face check-in off — download event bundle" / "— use QR": nothing usable saved, or
 *   this browser can't run the model while the server is out of reach.
 */
export type FaceMatcherState = 'server' | 'device' | 'off';

/** Who a face is: personId "u{userId}" (member) or "g{token}" (guest). */
export interface FaceHit {
  personId: string;
  name: string;
  similarity: number;
}

const ENGINE_TIMEOUT_MS = 5000;
// After the engine fails, use this device for a while before asking the engine again.
const ENGINE_RETRY_MS = 30 * 1000;
const DEVICE_RETRY_MS = 60 * 1000;

/**
 * Face recognition for the check-in pages, online first: the face engine while it answers
 * quickly, ArcFace in this browser on the saved event bundle when offline, slow or the engine
 * fails. Face check-in needs the bundle saved (mandatory, both paths), so the fallback is always there.
 */
@Injectable({ providedIn: 'root' })
export class CheckInFaceMatcher {
  private engine = inject(FaceEngineService);
  private browser = inject(BrowserArcFaceService);
  private offline = inject(OfflineService);
  private offlineFace = inject(OfflineFaceService);

  readonly state = signal<FaceMatcherState>('off');
  readonly status = signal<FaceDataStatus | null>(null);
  private engineDownUntil = 0;
  private galleryFor: string | null = null; // "eventId@downloadedAt" loaded into the browser
  // This device failed to run the model: off until then, then tried again.
  private browserFailedUntil = 0;

  private eventId = 0;
  private readonly preferences = new Map<number, boolean>();
  private readonly savedWaits = new Map<number, number>();
  private readonly waitMs = signal(400);
  readonly localWaitMs = this.waitMs.asReadonly();
  private readonly forced = signal(false);
  readonly localOnly = this.forced.asReadonly();

  constructor() {
    const onStorage = (event: StorageEvent) => {
      if (
        event.key === this.preferenceKey(this.eventId) ||
        event.key === this.waitKey(this.eventId) ||
        event.key === null
      )
        this.selectEvent(this.eventId);
    };
    window.addEventListener('storage', onStorage);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('storage', onStorage));
  }

  private preferenceKey(id: number): string {
    return 'scanner-local-face:' + id;
  }

  private waitKey(id: number): string {
    return 'scanner-local-wait-ms:' + id;
  }

  private boundedWait(ms: number): number {
    return Number.isFinite(ms) ? Math.max(100, Math.min(400, Math.round(ms))) : 400;
  }

  setLocalWaitMs(ms: number): void {
    const value = this.boundedWait(ms);
    this.waitMs.set(value);
    this.savedWaits.set(this.eventId, value);
    try {
      localStorage.setItem(this.waitKey(this.eventId), String(value));
    } catch {
      /* Use memory. */
    }
  }

  selectEvent(id: number): void {
    this.eventId = id;
    let enabled = this.preferences.get(id) ?? false;
    let wait = this.savedWaits.get(id) ?? 400;
    try {
      enabled = localStorage.getItem(this.preferenceKey(id)) === 'true';
      const stored = localStorage.getItem(this.waitKey(id));
      wait = stored?.trim() ? this.boundedWait(Number(stored)) : 400;
    } catch {
      /* Use memory. */
    }
    this.waitMs.set(wait);
    this.applyPreference(enabled);
  }

  setLocalOnly(enabled: boolean): void {
    this.preferences.set(this.eventId, enabled);
    try {
      localStorage.setItem(this.preferenceKey(this.eventId), String(enabled));
    } catch {
      /* Use memory. */
    }
    this.applyPreference(enabled);
  }

  private applyPreference(enabled: boolean): void {
    this.forced.set(enabled);
    this.setState(this.usable() ? this.preferredPath() : 'off');
  }

  /** Re-read what is saved for the event (after a download, import or refresh). */
  async refresh(eventId: number): Promise<FaceDataStatus> {
    const s = await this.offlineFace.status(eventId);
    this.status.set(s);
    this.setState(s.usable ? this.preferredPath() : 'off');
    faceLog.info(
      `Event ${eventId} face data: model ${s.model ?? 'none'}, ${s.people ?? 'no'} people` +
        `${s.mismatch ? ' (other model)' : ''}, usable ${s.usable}`,
    );
    return s;
  }

  // Logs each switch between server, this device and off.
  private setState(next: FaceMatcherState): void {
    if (next !== this.state()) faceLog.info(`Face match: ${this.state()} → ${next}`);
    this.state.set(next);
  }

  /** Face check-in can start: the engine model and this event's matching face data are saved. */
  usable(): boolean {
    return !!this.status()?.usable;
  }

  // The engine is its own server: a backend that's down doesn't stop it (it keeps its faces), so
  // only no internet, a genuinely slow link (answers measured slow, not missing) or the engine
  // failing moves recognition to this device.
  private preferredPath(): FaceMatcherState {
    const slow = this.offline.serverReachable() && this.offline.speed() === 'slow';
    if (!this.localOnly() && this.offline.online() && !slow && Date.now() >= this.engineDownUntil)
      return 'server';
    return Date.now() < this.browserFailedUntil ? 'off' : 'device';
  }

  /** Shown next to the face status / on the TV feed. */
  label(state: FaceMatcherState = this.state()): string {
    switch (state) {
      case 'server':
        return 'Face match: server';
      case 'device':
        return this.offline.online() && this.offline.speed() === 'slow'
          ? 'Face match: this device (slow connection)'
          : 'Face match: this device';
      default:
        return this.usable()
          ? 'Face check-in off — use QR'
          : 'Face check-in off — download event bundle';
    }
  }

  /**
   * Recognize the largest face in the frame. `face` = false when no face was found; `hit` = null
   * for a face that matches no one. One call at a time per page (the server is CPU only).
   */
  async recognize(
    eventId: number,
    source: HTMLVideoElement | HTMLCanvasElement,
  ): Promise<{ face: boolean; hit: FaceHit | null; path: FaceMatcherState }> {
    if (!this.usable()) {
      this.setState('off');
      return { face: false, hit: null, path: 'off' };
    }
    const path = this.preferredPath();
    if (path === 'off') {
      this.setState('off');
      return { face: false, hit: null, path };
    }
    if (path === 'server') {
      const started = performance.now();
      try {
        const r = await this.recognizeOnServer(eventId, source);
        const ms = Math.round(performance.now() - started);
        faceLog.frame(
          `Server: ${r.face ? (r.hit ? `${r.hit.personId} ${r.hit.similarity.toFixed(3)}` : 'no match') : 'no face'} (${ms} ms)`,
        );
        if (!this.localOnly()) {
          this.setState('server');
          return { ...r, path: 'server' };
        }
      } catch (err) {
        if (!this.localOnly()) {
          faceLog.warn(`Face engine failed; this device for ${ENGINE_RETRY_MS / 1000} s`, err);
          this.engineDownUntil = Date.now() + ENGINE_RETRY_MS;
        }
      }
    }
    try {
      const started = performance.now();
      const r = await this.recognizeHere(eventId, source);
      faceLog.frame(
        `Device: ${r.face ? (r.hit ? `${r.hit.personId} ${r.hit.similarity.toFixed(3)}` : 'no match') : 'no face'} (${Math.round(performance.now() - started)} ms)`,
      );
      this.setState('device');
      return { ...r, path: 'device' };
    } catch (err) {
      faceLog.error('Face recognition on this device failed; face check-in off (use QR)', err);
      this.browserFailedUntil = Date.now() + DEVICE_RETRY_MS;
      this.setState('off');
      return { face: false, hit: null, path: 'off' };
    }
  }

  private async recognizeOnServer(eventId: number, source: HTMLVideoElement | HTMLCanvasElement) {
    const blob = await snapshot(source);
    if (this.localOnly()) throw new Error('Switched to local face detection');
    const res = await firstValueFrom(
      this.engine.recognize(blob, eventId).pipe(timeout(ENGINE_TIMEOUT_MS)),
    );
    const largest = [...res.faces].sort((a, b) => area(b.bbox) - area(a.bbox))[0];
    if (!largest) return { face: false, hit: null };
    const hit =
      largest.is_match && largest.person
        ? {
            personId: largest.person.person_id,
            name: largest.person.name,
            similarity: largest.similarity,
          }
        : null;
    return { face: true, hit };
  }

  private async recognizeHere(eventId: number, source: HTMLVideoElement | HTMLCanvasElement) {
    await this.browser.init();
    const t = await this.offlineFace.savedTemplates(eventId);
    if (!t) throw new Error('No face data saved');
    const key = `${eventId}@${t.downloadedAt}@${t.people.length}`;
    if (this.galleryFor !== key) {
      this.browser.setGallery(t);
      this.galleryFor = key;
      faceLog.info(`Device gallery: ${t.people.length} people, threshold ${t.matchThreshold}`);
    }
    const faces = await this.browser.analyze(await createImageBitmap(source));
    const largest = [...faces].sort((a, b) => boxArea(b.bbox) - boxArea(a.bbox))[0];
    if (!largest) return { face: false, hit: null };
    return { face: true, hit: this.browser.identify(largest.embedding) };
  }

  /**
   * TV preview detections, largest first. Only the largest face drives local check-in.
   */
  async recognizeOnDevice(
    eventId: number,
    source: HTMLCanvasElement,
    onDetected: (boxes: Box[]) => void,
  ): Promise<{ bbox: [number, number, number, number]; hit: FaceHit | null }[]> {
    try {
      await this.browser.init();
    } catch (err) {
      faceLog.error('TV: face recognition on this device could not start', err);
      this.browserFailedUntil = Date.now() + DEVICE_RETRY_MS;
      throw err;
    }
    const t = await this.offlineFace.savedTemplates(eventId);
    if (!t) return [];
    const key = `${eventId}@${t.downloadedAt}@${t.people.length}`;
    if (this.galleryFor !== key) {
      this.browser.setGallery(t);
      this.galleryFor = key;
    }
    const faces = await this.browser.analyze(await createImageBitmap(source), (boxes) =>
      onDetected(boxes.sort((a, b) => boxArea(b) - boxArea(a))),
    );
    return faces
      .sort((a, b) => boxArea(b.bbox) - boxArea(a.bbox))
      .map((face) => ({ bbox: face.bbox, hit: this.browser.identify(face.embedding) }));
  }

  /** This browser couldn't run the model (then face check-in is off while on the bundle). */
  deviceFailed(): boolean {
    return Date.now() < this.browserFailedUntil;
  }

  /** Free the browser model's memory (leaving the check-in pages). */
  release(): void {
    this.browser.close();
    this.galleryFor = null;
    this.browserFailedUntil = 0;
  }
}

function area(b: { x1: number; y1: number; x2: number; y2: number }): number {
  return (b.x2 - b.x1) * (b.y2 - b.y1);
}

function boxArea(b: [number, number, number, number]): number {
  return (b[2] - b[0]) * (b[3] - b[1]);
}

/** One still of the camera as a JPEG, for the engine. */
async function snapshot(source: HTMLVideoElement | HTMLCanvasElement): Promise<Blob> {
  const w = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const h = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(w, 960);
  canvas.height = Math.round((h * canvas.width) / w);
  canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('No frame'))), 'image/jpeg', 0.9),
  );
}
