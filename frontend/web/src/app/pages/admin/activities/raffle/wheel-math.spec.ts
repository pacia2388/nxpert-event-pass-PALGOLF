import {
  buildSlices,
  nearbyParticipantIndices,
  rotationFor,
  sameWheelRoster,
  sliceAt,
  slicePosition,
  spinProgress,
} from './wheel-math';

describe('raffle wheel math', () => {
  it('shuffles repeat tickets while preserving their counts and the order of single-ticket entrants', () => {
    const people = [
      { id: 1, name: 'Ana', entries: 3 },
      { id: 2, name: 'Ben', entries: 1 },
      { id: 3, name: 'Cora', entries: 1 },
      { id: 4, name: 'Dan', entries: 2 },
    ];
    const first = buildSlices(people, () => 0.5).map((slice) => slice.participantId);
    const second = buildSlices(people, () => 0).map((slice) => slice.participantId);
    expect(first).toEqual([1, 4, 1, 2, 1, 4, 3]);
    expect(second).not.toEqual(first);
    expect(second.filter((id) => id === 2 || id === 3)).toEqual([2, 3]);
    expect(second.sort()).toEqual([1, 1, 1, 2, 3, 4, 4]);
  });

  it('keeps a single-ticket roster in entrant order', () => {
    const people = [
      { id: 4, name: 'Dan', entries: 1 },
      { id: 1, name: 'Ana', entries: 1 },
    ];
    const random = vi.fn(() => 0);
    expect(buildSlices(people, random)).toEqual([
      { participantId: 4, name: 'Dan' },
      { participantId: 1, name: 'Ana' },
    ]);
    expect(random).not.toHaveBeenCalled();
  });

  it('recognizes the same wheel roster after a refresh and detects ticket changes', () => {
    const people = [
      { id: 1, name: 'Ana', entries: 3 },
      { id: 2, name: 'Ben', entries: 1 },
    ];
    expect(sameWheelRoster(people, people.map((person) => ({ ...person })).reverse())).toBe(true);
    expect(sameWheelRoster(people, [{ ...people[0], entries: 2 }, people[1]])).toBe(false);
  });

  it('skips people with no entries', () => {
    expect(buildSlices([{ id: 1, name: 'Ana', entries: 0 }])).toEqual([]);
  });

  it('retains the fraction of a slice at the pointer on both sides of 12 o’clock', () => {
    expect(slicePosition(0.36, 500)).toBeCloseTo(499.5);
    expect(slicePosition(0.18, 500, 0.36)).toBeCloseTo(0.25);
  });

  it('holds a fast pace for two seconds of a five-second spin and progressively slows for the final three', () => {
    const distances = Array.from(
      { length: 5 },
      (_, second) => spinProgress((second + 1) / 5) - spinProgress(second / 5),
    );
    expect(spinProgress(0)).toBe(0);
    expect(spinProgress(1)).toBeCloseTo(1);
    expect(distances[0]).toBeCloseTo(distances[1]);
    expect(distances[2]).toBeLessThan(distances[1]);
    expect(distances[3]).toBeLessThan(distances[2]);
    expect(distances[4]).toBeLessThan(distances[3]);
    expect(distances[4]).toBeGreaterThan(0.04);
  });

  it('finds 30 different neighbors even when the wheel contains many repeated tickets', () => {
    const people = Array.from({ length: 31 }, (_, id) => ({ id, name: `Guest ${id}`, entries: 1 }));
    people[0].entries = 470;
    const slices = buildSlices(people);
    const center = slices.findIndex((slice) => slice.participantId === people[0].id);
    const neighbors = nearbyParticipantIndices(slices, center, 30).map(
      (index) => slices[index].participantId,
    );
    expect(neighbors).toHaveLength(30);
    expect(new Set(neighbors)).toEqual(new Set(people.slice(1).map((person) => person.id)));
  });

  it('stops every slice under the pointer, from any starting angle', () => {
    for (const count of [1, 2, 7, 60, 500]) {
      for (const start of [0, 13, 359, 1234]) {
        for (let index = 0; index < count; index++) {
          for (const jitter of [0, 0.5, 1]) {
            const r = rotationFor(start, index, count, 5, jitter);
            expect(r).toBeGreaterThan(start + 5 * 360 - 1);
            expect(sliceAt(r, count)).toBe(index);
          }
        }
      }
    }
  });
});
