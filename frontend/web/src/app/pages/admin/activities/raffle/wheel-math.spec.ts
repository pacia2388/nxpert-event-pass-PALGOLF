import { buildSlices, rotationFor, sliceAt } from './wheel-math';

describe('raffle wheel math', () => {
  it('gives each entry a slice and spreads one person around the wheel', () => {
    const slices = buildSlices([
      { id: 1, name: 'Ana', entries: 3 },
      { id: 2, name: 'Ben', entries: 1 },
    ]);
    expect(slices.map((s) => s.participantId)).toEqual([1, 2, 1, 1]);
  });

  it('skips people with no entries', () => {
    expect(buildSlices([{ id: 1, name: 'Ana', entries: 0 }])).toEqual([]);
  });

  it('stops every slice under the pointer, from any starting angle', () => {
    for (const count of [1, 2, 7, 60]) {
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
