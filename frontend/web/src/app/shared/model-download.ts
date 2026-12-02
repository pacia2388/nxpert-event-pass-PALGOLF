import { Injectable, inject } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { DownloadProgress, OfflineFaceService } from '../core/offline-face.service';
import { ToastService } from '../core/toast.service';
import { faceLog } from '../core/face-log';
import { BundleProgress, runBundleJob } from './bundle-progress-dialog';

const MB = 1024 * 1024;

/** The face engine model download as a progress-dialog step. True when files were downloaded. */
export async function downloadModelStep(
  offlineFace: OfflineFaceService,
  p: BundleProgress,
  signal: AbortSignal,
  full = false,
): Promise<boolean> {
  p.step('Face detector: checking…');
  const progress: DownloadProgress = (loaded, total) => {
    const pct = total ? Math.floor((loaded / total) * 100) : null;
    p.step(
      `Downloading face detector ${pct ?? 0} % (${Math.round(loaded / MB)} / ${Math.round(total / MB)} MB)`,
      pct,
    );
  };
  try {
    const r = await offlineFace.downloadModels(progress, signal, full);
    p.done(r.downloaded ? 'Face detector: saved' : 'Face detector: up to date');
    return r.downloaded;
  } catch (err) {
    if (signal.aborted) throw err;
    throw new Error(
      'Face recognition could not be reached. Check that the face engine is running.',
    );
  }
}

/**
 * Opening the event page, scanner or TV: when this PC has no face engine model yet, or an older
 * version than the engine's, download it right away. Cancel stops it, e.g. to import a prepared
 * .nxface file from a USB stick instead (slow venue internet).
 */
@Injectable({ providedIn: 'root' })
export class ModelAutoDownload {
  private offlineFace = inject(OfflineFaceService);
  private dialog = inject(MatDialog);
  private toast = inject(ToastService);
  private running = false; // one at a time across pages

  /** True when a new model was saved (re-check the face data status). */
  async run(): Promise<boolean> {
    if (this.running || !(await this.offlineFace.modelOutdated())) return false;
    this.running = true;
    try {
      const r = await runBundleJob(
        this.dialog,
        'Download face engine model',
        (p, signal) =>
          downloadModelStep(this.offlineFace, p, signal).then(
            () => 'Face detector saved on this PC.',
          ),
        'Needed for face check-in when the internet is down or slow (about 180 MB the first time). ' +
          'Have it on a USB stick? Cancel, then use Import face engine model.',
      );
      faceLog[r.ok ? 'info' : 'warn'](
        `Automatic face engine download: ${r.ok ? 'done' : 'stopped'} — ${r.message}`,
      );
      if (r.ok) this.toast.success(r.message, 6000);
      else if (r.cancelled)
        this.toast.info(
          'Face engine not downloaded. Use Import face engine model, or Download event bundle later.',
          6000,
        );
      return r.ok;
    } finally {
      this.running = false;
    }
  }
}
