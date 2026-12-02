import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { firstValueFrom } from 'rxjs';

/** What a bundle job reports while it runs: finished lines, and the current step with its progress. */
export interface BundleProgress {
  done(line: string): void;
  step(line: string, percent?: number | null): void;
}

/** A download or import: reports progress, stops on `signal`, returns the closing message. */
export type BundleJob = (progress: BundleProgress, signal: AbortSignal) => Promise<string>;

interface BundleProgressData {
  title: string;
  job: BundleJob;
  note?: string;
}

/** Outcome: the job's message, or the error message; cancelled = closed by Cancel. */
export interface BundleJobResult {
  ok: boolean;
  message: string;
  cancelled?: boolean;
}

/**
 * Runs a bundle download or import with live progress per step ("Event data: …", "Downloading
 * face detector 63 % (113 / 180 MB)", "Ready"). Cancel stops it; it closes itself on success.
 */
@Component({
  selector: 'app-bundle-progress-dialog',
  imports: [MatDialogModule, MatButtonModule, MatIconModule, MatProgressBarModule],
  template: `
    <h2 mat-dialog-title>{{ data.title }}</h2>
    <mat-dialog-content>
      @if (data.note) {
        <p class="bp-note">{{ data.note }}</p>
      }
      <ul class="bp-lines">
        @for (l of lines(); track $index) {
          <li><mat-icon class="bp-ok">check_circle</mat-icon> {{ l }}</li>
        }
        @if (current(); as c) {
          <li class="bp-current">{{ c }}</li>
        }
      </ul>
      @if (running()) {
        <mat-progress-bar
          [mode]="percent() === null ? 'indeterminate' : 'determinate'"
          [value]="percent() ?? 0"
        />
      } @else if (error(); as e) {
        <p class="bp-error" role="alert">{{ e }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      @if (running()) {
        <button mat-button (click)="cancel()">Cancel</button>
      } @else {
        <button mat-button mat-dialog-close cdkFocusInitial (click)="close()">Close</button>
      }
    </mat-dialog-actions>
  `,
  styles: `
    .bp-lines {
      list-style: none;
      padding: 0;
      margin: 0 0 12px;
      display: grid;
      gap: 6px;
    }
    .bp-lines li {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .bp-ok {
      color: var(--mat-sys-primary);
      font-size: 18px;
      width: 18px;
      height: 18px;
    }
    .bp-current {
      padding-left: 24px;
    }
    .bp-error {
      color: var(--mat-sys-error);
      margin: 0;
    }
    .bp-note {
      margin: 0 0 12px;
      opacity: 0.8;
    }
  `,
})
export class BundleProgressDialogComponent implements OnInit, OnDestroy {
  protected data = inject<BundleProgressData>(MAT_DIALOG_DATA);
  private ref = inject(MatDialogRef<BundleProgressDialogComponent, BundleJobResult>);
  private abort = new AbortController();

  lines = signal<string[]>([]);
  current = signal<string | null>(null);
  percent = signal<number | null>(null);
  running = signal(true);
  error = signal<string | null>(null);

  ngOnInit(): void {
    this.ref.disableClose = true;
    void this.run();
  }

  ngOnDestroy(): void {
    this.abort.abort();
  }

  private async run(): Promise<void> {
    const progress: BundleProgress = {
      done: (line) => {
        this.lines.update((l) => [...l, line]);
        this.current.set(null);
        this.percent.set(null);
      },
      step: (line, percent = null) => {
        this.current.set(line);
        this.percent.set(percent);
      },
    };
    try {
      const message = await this.data.job(progress, this.abort.signal);
      progress.done('Ready');
      this.running.set(false);
      setTimeout(() => this.ref.close({ ok: true, message }), 900);
    } catch (err) {
      this.running.set(false);
      this.ref.disableClose = false;
      if (this.abort.signal.aborted) return;
      this.error.set(err instanceof Error && err.message ? err.message : 'Something went wrong.');
    }
  }

  cancel(): void {
    this.abort.abort();
    this.ref.close({ ok: false, message: 'Cancelled.', cancelled: true });
  }

  close(): void {
    this.ref.close({ ok: false, message: this.error() ?? '' });
  }
}

/** Open the progress dialog for a job; resolves once it closes. */
export function runBundleJob(
  dialog: MatDialog,
  title: string,
  job: BundleJob,
  note?: string,
): Promise<BundleJobResult> {
  const ref = dialog.open<BundleProgressDialogComponent, BundleProgressData, BundleJobResult>(
    BundleProgressDialogComponent,
    { data: { title, job, note }, width: '460px', maxWidth: '94vw', autoFocus: false },
  );
  return firstValueFrom(ref.afterClosed()).then((r) => r ?? { ok: false, message: '' });
}
