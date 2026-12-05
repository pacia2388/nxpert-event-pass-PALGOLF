import { Component, afterNextRender, inject, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatDividerModule } from '@angular/material/divider';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatTooltipModule } from '@angular/material/tooltip';
import { OfflineService } from '../core/offline.service';
import { OfflineFaceService } from '../core/offline-face.service';
import { saveFile } from '../core/offline-bundle';
import { ToastService } from '../core/toast.service';
import { BundleProgress, runBundleJob } from './bundle-progress-dialog';
import { ModelAutoDownload, downloadModelStep } from './model-download';
import { faceLog } from '../core/face-log';

/**
 * The event bundle split buttons (plan step 4c), shared by the event page and the scanner:
 * - **Download event bundle ▾** (event page only): click = event data + face engine model into
 *   this browser; ▾ = either one, also saved as a file for another PC.
 * - **Import bundle ▾**: click = event data from a file (.nxdata or an old .json bundle);
 *   ▾ = face engine model from a file (.nxface).
 * Everything lands in this browser's storage, which the scanner and the Face TV read.
 */
@Component({
  selector: 'app-bundle-buttons',
  imports: [MatButtonModule, MatDividerModule, MatIconModule, MatMenuModule, MatTooltipModule],
  template: `
    @if (download()) {
      <span class="bb-split">
        <button
          mat-stroked-button
          class="bb-main"
          (click)="downloadAll()"
          [matTooltip]="
            modelStatus() ||
            'Save this event’s data and the face engine in this browser, for check-in when the internet is down or slow'
          "
        >
          <mat-icon [class.bb-model-alert]="modelStatus()">{{
            modelStatus() ? 'error' : 'cloud_download'
          }}</mat-icon>
          Download event bundle
        </button>
        <button
          mat-stroked-button
          class="bb-more"
          [matMenuTriggerFor]="downloadMenu"
          [attr.aria-label]="
            modelStatus() ? 'More download options. ' + modelStatus() : 'More download options'
          "
        >
          <mat-icon>arrow_drop_down</mat-icon>
        </button>
      </span>
      <mat-menu #downloadMenu="matMenu">
        <button mat-menu-item (click)="downloadEventDataFile()">
          <mat-icon>description</mat-icon>
          <span class="bb-item">
            Download event data
            <small
              >Contains attendees' face data. Keep the file safe and delete it after the
              event.</small
            >
          </span>
        </button>
        <button mat-menu-item [class.bb-model-action]="modelStatus()" (click)="downloadModelFile()">
          <mat-icon>memory</mat-icon> <span>Download face engine model</span>
        </button>
        <mat-divider />
        <button mat-menu-item (click)="eventFile.click()">
          <mat-icon>upload_file</mat-icon> Import bundle
        </button>
        <button mat-menu-item [class.bb-model-action]="modelStatus()" (click)="modelFile.click()">
          <mat-icon>memory</mat-icon> <span>Import face engine model</span>
        </button>
      </mat-menu>
    } @else {
      <span class="bb-split">
        <button
          mat-stroked-button
          class="bb-main"
          (click)="eventFile.click()"
          matTooltip="Load event data saved on another PC (.nxdata or a local bundle .json)"
        >
          <mat-icon>upload_file</mat-icon> Import bundle
        </button>
        <button
          mat-stroked-button
          class="bb-more"
          [matMenuTriggerFor]="importMenu"
          aria-label="More import options"
        >
          <mat-icon>arrow_drop_down</mat-icon>
        </button>
      </span>
      <mat-menu #importMenu="matMenu">
        <button mat-menu-item (click)="modelFile.click()">
          <mat-icon>memory</mat-icon> Import face engine model
        </button>
      </mat-menu>
    }
    <input
      #eventFile
      type="file"
      accept=".nxdata,.json,application/json"
      hidden
      (change)="importEventData($event)"
    />
    <input #modelFile type="file" accept=".nxface" hidden (change)="importModel($event)" />
  `,
  styles: `
    :host {
      display: contents;
    }
    .bb-split {
      display: inline-flex;
    }
    .bb-model-alert,
    .bb-model-action mat-icon {
      color: var(--mat-sys-error);
    }
    .bb-model-action {
      background-color: color-mix(in srgb, var(--mat-sys-error) 10%, transparent);
      box-shadow: inset 3px 0 var(--mat-sys-error);
    }
    .bb-model-action span {
      font-weight: 600;
    }
    .bb-main {
      border-top-right-radius: 0;
      border-bottom-right-radius: 0;
    }
    .bb-more {
      min-width: 0;
      padding: 0 4px;
      margin-left: -1px;
      border-top-left-radius: 0;
      border-bottom-left-radius: 0;
    }
    .bb-more mat-icon {
      margin: 0;
    }
    .bb-item {
      display: flex;
      flex-direction: column;
      line-height: 1.3;
      padding: 4px 0;
    }
    .bb-item small {
      opacity: 0.75;
      white-space: normal;
      max-width: 260px;
    }
  `,
})
export class BundleButtonsComponent {
  private offline = inject(OfflineService);
  private offlineFace = inject(OfflineFaceService);
  private dialog = inject(MatDialog);
  private toast = inject(ToastService);

  eventId = input.required<number>();
  /** Show "Download event bundle ▾" (the event page; the scanner only imports). */
  download = input(false);
  /** Something new was saved in this browser (re-check the face data status). */
  changed = output<void>();

  private autoModel = inject(ModelAutoDownload);
  protected readonly modelStatus = signal<string | null>(null);
  private modelStatusCheck = 0;

  constructor() {
    afterNextRender(() => {
      if (this.download()) {
        void this.checkModelStatus();
      } else {
        void this.autoModel.run().then((saved) => saved && this.changed.emit());
      }
    });
  }

  private async checkModelStatus(): Promise<void> {
    const check = ++this.modelStatusCheck;
    const saved = await this.offlineFace.savedModel();
    const message = !saved
      ? 'The offline face engine is missing from this browser.'
      : (await this.offlineFace.modelOutdated())
        ? 'The offline face engine is outdated.'
        : null;
    if (check === this.modelStatusCheck) this.modelStatus.set(message);
  }

  // Returns true when the job was cancelled.
  private async run(
    title: string,
    job: (p: BundleProgress, s: AbortSignal) => Promise<string>,
    updatesModel = false,
  ): Promise<boolean> {
    const r = await runBundleJob(this.dialog, title, job);
    if (r.ok) {
      this.toast.success(r.message, 6000);
      if (updatesModel && this.download()) void this.checkModelStatus();
    }
    faceLog[r.ok ? 'info' : 'warn'](
      `${title} (event ${this.eventId()}): ${r.ok ? 'done' : 'stopped'} — ${r.message}`,
    );
    this.changed.emit();
    return !!r.cancelled;
  }

  downloadAll(): Promise<boolean> {
    return this.run(
      'Download event bundle',
      async (p, signal) => {
        p.step('Checking for event data changes…');
        await this.offline.refreshBundle(this.eventId(), 'sync');
        p.done('Local event data is up to date.');
        const downloaded = await downloadModelStep(this.offlineFace, p, signal);
        return downloaded
          ? 'Local event data is up to date. Face engine model updated.'
          : 'Local event data and face engine model are up to date.';
      },
      true,
    );
  }

  downloadEventDataFile(): Promise<boolean> {
    return this.run('Download event data', async (p) => {
      p.step('Downloading the complete event data…');
      const eventId = this.eventId();
      const downloaded = await this.offline.refreshBundle(eventId, 'full');
      const file = await this.offline.exportEventData(eventId, downloaded);
      if (!file) throw new Error('Not downloaded yet — connect to the server first.');
      saveFile(file.blob, file.name);
      const b = file.bundle;
      const faces = b.faceData?.people.length
        ? `, face data for ${b.faceData.people.length} people`
        : ', no face data';
      const images = Object.keys(b.checkInImages ?? {}).length;
      const artwork = images ? `, ${images} check-in ${images === 1 ? 'image' : 'images'}` : '';
      return `Event data: ${b.members.length} members, ${b.registrations.length} registrations${faces}${artwork} (~${Math.round(file.blob.size / 1024)} KB).`;
    });
  }

  downloadModelFile(): Promise<boolean> {
    return this.run(
      'Download face engine model',
      async (p, signal) => {
        await downloadModelStep(this.offlineFace, p, signal, true);
        p.step('Preparing the file…');
        const file = await this.offlineFace.exportModelFile();
        if (!file) throw new Error('Not downloaded yet — connect to the server first.');
        saveFile(file.blob, file.name);
        return `Face engine model saved as ${file.name}.`;
      },
      true,
    );
  }

  async importEventData(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // allow re-importing the same file
    if (!file) return;
    await this.run('Import event data', async (p) => {
      p.step(`Reading ${file.name}…`);
      const b = await this.offline.importEventData(file, this.eventId());
      p.done(`Event data: ${b.members.length} members, ${b.registrations.length} registrations`);
      const status = await this.offlineFace.status(this.eventId());
      const faces = b.faceData ? `, face data for ${b.faceData.people.length} people` : '';
      const hint =
        status.mismatch || (!status.model && b.faceData?.people.length)
          ? ' Import the matching face engine model to use face check-in.'
          : '';
      return `Bundle loaded: ${b.members.length} members, ${b.registrations.length} registrations${faces}.${hint}`;
    });
  }

  async importModel(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    await this.run(
      'Import face engine model',
      async (p) => {
        const model = await this.offlineFace.importModelFile(file, (loaded, total) => {
          const pct = total ? Math.floor((loaded / total) * 100) : null;
          p.step(`Reading ${file.name} ${pct ?? 0} %`, pct);
        });
        p.done('Face detector: imported and checked');
        const status = await this.offlineFace.status(this.eventId());
        return status.mismatch
          ? `Face engine ${model} imported. The saved event data was made with another model: download or import it again.`
          : `Face engine ${model} imported.`;
      },
      true,
    );
  }
}
