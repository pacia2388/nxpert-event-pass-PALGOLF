import { HeadPose, Point } from './arcface.types';

// head_pose.py
const FRONTAL_NOSE_RATIO = 0.494;
const YAW_DEGREES_PER_UNIT = 60;
const PITCH_DEGREES_PER_UNIT = 120;
export const ANGLED_FACE_THRESHOLD_DEGREES = 15;

const clip = (v: number, limit: number) => Math.min(Math.max(v, -limit), limit);

/** Yaw / pitch / roll from the 5 landmarks, without a 3-D model (engine `estimate_head_pose`). */
export function estimateHeadPose(landmarks: readonly Point[]): HeadPose {
  const [le, re] = landmarks;
  const roll = Math.atan2(re[1] - le[1], re[0] - le[0]);
  // Rotate by -roll around the points' centre so the eye line is level.
  const cx = landmarks.reduce((s, p) => s + p[0], 0) / 5;
  const cy = landmarks.reduce((s, p) => s + p[1], 0) / 5;
  const [cos, sin] = [Math.cos(-roll), Math.sin(-roll)];
  const [l, r, nose, lm, rm] = landmarks.map(([x, y]): Point => [
    (x - cx) * cos - (y - cy) * sin + cx,
    (x - cx) * sin + (y - cy) * cos + cy,
  ]);
  const eyeDistance = Math.max(Math.hypot(r[0] - l[0], r[1] - l[1]), 1e-6);
  const eyeMid = [(l[0] + r[0]) / 2, (l[1] + r[1]) / 2];
  const mouthMidY = (lm[1] + rm[1]) / 2;
  const yawRatio = (nose[0] - eyeMid[0]) / (eyeDistance / 2);
  const faceHeight = Math.max(mouthMidY - eyeMid[1], 1e-6);
  const pitchRatio = (nose[1] - eyeMid[1]) / faceHeight - FRONTAL_NOSE_RATIO;
  return {
    yaw: clip(yawRatio, 1.5) * YAW_DEGREES_PER_UNIT,
    pitch: clip(pitchRatio, 0.75) * PITCH_DEGREES_PER_UNIT,
    roll: (roll * 180) / Math.PI,
  };
}

export const isAngled = (pose: HeadPose, threshold = ANGLED_FACE_THRESHOLD_DEGREES) =>
  Math.max(Math.abs(pose.yaw), Math.abs(pose.pitch)) >= threshold;
