export type ConnectionSpeed = 'fast' | 'slow';

// Response times (ms) of the server, measured on requests the page already makes.
export const FAST_BELOW_MS = 800;
export const SLOW_FROM_MS = 1500;
export const SAMPLES = 3;

/**
 * Fast or slow from the median of the last few response times. Between the two limits the
 * previous answer stays, so a borderline connection doesn't flip back and forth.
 */
export function classifySpeed(samples: number[], previous: ConnectionSpeed): ConnectionSpeed {
  if (!samples.length) return previous;
  const sorted = [...samples].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  if (median < FAST_BELOW_MS) return 'fast';
  if (median >= SLOW_FROM_MS) return 'slow';
  return previous;
}
