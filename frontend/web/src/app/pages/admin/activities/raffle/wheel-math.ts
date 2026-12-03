/** One slice of a raffle wheel: one entry of one person. */
export interface WheelSlice {
  participantId: number;
  name: string;
}

interface RaffleEntrant {
  id: number;
  name: string;
  entries: number;
}

export const FAST_SPIN_FRACTION = 0.4;

/** Hold the initial speed for 40% of the spin, then slow linearly to a stop. */
export function spinProgress(elapsed: number): number {
  const slowing = Math.max(0, elapsed - FAST_SPIN_FRACTION);
  const slowdownDuration = 1 - FAST_SPIN_FRACTION;
  const distance = elapsed - slowing ** 2 / (2 * slowdownDuration);
  return distance / (FAST_SPIN_FRACTION + slowdownDuration / 2);
}

/** One slice per entry. Shuffle repeat tickets and blanks, then fill blanks in entrant order. */
export function buildSlices(people: RaffleEntrant[], random = Math.random): WheelSlice[] {
  const singles: WheelSlice[] = [];
  const slots: (WheelSlice | undefined)[] = [];
  for (const { id, name, entries } of people) {
    if (entries > 1) {
      for (let i = 0; i < entries; i++) slots.push({ participantId: id, name });
    } else if (entries > 0) {
      singles.push({ participantId: id, name });
      slots.push(undefined);
    }
  }
  if (singles.length === slots.length) return singles;

  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }

  let nextSingle = 0;
  return slots.map((slice) => slice ?? singles[nextSingle++]);
}

/** Retain the shuffled wheel when a refresh returns the same entrants and ticket counts. */
export function sameWheelRoster(previous: RaffleEntrant[], current: RaffleEntrant[]): boolean {
  if (previous.length !== current.length) return false;
  const byId = new Map(current.map((person) => [person.id, person]));
  return previous.every(({ id, name, entries }) => {
    const person = byId.get(id);
    return person?.name === name && person.entries === entries;
  });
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

/** The slice at an angle measured clockwise from 12 o'clock. */
export function sliceAt(rotation: number, count: number, pointerAngle = 0): number {
  return Math.floor(slicePosition(rotation, count, pointerAngle)) % count;
}

/** The slice and fractional progress across it at an angle measured clockwise from 12 o'clock. */
export function slicePosition(rotation: number, count: number, pointerAngle = 0): number {
  const angle = (((pointerAngle - (rotation % 360)) % 360) + 360) % 360;
  return angle / (360 / count);
}

/** Indices of distinct neighbors, in wheel order, beside the focused slice. */
export function nearbyParticipantIndices(
  slices: WheelSlice[],
  center: number,
  limit: number,
): number[] {
  const count = slices.length;
  const maxPeople = limit + 1;
  const seen = new Set([slices[center].participantId]);
  const before: number[] = [];
  const after: number[] = [];

  const add = (index: number, side: number[]) => {
    const id = slices[index].participantId;
    if (seen.has(id) || seen.size >= maxPeople) return;
    seen.add(id);
    side.push(index);
  };

  for (let distance = 1; distance <= Math.floor(count / 2) && seen.size < maxPeople; distance++) {
    add((center - distance + count) % count, before);
    add((center + distance) % count, after);
  }

  return [...before.reverse(), ...after];
}
