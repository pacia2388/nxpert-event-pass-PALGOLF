import { Component, DestroyRef, OnDestroy, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { filter } from 'rxjs';
import { ApiService } from '../../../../core/api.service';
import { ConfirmService } from '../../../../core/confirm.service';
import { Activity, Gender, NominationLive, NominationResultPlace } from '../../../../core/models';
import { RealtimeService } from '../../../../core/realtime.service';
import { AvatarComponent } from '../../../../shared/avatar/avatar';
import { FireworksComponent } from '../raffle/fireworks';

export interface NominationPlayData {
  activityId: number;
}

/** One trophy on the board: the hidden face (alias) and, once shown, the winner. */
interface TrophyCard {
  place: number;
  alias: string;
  gender: Gender | null;
  votes: number;
  name: string | null;
  photo: string | null;
}

/** How long one card spins (matches np-spin in the stylesheet). */
const SPIN_MS = 2400;

/**
 * Full-screen live board for one nomination, for a big screen. Opening it opens a draft nomination;
 * a closed one stays closed. Each place is a trophy with a face-down card; nominees stay hidden
 * behind aliases until voting is closed. The host can reveal one place at a time.
 */
@Component({
  selector: 'app-nomination-play',
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatTooltipModule,
    AvatarComponent,
    FireworksComponent,
  ],
  templateUrl: './nomination-play.html',
  styleUrl: './nomination-play.scss',
})
export class NominationPlayComponent implements OnDestroy {
  private api = inject(ApiService);
  private confirm = inject(ConfirmService);
  private data = inject<NominationPlayData>(MAT_DIALOG_DATA);
  private destroyRef = inject(DestroyRef);
  private revealTimer: ReturnType<typeof setTimeout> | undefined;

  readonly activity = signal<Activity | null>(null);
  readonly live = signal<NominationLive | null>(null);
  private readonly results = signal<NominationResultPlace[] | null>(null);
  readonly revealedCards = signal<ReadonlySet<number>>(new Set());
  readonly revealing = signal(false);
  readonly busy = signal(false);
  /** Why voting could not be opened (e.g. too few people). */
  readonly error = signal<string | null>(null);

  readonly closed = computed(() => this.activity()?.status === 'Closed');
  readonly progress = computed(() => {
    const l = this.live();
    return l && l.total ? (l.submitted / l.total) * 100 : 0;
  });

  readonly nextPlace = computed(() => {
    const cards = this.results() ?? this.live()?.places ?? [];
    const shown = this.revealedCards();
    return cards.reduce(
      (last, card, index) => (shown.has(index) ? last : Math.max(last, card.place)),
      0,
    );
  });
  readonly allRevealed = computed(
    () => !!this.results()?.length && !this.nextPlace() && !this.revealing(),
  );

  /** Face-down cards from the live board; once the results are in, each also carries the winner. */
  readonly cards = computed<TrophyCard[]>(() => {
    const places = this.live()?.places ?? [];
    const results = this.results();
    if (!results) return places.map((p) => ({ ...p, name: null, photo: null }));
    return results.map((r, i) => ({
      place: r.place,
      alias: places[i]?.alias ?? '',
      gender: r.gender,
      votes: r.votes,
      name: r.name,
      photo: r.photoUrl,
    }));
  });

  constructor() {
    const id = this.data.activityId;
    this.api.activity(id).subscribe((a) => {
      if (a.status !== 'Draft') {
        this.activity.set(a);
        this.loadLive();
        return;
      }
      this.api.openNomination(id).subscribe({
        next: (opened) => {
          this.activity.set(opened);
          this.loadLive();
        },
        error: (err) => {
          this.activity.set(a);
          this.error.set(err?.error?.message ?? 'Voting could not be opened.');
        },
      });
    });
    // Every ballot pushes nominationChanged: refresh the board.
    inject(RealtimeService)
      .nominationChanged$.pipe(
        filter((changed) => changed === id),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.loadLive());
    document.documentElement.requestFullscreen?.().catch(() => undefined);
  }

  ngOnDestroy(): void {
    clearTimeout(this.revealTimer);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
  }

  placeLabel(n: number): string {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }

  async closeVoting(): Promise<void> {
    const a = this.activity();
    if (!a || this.busy()) return;
    const ok = await this.confirm.confirm({
      title: 'Close voting?',
      message: 'Links stop working and the winners can be shown. You can open it again later.',
      confirmText: 'Close voting',
      tone: 'error',
    });
    if (!ok) return;
    this.busy.set(true);
    this.api.closeNomination(a.id).subscribe({
      next: (saved) => {
        this.busy.set(false);
        this.activity.set(saved);
        this.loadLive();
      },
      // The error toast is shown by the HTTP interceptor.
      error: () => this.busy.set(false),
    });
  }

  /** Reveals a clicked card, or the remaining cards at the lowest hidden place. */
  showWinners(cardIndex?: number): void {
    const a = this.activity();
    if (a?.status !== 'Closed' || this.busy() || this.revealing() || !this.nextPlace()) return;
    if (cardIndex !== undefined && this.revealedCards().has(cardIndex)) return;

    if (this.results()) {
      this.revealCards(cardIndex);
      return;
    }

    this.busy.set(true);
    this.api
      .nominationResults(a.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (results) => {
          this.busy.set(false);
          this.results.set(results);
          this.revealCards(cardIndex);
        },
        error: () => this.busy.set(false),
      });
  }

  private revealCards(cardIndex?: number): void {
    const results = this.results();
    const place = this.nextPlace();
    if (!results || !place || (cardIndex !== undefined && !results[cardIndex])) return;

    this.revealing.set(true);
    this.revealedCards.update((shown) => {
      const updated = new Set(shown);
      if (cardIndex === undefined) {
        results.forEach((result, index) => {
          if (result.place === place) updated.add(index);
        });
      } else {
        updated.add(cardIndex);
      }
      return updated;
    });
    this.revealTimer = setTimeout(() => this.revealing.set(false), SPIN_MS);
  }

  private loadLive(): void {
    if (this.error()) return;
    this.api.nominationLive(this.data.activityId).subscribe((l) => this.live.set(l));
  }
}
