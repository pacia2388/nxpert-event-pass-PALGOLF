import { estimateHeadPose, isAngled } from './head-pose';

describe('head pose', () => {
  // Expected values from facerog-engine head_pose.estimate_head_pose.
  it('matches the engine for a near-frontal face', () => {
    const pose = estimateHeadPose([
      [210.5, 180.2],
      [290.1, 175.8],
      [255.0, 230.4],
      [220.3, 270.9],
      [285.7, 268.1],
    ]);
    expect(pose.yaw).toBeCloseTo(2.71059, 4);
    expect(pose.pitch).toBeCloseTo(9.669559, 4);
    expect(pose.roll).toBeCloseTo(-3.163879, 4);
    expect(isAngled(pose)).toBe(false);
  });

  it('flags a turned head as angled', () => {
    const pose = estimateHeadPose([
      [100, 100],
      [140, 105],
      [150, 125],
      [110, 150],
      [140, 152],
    ]);
    expect(pose.yaw).toBeCloseTo(90);
    expect(pose.pitch).toBeCloseTo(-12.282611, 4);
    expect(isAngled(pose)).toBe(true);
  });
});
