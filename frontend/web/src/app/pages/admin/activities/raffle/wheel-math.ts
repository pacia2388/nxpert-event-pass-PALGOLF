/** One slice of a raffle wheel: one entry of one person. */
export interface WheelSlice {
  participantId: number;
  name: string;
}

/**
 * One slice per entry, dealt round-robin so a person's extra entries are spread around the wheel
 * instead of sitting next to each other.
 */
export function buildSlices(people: { id: number; name: string; entries: number }[]): WheelSlice[] {
  const slices: WheelSlice[] = [];
  const left = people.map((p) => ({ ...p, n: Math.max(0, p.entries) }));
  while (left.some((p) => p.n > 0)) {
    for (const p of left) {
      if (p.n <= 0) continue;
      slices.push({ participantId: p.id, name: p.name });
      p.n--;
    }
  }
  return slices;
}

/**
 * The wheel's next rotation (degrees, clockwise) so that slice `index` stops under the pointer at
 * the top, after `turns` full turns. `jitter` (0..1) moves the stop inside the slice.
 */
export function rotationFor(
  current: number,
  index: number,
  count: number,
  turns = 6,
  jitter = 0.5,
): number {
  const size = 360 / count;
  const target = (index + 0.15 + jitter * 0.7) * size; // slice angle under the pointer, from the top
  const now = ((current % 360) + 360) % 360;
  const delta = (((360 - target - now) % 360) + 360) % 360;
  return current + turns * 360 + delta;
}

/** The slice under the pointer for a rotation (the inverse of rotationFor). */
export function sliceAt(rotation: number, count: number): number {
  const angle = (((360 - (rotation % 360)) % 360) + 360) % 360;
  return Math.floor(angle / (360 / count)) % count;
}
