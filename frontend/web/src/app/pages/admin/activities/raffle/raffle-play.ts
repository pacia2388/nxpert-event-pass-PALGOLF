import { DatePipe } from '@angular/common';
import {
  Component,
  ElementRef,
  OnDestroy,
  computed,
  effect,
  inject,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { A11yModule } from '@angular/cdk/a11y';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../../../../core/api.service';
import {
  Activity,
  ActivityParticipant,
  RaffleDraw,
  RafflePrize,
  RaffleWinner,
} from '../../../../core/models';
import { ToastService } from '../../../../core/toast.service';
import { AvatarComponent } from '../../../../shared/avatar/avatar';
import { FireworksComponent } from './fireworks';
import { RaffleWheelComponent } from './raffle-wheel';
import { buildSlices, sameWheelRoster } from './wheel-math';

export interface RafflePlayData {
  activityId: number;
}

/** The winners on show after a spin, and what was done with each (remove one / all entries). */
interface Reveal {
  winners: RaffleWinner[];
  entries: Record<number, number>;
  done: Record<number, 'one' | 'all'>;
  busy: number | null;
}

export const MIN_SPIN_SECONDS = 2;
export const MAX_SPIN_SECONDS = 30;

/**
 * Full-screen stage for one raffle: only the wheel(s), the prizes / winners and Spin. The server
 * draws the winners; the wheels spin to them, then the winners are revealed with fireworks.
 */
@Component({
  selector: 'app-raffle-play',
  imports: [
    A11yModule,
    DatePipe,
    MatButtonModule,
    MatDialogModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatTooltipModule,
    AvatarComponent,
    FireworksComponent,
    RaffleWheelComponent,
  ],
  templateUrl: './raffle-play.html',
  styleUrl: './raffle-play.scss',
})
export class RafflePlayComponent implements OnDestroy {
  private api = inject(ApiService);
  private toast = inject(ToastService);
  private data = inject<RafflePlayData>(MAT_DIALOG_DATA);

  readonly minSeconds = MIN_SPIN_SECONDS;
  readonly maxSeconds = MAX_SPIN_SECONDS;
  readonly maxWheels = 10;

  readonly activity = signal<Activity | null>(null);
  readonly participants = signal<ActivityParticipant[]>([]);
  readonly draws = signal<RaffleDraw[]>([]);
  /** Picked prize id; 0 = no prize. */
  readonly prizeId = signal(0);
  readonly seconds = signal(5);
  readonly sideTab = signal<'prizes' | 'winners'>('prizes');
  readonly spinning = signal(false);
  readonly reveal = signal<Reveal | null>(null);
  protected readonly wheelRows = signal(1);

  private readonly wheelRoster = computed(() => this.participants().filter((p) => p.entries > 0), {
    equal: sameWheelRoster,
  });
  readonly slices = computed(() => buildSlices(this.wheelRoster()));
  readonly wheelIndexes = computed(() =>
    Array.from({ length: this.activity()?.wheelCount ?? 0 }, (_, i) => i),
  );
  readonly people = computed(() => this.wheelRoster().length);
  /** Why Spin can't go, or null. */
  readonly blocked = computed(() => {
    const a = this.activity();
    if (!a) return 'Loading…';
    if (this.people() < a.wheelCount)
      return `Add at least ${a.wheelCount} ${a.wheelCount === 1 ? 'person' : 'people'} to spin.`;
    const prize = a.prizes.find((p) => p.id === this.prizeId());
    if (prize && this.left(prize) < a.wheelCount) return `Not enough "${prize.name}" left.`;
    return null;
  });

  private wheels = viewChildren(RaffleWheelComponent);
  private readonly wheelLayout = viewChild<ElementRef<HTMLDivElement>>('wheelLayout');

  constructor() {
    this.load(true);
    effect((onCleanup) => {
      const layout = this.wheelLayout()?.nativeElement;
      if (!layout || typeof ResizeObserver === 'undefined') return;

      const observer = new ResizeObserver(() => {
        const rows = new Set(
          Array.from(layout.children, (wheel) => (wheel as HTMLElement).offsetTop),
        );
        this.wheelRows.set(Math.max(1, rows.size));
      });
      observer.observe(layout);
      onCleanup(() => observer.disconnect());
    });
    // Real full screen where the browser allows it; the dialog already fills the window.
    document.documentElement.requestFullscreen?.().catch(() => undefined);
  }

  ngOnDestroy(): void {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
  }

  left(p: RafflePrize): number {
    return p.quantity - p.awarded;
  }

  changeSeconds(by: number): void {
    this.seconds.update((s) => Math.min(MAX_SPIN_SECONDS, Math.max(MIN_SPIN_SECONDS, s + by)));
  }

  setWheels(count: number): void {
    const a = this.activity();
    if (!a || this.spinning() || count < 1 || count > this.maxWheels) return;
    // load(false) re-picks a prize when the current one no longer has enough left for every wheel.
    this.api
      .updateActivity(a.id, { title: a.title, wheelCount: count })
      .subscribe(() => this.load(false));
  }

  async spin(): Promise<void> {
    const a = this.activity();
    if (!a || this.blocked() || this.spinning()) return;
    this.spinning.set(true);
    try {
      const result = await firstValueFrom(this.api.spinRaffle(a.id, this.prizeId() || null));
      const wheels = this.wheels();
      const ms = this.seconds() * 1000;
      await Promise.all(
        result.winners.map((w) =>
          w.participantId ? wheels[w.wheelIndex]?.spinTo(w.participantId, ms) : Promise.resolve(),
        ),
      );
      this.reveal.set({
        winners: result.winners,
        entries: Object.fromEntries(this.participants().map((p) => [p.id, p.entries])),
        done: {},
        busy: null,
      });
    } catch {
      // The error toast is shown by the HTTP interceptor.
    } finally {
      this.spinning.set(false);
      this.load(false);
    }
  }

  entriesOf(r: Reveal, w: RaffleWinner): number {
    return w.participantId ? (r.entries[w.participantId] ?? 0) : 0;
  }

  /** Takes one entry (all = false) or every entry away from a winner; 0 takes them off the wheel. */
  removeEntries(w: RaffleWinner, all: boolean): void {
    const r = this.reveal();
    const a = this.activity();
    if (!r || !a || !w.participantId) return;
    this.reveal.set({ ...r, busy: w.drawId });
    const entries = all ? 0 : this.entriesOf(r, w) - 1;
    this.api.setParticipantEntries(a.id, w.participantId, entries).subscribe({
      next: () => {
        this.reveal.update(
          (x) => x && { ...x, busy: null, done: { ...x.done, [w.drawId]: all ? 'all' : 'one' } },
        );
        this.load(false);
      },
      error: () => this.reveal.update((x) => x && { ...x, busy: null }),
    });
  }

  closeReveal(event?: Event): void {
    // Esc closes only the winners, not the whole Play view.
    event?.stopPropagation();
    this.reveal.set(null);
  }

  private load(first: boolean): void {
    const id = this.data.activityId;
    this.api.activity(id).subscribe((a) => {
      this.activity.set(a);
      const current = a.prizes.find((p) => p.id === this.prizeId());
      // Start on (or move on to) the first prize that still has enough left.
      if (first || !current || this.left(current) < a.wheelCount)
        this.prizeId.set(a.prizes.find((p) => this.left(p) >= a.wheelCount)?.id ?? 0);
    });
    this.api.activityParticipants(id).subscribe((list) => {
      this.participants.set(list);
      if (first && !list.length) this.toast.warning('This raffle has no people yet.');
    });
    this.api.raffleDraws(id).subscribe((d) => this.draws.set(d));
  }
}
