import { HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatSlideToggleChange, MatSlideToggleModule } from '@angular/material/slide-toggle';
import { firstValueFrom, Observable } from 'rxjs';
import { ApiService } from '../../../core/api.service';
import { CheckInImageAttendee, CheckInImageSettings } from '../../../core/models';
import { OfflineService } from '../../../core/offline.service';

interface DialogData {
  eventId: number;
  eventTitle: string;
  registrationIds: number[];
}

interface ImageRow extends CheckInImageAttendee {
  preview: string | null;
  busy: boolean;
  error: string | null;
  message: string | null;
}

@Component({
  selector: 'app-check-in-image-dialog',
  imports: [MatDialogModule, MatButtonModule, MatSlideToggleModule],
  templateUrl: './check-in-image-dialog.html',
  styleUrl: './check-in-image-dialog.scss',
})
export class CheckInImageDialogComponent {
  private readonly api = inject(ApiService);
  private readonly offline = inject(OfflineService);
  private readonly destroyRef = inject(DestroyRef);
  readonly ref = inject(MatDialogRef<CheckInImageDialogComponent>);
  readonly data = inject<DialogData>(MAT_DIALOG_DATA);

  readonly loading = signal(true);
  readonly loadError = signal(false);
  readonly rows = signal<ImageRow[]>([]);

  constructor() {
    this.destroyRef.onDestroy(() => {
      for (const row of this.rows()) this.revokePreview(row.preview);
    });
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.loadError.set(false);
    try {
      const attendees = await firstValueFrom(
        this.api.checkInImageAttendees(this.data.eventId, this.data.registrationIds),
      );
      if (this.destroyRef.destroyed) return;
      const rows = attendees.map((attendee) => ({
        ...attendee,
        preview: null,
        busy: false,
        error: null,
        message: null,
      }));
      this.rows.set(rows);
      void this.loadPreviews(rows);
    } catch {
      this.loadError.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  initials(name: string): string {
    return name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0])
      .join('')
      .toUpperCase();
  }

  selected(row: ImageRow, input: HTMLInputElement): void {
    const files = input.files;
    if (files) this.upload(row, files);
    input.value = '';
  }

  dropped(row: ImageRow, event: DragEvent): void {
    event.preventDefault();
    if (event.dataTransfer) this.upload(row, event.dataTransfer.files);
  }

  remove(row: ImageRow): void {
    void this.save(row, this.api.removeAttendeeCheckInImage(this.data.eventId, row.registrationId));
  }

  toggleOverlay(row: ImageRow, event: MatSlideToggleChange): void {
    event.source.checked = row.showOverlay;
    void this.save(
      row,
      this.api.setAttendeeCheckInOverlay(this.data.eventId, row.registrationId, event.checked),
    );
  }

  private upload(row: ImageRow, files: FileList): void {
    if (this.current(row.registrationId)?.busy || !files.length) return;
    if (files.length !== 1) {
      this.update(row.registrationId, {
        error: 'Choose one image for this attendee.',
        message: null,
      });
      return;
    }
    const file = files[0];
    void this.save(
      row,
      this.api.setAttendeeCheckInImage(this.data.eventId, row.registrationId, file),
      file,
    );
  }

  private async save(
    row: ImageRow,
    request: Observable<CheckInImageSettings>,
    file?: File,
  ): Promise<void> {
    const current = this.current(row.registrationId);
    if (!current || current.busy) return;
    this.update(row.registrationId, { busy: true, error: null, message: null });
    try {
      const settings = await firstValueFrom(request);
      if (this.destroyRef.destroyed) return;
      const latest = this.current(row.registrationId)!;
      const changed = latest.checkInImageFile !== settings.checkInImageFile;
      if (changed) this.revokePreview(latest.preview);
      const preview = file && changed ? URL.createObjectURL(file) : changed ? null : latest.preview;
      const message = changed && !settings.checkInImageFile ? 'Image cleared.' : 'Saved';
      const saved = { ...latest, ...settings, preview, busy: false, message };
      this.update(row.registrationId, saved);
      if (settings.checkInImageFile && !preview) void this.loadPreviews([saved]);
    } catch (err) {
      if (!this.destroyRef.destroyed)
        this.update(row.registrationId, {
          busy: false,
          error:
            err instanceof HttpErrorResponse && typeof err.error?.message === 'string'
              ? err.error.message
              : 'Could not save this attendee’s check-in image settings.',
        });
    }
  }

  private async loadPreviews(rows: ImageRow[]): Promise<void> {
    const saved = await this.offline.getBundle(this.data.eventId).catch(() => null);
    const images = new Map<string, string>();
    for (const row of rows) {
      if (this.destroyRef.destroyed) return;
      const file = row.checkInImageFile;
      if (!file) continue;
      const preview =
        saved?.checkInImages?.[file] ??
        images.get(file) ??
        (await this.offline.presentationImage(file).catch(() => null));
      if (!preview || this.destroyRef.destroyed) continue;
      images.set(file, preview);
      const current = this.current(row.registrationId);
      if (current?.checkInImageFile === file && !current.preview)
        this.update(row.registrationId, { preview });
    }
  }

  private current(id: number): ImageRow | undefined {
    return this.rows().find((row) => row.registrationId === id);
  }

  private update(id: number, patch: Partial<ImageRow>): void {
    this.rows.update((rows) =>
      rows.map((row) => (row.registrationId === id ? { ...row, ...patch } : row)),
    );
  }

  private revokePreview(preview: string | null): void {
    if (preview?.startsWith('blob:')) URL.revokeObjectURL(preview);
  }
}
