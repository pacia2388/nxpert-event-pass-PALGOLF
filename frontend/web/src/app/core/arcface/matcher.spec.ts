import { isMatch, l2Normalize, rankCandidates } from './matcher';

describe('matcher', () => {
  const gallery = Float32Array.from([1, 0, 0, 1, 0.6, 0.8, 0.8, 0.6]);
  const people = ['a', 'b', 'c', 'c'];

  it('scores each person by their closest template, best first, top k', () => {
    const ranked = rankCandidates(Float32Array.from([1, 0]), gallery, people, 2);
    expect(ranked.map((c) => c.personId)).toEqual(['a', 'c']);
    expect(ranked[1].similarity).toBeCloseTo(0.8);
  });

  it('applies the threshold inclusively', () => {
    expect(isMatch(0.4, 0.4)).toBe(true);
    expect(isMatch(0.39, 0.4)).toBe(false);
  });

  it('normalises to unit length', () => {
    expect(Array.from(l2Normalize([3, 4]))).toEqual([Math.fround(0.6), Math.fround(0.8)]);
  });

  it('returns nothing for an empty gallery', () => {
    expect(rankCandidates(Float32Array.from([1, 0]), new Float32Array(), [], 3)).toEqual([]);
  });
});
