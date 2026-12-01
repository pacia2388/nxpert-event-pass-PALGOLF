import { decodeScrfd, detectorBlob, letterbox, nonMaxSuppression } from './scrfd';

describe('SCRFD', () => {
  it('letterboxes top-left by the longer side', () => {
    expect(letterbox(1280, 720)).toEqual({ scale: 0.5, width: 640, height: 360 });
  });

  it('normalises RGBA into NCHW RGB planes', () => {
    const blob = detectorBlob(new Uint8ClampedArray([255, 128, 0, 255]), 1);
    expect(Array.from(blob)).toEqual([(255 - 127.5) / 128, 0.5 / 128, -127.5 / 128]);
  });

  it('keeps the best of overlapping boxes, like the engine', () => {
    const boxes: [number, number, number, number][] = [
      [0, 0, 10, 10],
      [1, 1, 11, 11],
      [20, 20, 30, 30],
      [0, 0, 10, 10],
    ];
    expect(nonMaxSuppression(boxes, [0.9, 0.8, 0.7, 0.6], 0.4)).toEqual([0, 2]);
  });

  it('decodes boxes and landmarks from anchor centres and strides', () => {
    // Input 32: strides 8/16/32 give 4x4, 2x2, 1x1 cells, 2 anchors each.
    const strides = [8, 16, 32];
    const sizes = strides.map((s) => (32 / s) ** 2 * 2);
    const scores = sizes.map((n) => new Float32Array(n));
    const boxes = sizes.map((n) => new Float32Array(n * 4));
    const kps = sizes.map((n) => new Float32Array(n * 10));
    // Stride 8, cell x=2 y=1 (location 6), second anchor → index 13; centre (16, 8).
    scores[0][13] = 0.9;
    boxes[0].set([1, 0.5, 2, 1.5], 13 * 4);
    kps[0].set([0.5, 0.25, 1, 1, 0, 0, -1, 2, 1.5, -0.5], 13 * 10);
    scores[1][0] = 0.3; // below the 0.5 threshold
    const [face, ...rest] = decodeScrfd([...scores, ...boxes, ...kps], 0.5, 32);
    expect(rest).toEqual([]);
    expect(face.score).toBeCloseTo(0.9);
    expect(face.bbox).toEqual([16, 8, 64, 40]); // (16-8, 8-4, 16+16, 8+12) / 0.5
    expect(face.landmarks[0]).toEqual([40, 20]);
    expect(face.landmarks[3]).toEqual([16, 48]);
  });
});
