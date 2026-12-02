import { Html5Qrcode } from 'html5-qrcode';

// The browser's own QR reader where it has one; html5-qrcode (already used by the scanner) else.
interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
declare const BarcodeDetector:
  | {
      new (opts: { formats: string[] }): BarcodeDetectorLike;
      getSupportedFormats(): Promise<string[]>;
    }
  | undefined;

let native: Promise<BarcodeDetectorLike | null> | undefined;
let fallback: Html5Qrcode | undefined;
const SCRATCH_ID = 'qr-frame-reader-scratch';

function nativeReader(): Promise<BarcodeDetectorLike | null> {
  return (native ??= (async () => {
    if (typeof BarcodeDetector === 'undefined') return null;
    try {
      const formats = await BarcodeDetector.getSupportedFormats();
      return formats.includes('qr_code') ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
    } catch {
      return null;
    }
  })());
}

function fallbackReader(): Html5Qrcode {
  if (!fallback) {
    const div = document.createElement('div');
    div.id = SCRATCH_ID;
    div.hidden = true;
    document.body.appendChild(div);
    fallback = new Html5Qrcode(SCRATCH_ID, { verbose: false });
  }
  return fallback;
}

/** The QR code in a camera still, or null. Used by the Face TV when the face engine can't read it. */
export async function readQr(canvas: HTMLCanvasElement): Promise<string | null> {
  const reader = await nativeReader();
  if (reader) {
    const codes = await reader.detect(canvas).catch(() => []);
    return codes[0]?.rawValue ?? null;
  }
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
  if (!blob) return null;
  try {
    return await fallbackReader().scanFile(
      new File([blob], 'frame.jpg', { type: 'image/jpeg' }),
      false,
    );
  } catch {
    return null; // no QR code in this frame
  }
}
