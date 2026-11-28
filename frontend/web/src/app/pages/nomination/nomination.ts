import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { ApiService } from '../../core/api.service';
import { PublicNomination } from '../../core/models';
import { AvatarComponent } from '../../shared/avatar/avatar';

// Public page opened from a personal nomination link. No sign-in; the token is the voter.
// Names only by default: photos load on request (all, or one row at a time).
@Component({
  selector: 'app-nomination',
  imports: [
    RouterLink,
    MatButtonModule,
    MatCardModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatSlideToggleModule,
    AvatarComponent,
  ],
  templateUrl: './nomination.html',
  styleUrl: './nomination.scss',
})
export class NominationComponent implements OnInit {
  private api = inject(ApiService);
  private route = inject(ActivatedRoute);

  token = '';
  readonly loading = signal(true);
  readonly info = signal<PublicNomination | null>(null);
  readonly picks = signal<number[]>([]);
  readonly photos = signal<Record<number, string>>({});
  /** Rows whose photo is shown. */
  readonly shown = signal<Set<number>>(new Set());
  readonly showAll = signal(false);
  readonly saving = signal(false);
  readonly done = signal(false);
  readonly error = signal<string | null>(null);

  readonly hasPhotos = computed(() => !!this.info()?.nominees.some((n) => n.hasPhoto));
  readonly full = computed(() => this.picks().length >= (this.info()?.maxPicks ?? 1));

  ngOnInit(): void {
    this.token = this.route.snapshot.paramMap.get('token') ?? '';
    if (!this.token) {
      this.loading.set(false);
      return;
    }
    this.api.publicNomination(this.token).subscribe({
      next: (info) => {
        this.info.set(info);
        this.picks.set(info.myPicks);
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }

  toggle(id: number): void {
    const info = this.info()!;
    const picks = this.picks();
    if (picks.includes(id)) this.picks.set(picks.filter((x) => x !== id));
    // One pick allowed: picking another swaps it.
    else if (info.maxPicks === 1) this.picks.set([id]);
    else if (!this.full()) this.picks.set([...picks, id]);
  }

  setShowAll(on: boolean): void {
    this.showAll.set(on);
    if (!on) {
      this.shown.set(new Set());
      return;
    }
    const ids = this.info()!
      .nominees.filter((n) => n.hasPhoto)
      .map((n) => n.id);
    // No ids = every photo in one request (keeps the URL short for a big list).
    this.api.publicNominationPhotos(this.token).subscribe((p) => {
      this.photos.set(p);
      this.shown.set(new Set(ids));
    });
  }

  togglePhoto(id: number): void {
    const shown = new Set(this.shown());
    if (shown.delete(id)) {
      this.shown.set(shown);
      return;
    }
    this.loadPhotos([id], () => this.shown.set(new Set(shown).add(id)));
  }

  submit(): void {
    if (!this.picks().length || this.saving()) return;
    this.saving.set(true);
    this.error.set(null);
    this.api.submitNomination(this.token, this.picks()).subscribe({
      next: () => {
        this.saving.set(false);
        this.done.set(true);
      },
      error: (err) => {
        this.saving.set(false);
        this.error.set(err?.error?.message ?? 'Could not save your vote. Please try again.');
      },
    });
  }

  /** Back from the thank-you screen to change the vote. */
  edit(): void {
    this.done.set(false);
    this.info.update((i) => (i ? { ...i, submitted: true } : i));
  }

  private loadPhotos(ids: number[], then: () => void): void {
    const missing = ids.filter((id) => !this.photos()[id]);
    if (!missing.length) {
      then();
      return;
    }
    this.api.publicNominationPhotos(this.token, missing).subscribe((p) => {
      this.photos.update((all) => ({ ...all, ...p }));
      then();
    });
  }
}
