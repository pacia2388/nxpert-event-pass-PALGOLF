// matcher.py / embedder.py

export interface Candidate {
  personId: string;
  similarity: number;
}

/** Unit length (the engine's `l2_normalize`). */
export function l2Normalize(v: ArrayLike<number>): Float32Array {
  let sum = 0;
  // ArrayLike values support indexing even when they are not iterable.
  let index = 0;
  while (index < v.length) {
    const value = v[index];
    sum += value * value;
    index++;
  }
  const norm = Math.max(Math.sqrt(sum), 1e-12);
  return Float32Array.from(v, (x) => x / norm);
}

/** The one place the match threshold is applied. */
export const isMatch = (similarity: number, threshold: number) => similarity >= threshold;

/**
 * Rank people by their closest template (cosine = dot product of unit vectors). `gallery` holds
 * one template per `dim` floats; template i belongs to `personIds[i]`.
 */
export function rankCandidates(
  query: Float32Array,
  gallery: Float32Array,
  personIds: readonly string[],
  topK: number,
): Candidate[] {
  const dim = query.length;
  const best = new Map<string, number>();
  personIds.forEach((personId, t) => {
    let s = 0;
    for (let i = 0; i < dim; i++) s += gallery[t * dim + i] * query[i];
    if (s > (best.get(personId) ?? -1)) best.set(personId, s);
  });
  return [...best]
    .sort((a, b) => b[1] - a[1])
    .slice(0, topK)
    .map(([personId, similarity]) => ({ personId, similarity }));
}
