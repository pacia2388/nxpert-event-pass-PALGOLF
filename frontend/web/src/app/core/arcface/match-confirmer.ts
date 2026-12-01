import { Box } from './arcface.types';

// Engine defaults: steady_frames / steady_max_speed (config.py), speed rule from track_state.py.
export const STEADY_FRAMES = 3;
export const STEADY_MAX_SPEED = 0.75;

export interface Sighting {
  /** The matched person this frame, or null (no match). */
  personId: string | null;
  bbox: Box;
  timeMs: number;
}

/**
 * Confirms one face's match: the same person on `frames` consecutive frames while the face is
 * steady (moving at most `maxSpeed` face widths per second, side-ways or toward the camera).
 * Each person is confirmed once until `reset()` (the face left the view).
 * Pass `maxSpeed = Infinity` for the engine's "continuous" mode.
 */
export class MatchConfirmer {
  private seen: Sighting[] = [];
  private reported: string | null = null;

  constructor(
    private readonly frames = STEADY_FRAMES,
    private readonly maxSpeed = STEADY_MAX_SPEED,
  ) {}

  /** Returns the person the first time they are confirmed, else null. */
  push(sighting: Sighting): string | null {
    const id = sighting.personId;
    if (id === null || id !== this.seen.at(-1)?.personId) this.seen = [];
    if (id === null) return null;
    this.seen = [...this.seen, sighting].slice(-this.frames);
    if (this.seen.length < this.frames || this.reported === id || this.speed() > this.maxSpeed) {
      return null;
    }
    this.reported = id;
    return id;
  }

  reset(): void {
    this.seen = [];
    this.reported = null;
  }

  /** TrackState.speed: centre shift plus width change, in face widths per second. */
  private speed(): number {
    const a = this.seen[0];
    const b = this.seen[this.seen.length - 1];
    const w0 = a.bbox[2] - a.bbox[0];
    const w1 = b.bbox[2] - b.bbox[0];
    const faceWidth = Math.max((w0 + w1) / 2, 1);
    const shift = Math.hypot(
      (b.bbox[0] + b.bbox[2] - a.bbox[0] - a.bbox[2]) / 2,
      (b.bbox[1] + b.bbox[3] - a.bbox[1] - a.bbox[3]) / 2,
    );
    const seconds = Math.max((b.timeMs - a.timeMs) / 1000, 1e-3);
    return (shift + Math.abs(w1 - w0)) / faceWidth / seconds;
  }
}
