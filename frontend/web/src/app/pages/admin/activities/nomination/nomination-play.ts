import { Component, OnDestroy, computed, inject, signal } from '@angular/core';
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
/** Time between two cards starting to spin. */
const STAGGER_MS = 1400;

/**
 * Full-screen live board for one nomination, for a big screen. Opening it opens a draft nomination;
 * a closed one stays closed. Each place is a trophy with a face-down card; nominees stay hidden
 * behind aliases until voting is closed and Show winners spins the cards round, last place first.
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
  private timers: ReturnType<typeof setTimeout>[] = [];

  readonly activity = signal<Activity | null>(null);
  readonly live = signal<NominationLive | null>(null);
  readonly results = signal<NominationResultPlace[] | null>(null);
  /** Indexes of the cards that have spun round to the winner. */
  readonly spun = signal<ReadonlySet<number>>(new Set());
  readonly revealing = signal(false);
  readonly celebrate = signal(false);
  readonly busy = signal(false);
  /** Why voting could not be opened (e.g. too few people). */
  readonly error = signal<string | null>(null);

  readonly closed = computed(() => this.activity()?.status === 'Closed');
  readonly progress = computed(() => {
    const l = this.live();
    return l && l.total ? (l.submitted / l.total) * 100 : 0;
  });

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
    this.timers.forEach(clearTimeout);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
  }

  placeLabel(n: number): string {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }

  /** Podium order on the stage: 2nd, 1st, 3rd, then the rest. */
  podiumOrder(place: number): number {
    return place === 1 ? 2 : place === 2 ? 1 : place;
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

  /** Loads the winners, then spins the cards round one by one, last place first. */
  showWinners(): void {
    const a = this.activity();
    if (!a || this.busy() || this.revealing() || this.results()) return;
    this.busy.set(true);
    this.api.nominationResults(a.id).subscribe({
      next: (results) => {
        this.busy.set(false);
        this.results.set(results);
        this.revealing.set(true);
        const order = results.map((_, i) => i).sort((x, y) => results[y].place - results[x].place);
        order.forEach((i, step) =>
          this.later(step * STAGGER_MS, () => this.spun.update((s) => new Set(s).add(i))),
        );
        this.later((order.length - 1) * STAGGER_MS + SPIN_MS, () => {
          this.revealing.set(false);
          this.celebrate.set(true);
        });
      },
      error: () => this.busy.set(false),
    });
  }

  private later(ms: number, run: () => void): void {
    this.timers.push(setTimeout(run, Math.max(0, ms)));
  }

  private loadLive(): void {
    if (this.error()) return;
    this.api.nominationLive(this.data.activityId).subscribe((l) => this.live.set(l));
  }
}
