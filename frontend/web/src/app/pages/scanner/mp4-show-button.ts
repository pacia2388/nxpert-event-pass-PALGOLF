import { Component, DestroyRef, OnInit, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TvBannerService } from '../../core/tv-banner.service';

@Component({
  selector: 'app-mp4-show-button',
  imports: [MatButtonModule, MatIconModule],
  template: `
    <button mat-stroked-button type="button" [disabled]="busy()" (click)="mp4File.click()">
      <mat-icon>movie</mat-icon> MP4 Show
    </button>
    @if (name()) {
      <button
        mat-button
        type="button"
        [disabled]="busy()"
        (click)="clear()"
        aria-label="Clear MP4 Show"
      >
        Clear MP4
      </button>
    }
    <input #mp4File type="file" accept=".mp4,video/mp4" hidden (change)="choose(mp4File)" />
    @if (busy()) {
      <span class="status" role="status">Checking MP4 Show…</span>
    } @else if (name(); as filename) {
      <span class="status" role="status">{{ filename }} · Saved in this browser</span>
    }
    @if (error(); as message) {
      <span class="status error-text" role="alert">{{ message }}</span>
    }
  `,
  styles: `
    :host {
      display: contents;
    }
    .status {
      flex-basis: 100%;
      min-width: 0;
      overflow-wrap: anywhere;
      font-size: 0.85rem;
    }
  `,
})
export class Mp4ShowButtonComponent implements OnInit {
  readonly eventId = input.required<number>();
  readonly name = signal<string | null>(null);
  readonly busy = signal(true);
  readonly error = signal<string | null>(null);
  private readonly media = inject(TvBannerService);
  private readonly destroyRef = inject(DestroyRef);

  ngOnInit(): void {
    void this.load();
  }

  async choose(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    input.value = '';
    if (!file || this.busy()) return;
    await this.update(async () => (await this.media.saveMp4(this.eventId(), file)).name);
  }

  async clear(): Promise<void> {
    if (this.busy() || !this.name()) return;
    await this.update(async () => {
      await this.media.removeMp4(this.eventId());
      return null;
    });
  }

  private async load(): Promise<void> {
    await this.update(async () => (await this.media.loadMp4(this.eventId()))?.name ?? null);
  }

  private async update(operation: () => Promise<string | null>): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      const name = await operation();
      if (!this.destroyRef.destroyed) this.name.set(name);
    } catch (error) {
      if (!this.destroyRef.destroyed) {
        this.error.set(
          error instanceof DOMException && error.name === 'QuotaExceededError'
            ? 'There is not enough browser storage for this MP4.'
            : error instanceof Error
              ? error.message
              : 'Could not update MP4 Show in this browser.',
        );
      }
    } finally {
      if (!this.destroyRef.destroyed) this.busy.set(false);
    }
  }
}
