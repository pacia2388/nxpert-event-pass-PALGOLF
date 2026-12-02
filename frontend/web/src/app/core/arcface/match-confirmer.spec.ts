import { MatchConfirmer, Sighting } from './match-confirmer';

const at = (personId: string | null, timeMs: number, x = 100): Sighting => ({
  personId,
  bbox: [x, 100, x + 100, 200],
  timeMs,
});

describe('MatchConfirmer', () => {
  it('confirms the same person after 3 steady frames and while they stay steady', () => {
    const c = new MatchConfirmer();
    expect(c.push(at('a', 0))).toBeNull();
    expect(c.push(at('a', 100))).toBeNull();
    expect(c.push(at('a', 200))).toBe('a');
    expect(c.push(at('a', 300))).toBe('a');
  });

  it('starts over when the person changes or no one matches', () => {
    const c = new MatchConfirmer();
    c.push(at('a', 0));
    c.push(at('b', 100));
    c.push(at('a', 200));
    c.push(at(null, 300));
    c.push(at('a', 400));
    expect(c.push(at('a', 500))).toBeNull();
    expect(c.push(at('a', 600))).toBe('a');
  });

  it('waits while the face moves fast', () => {
    const c = new MatchConfirmer();
    c.push(at('a', 0, 0));
    c.push(at('a', 100, 50));
    // 1 face width in 0.2 s = 5 widths/s > 0.75.
    expect(c.push(at('a', 200, 100))).toBeNull();
  });

  it('ignores speed in continuous mode', () => {
    const c = new MatchConfirmer(3, Infinity);
    c.push(at('a', 0, 0));
    c.push(at('a', 100, 50));
    expect(c.push(at('a', 200, 100))).toBe('a');
  });

  it('confirms again after reset', () => {
    const c = new MatchConfirmer(1);
    expect(c.push(at('a', 0))).toBe('a');
    c.reset();
    expect(c.push(at('a', 100))).toBe('a');
  });
});
