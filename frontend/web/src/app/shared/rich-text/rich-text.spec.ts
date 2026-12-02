import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_IMAGE_LIMITS,
  IMAGE_LIMITS,
  applyImageLimits,
  fitScale,
  imageLimitMessage,
  imageLimitsHelp,
  inlineImageBytes,
  readPaste,
  richNodes,
  toInlineImage,
  toXhtml,
} from './rich-text';

describe('inline image limits', () => {
  afterEach(() => applyImageLimits(DEFAULT_IMAGE_LIMITS));

  it('reads the decoded size of a base64 PNG, allowing for padding', () => {
    // "TWFu" is 3 bytes, "TWE=" is 2 bytes ("=" padding) and "TQ==" is 1 byte.
    expect(inlineImageBytes('data:image/png;base64,TWFu')).toBe(3);
    expect(inlineImageBytes('data:image/png;base64,TWE=')).toBe(2);
    expect(inlineImageBytes('data:image/png;base64,TQ==')).toBe(1);
    expect(inlineImageBytes('data:image/gif;base64,TWFu')).toBe(3);
    expect(inlineImageBytes('')).toBe(0);
  });

  // Two one-pixel frames with different delays and an infinite loop.
  const gifBase64 =
    'R0lGODlhAQABAIAAAAAAAP///yH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAQABAAACAkQBACH5BAAUAAAALAAAAAABAAEAAAICTAEAOw==';
  const gifSource = 'data:image/gif;base64,' + gifBase64;
  const gifFile = () =>
    new File([Uint8Array.from(atob(gifBase64), (byte) => byte.charCodeAt(0))], 'countdown.gif', {
      type: 'image/gif',
    });

  it('preserves GIF bytes through insertion, XHTML serialization and preview', async () => {
    const file = gifFile();
    const budget = { count: 0, bytes: 0 };
    const source = await toInlineImage(file, budget);

    expect(source).toBe(gifSource);
    expect(budget).toEqual({ count: 1, bytes: file.size });

    const pngSource = 'data:image/png;base64,TQ==';
    const xhtml = toXhtml(`<div><img src="${source}"><img src="${pngSource}"></div>`);
    const container = document.createElement('div');
    container.append(...richNodes(xhtml));
    const sources = Array.from(container.querySelectorAll('img'), (img) => img.getAttribute('src'));
    expect(sources).toEqual([gifSource, pngSource]);
  });

  it('preserves the animation when the clipboard provides the GIF file', async () => {
    const data = { getData: () => '', files: [gifFile()] } as unknown as DataTransfer;
    const result = await readPaste(data, { count: 0, bytes: 0 });
    expect(result.skipped).toBe(0);
    expect((result.nodes[0] as HTMLImageElement).getAttribute('src')).toBe(gifSource);
  });

  it('enforces animation size and count limits before reserving space', async () => {
    const file = gifFile();
    const budget = { count: 0, bytes: 0 };
    applyImageLimits({ maxImageBytes: file.size - 1 });
    await expect(toInlineImage(file, budget)).rejects.toThrow(imageLimitMessage());

    applyImageLimits({ maxImageBytes: file.size, maxTotalBytes: file.size - 1 });
    await expect(toInlineImage(file, budget)).rejects.toThrow(imageLimitMessage());
    expect(budget).toEqual({ count: 0, bytes: 0 });

    applyImageLimits({ maxImageBytes: file.size, maxTotalBytes: file.size, maxCount: 1 });
    await toInlineImage(file, budget);
    await expect(toInlineImage(file, budget)).rejects.toThrow(imageLimitMessage());
    expect(budget).toEqual({ count: 1, bytes: file.size });
  });

  it('uses the configured limits in the help and error text', () => {
    applyImageLimits({ maxCount: 3, maxImageBytes: 1024 * 1024, maxTotalBytes: 4 * 1024 * 1024 });

    expect(IMAGE_LIMITS.maxCount).toBe(3);
    expect(imageLimitsHelp()).toContain('up to 3');
    expect(imageLimitsHelp()).toContain('1 MB each');
    expect(imageLimitsHelp()).toContain('4 MB total');
    expect(imageLimitMessage()).toContain('up to 3');
  });

  it('ignores nonsense values, keeping the previous limit', () => {
    applyImageLimits({ maxCount: 2 });
    applyImageLimits({ maxCount: 0, maxImageBytes: Number.NaN });

    expect(IMAGE_LIMITS.maxCount).toBe(2);
    expect(IMAGE_LIMITS.maxImageBytes).toBe(DEFAULT_IMAGE_LIMITS.maxImageBytes);
  });

  it('shrinks an image that does not fit, at least 10% per step', () => {
    const available = 100_000;
    const next = fitScale(1, 400_000, available);

    expect(next).toBeLessThan(0.9);
    expect(next).toBeGreaterThan(0);
    expect(next * next * 400_000).toBeLessThanOrEqual(available * 1.1);
  });

  it('never enlarges an image', () => {
    expect(fitScale(0.5, 10, 1_000_000)).toBeLessThanOrEqual(0.45);
    expect(fitScale(0.5, 10, 1_000_000)).toBeGreaterThan(0);
  });
});
