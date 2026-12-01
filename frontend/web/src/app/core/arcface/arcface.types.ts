/** x1, y1, x2, y2 in frame pixels. */
export type Box = [number, number, number, number];
export type Point = [number, number];

/** Degrees. yaw > 0: turned toward image right; pitch > 0: tilted down; roll > 0: clockwise. */
export interface HeadPose {
  yaw: number;
  pitch: number;
  roll: number;
}

export interface Detection {
  bbox: Box;
  score: number;
  /** Left eye, right eye, nose tip, left mouth corner, right mouth corner. */
  landmarks: Point[];
}

export interface BrowserFace extends Detection {
  headPose: HeadPose;
  /** Turned or tilted 15 degrees or more (the engine's `angled_face_threshold_degrees`). */
  isAngled: boolean;
  /** 512-d ArcFace embedding of the face averaged with its mirror image, L2-normalised. */
  embedding: Float32Array;
}

export type ArcFaceRequest =
  | { id: number; type: 'init' }
  | { id: number; type: 'analyze'; frame: ImageBitmap | ImageData; preview?: boolean };

export type ArcFaceReply =
  | { id: number; boxes: Box[] }
  | { id: number; ok: true; faces?: BrowserFace[] }
  | { id: number; ok: false; error: string };
