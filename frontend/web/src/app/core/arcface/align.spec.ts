import { alignedBlobs, ARCFACE_TEMPLATE, similarityTransform } from './align';
import { Point } from './arcface.types';

describe('ArcFace alignment', () => {
  // Expected values from facerog-engine aligner.estimate_similarity_transform for these points.
  const landmarks: Point[] = [
    [210.5, 180.2],
    [290.1, 175.8],
    [255.0, 230.4],
    [220.3, 270.9],
    [285.7, 268.1],
  ];

  it('matches the engine similarity transform', () => {
    const expected = [0.442339, -0.01411, -52.40898, 0.01411, 0.442339, -31.221252];
    similarityTransform(landmarks, ARCFACE_TEMPLATE).forEach((v, i) =>
      expect(v).toBeCloseTo(expected[i], 4),
    );
  });

  it('maps the template onto itself', () => {
    const m = similarityTransform(ARCFACE_TEMPLATE, ARCFACE_TEMPLATE);
    [1, 0, 0, 0, 1, 0].forEach((v, i) => expect(m[i]).toBeCloseTo(v, 6));
  });

  it('crops the face and its mirror image', () => {
    // Left half black, right half white; the template landmarks make the warp an identity.
    const width = 112;
    const data = new Uint8ClampedArray(width * width * 4);
    for (let i = 0; i < width * width; i++) data.fill(i % width >= 56 ? 255 : 0, i * 4, i * 4 + 4);
    const [face, mirror] = alignedBlobs({ data, width, height: width }, ARCFACE_TEMPLATE);
    expect(face[0]).toBeCloseTo(-1);
    expect(face[111]).toBeCloseTo(1);
    expect(mirror[0]).toBeCloseTo(1);
    expect(mirror[111]).toBeCloseTo(-1);
  });
});
