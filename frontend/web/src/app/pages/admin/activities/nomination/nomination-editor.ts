import {
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  model,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Observable, Subscription, filter } from 'rxjs';
import { ApiService } from '../../../../core/api.service';
import { ConfirmService } from '../../../../core/confirm.service';
import {
  Activity,
  ActivityParticipant,
  NominationLive,
  NominationResultPlace,
} from '../../../../core/models';
import { RealtimeService } from '../../../../core/realtime.service';
import { ToastService } from '../../../../core/toast.service';
import { ActivityParticipantsComponent } from '../../../../shared/activity-participants/activity-participants';
import { AvatarComponent } from '../../../../shared/avatar/avatar';

/**
 * One nomination: picks per ballot and places, Open / Close, the people (each gets a personal
 * link), the live board (aliases only while open) and, once closed, the winners.
 */
@Component({
  selector: 'app-nomination-editor',
  imports: [
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatTooltipModule,
    ActivityParticipantsComponent,
    AvatarComponent,
  ],
  templateUrl: './nomination-editor.html',
  styleUrl: './nomination-editor.scss',
})
export class NominationEditorComponent {
  private api = inject(ApiService);
  private toast = inject(ToastService);
  private confirm = inject(ConfirmService);
  private realtime = inject(RealtimeService);
  private readonly destroyRef = inject(DestroyRef);
  private boardRequest?: Subscription;

  readonly activity = model.required<Activity>();
  /** Asks the page to open the full-screen live board for this nomination. */
  readonly playActivity = output<number>();
  readonly initialParticipants = input.required<ActivityParticipant[]>();
  readonly initialLive = input.required<NominationLive | null>();
  readonly photosEnabled = input(true);
  readonly participants = linkedSignal(() => this.initialParticipants());
  readonly live = linkedSignal(() => this.initialLive());
  readonly results = signal<NominationResultPlace[] | null>(null);
  readonly busy = signal(false);

  readonly notSent = computed(
    () =>
      this.participants().filter((p) => p.inviteStatus === 'Pending' || p.inviteStatus === 'Failed')
        .length,
  );
  readonly topVotes = computed(() =>
    Math.max(1, ...(this.live()?.places.map((p) => p.votes) ?? [])),
  );
  /** Winners grouped by place (ties share one). */
  readonly podium = computed(() => {
    const groups = new Map<number, NominationResultPlace[]>();
    for (const r of this.results() ?? []) groups.set(r.place, [...(groups.get(r.place) ?? []), r]);
    return [...groups.entries()].map(([place, people]) => ({
      place,
      people,
      votes: people[0].votes,
    }));
  });

  private list = viewChild(ActivityParticipantsComponent);

  picks = 1;
  places = 1;

  constructor() {
    effect(() => {
      const a = this.activity();
      this.picks = a.maxPicks;
      this.places = a.places;
    });
    // A ballot, open or close anywhere: refresh the board and who voted.
    this.realtime.nominationChanged$
      .pipe(
        filter((id) => id === this.activity().id),
        takeUntilDestroyed(),
      )
      .subscribe(() => {
        this.loadBoard();
        this.list()?.load(this.activity().id);
      });
  }

  placeLabel(n: number): string {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }

  private loadBoard(): void {
    const a = this.activity();
    this.boardRequest?.unsubscribe();
    this.results.set(null);
    if (a.status === 'Draft') {
      this.live.set(null);
      return;
    }
    this.boardRequest = this.api
      .nominationLive(a.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (board) => {
          if (this.activity().id === a.id) this.live.set(board);
        },
        error: () => {},
      });
  }

  saveSettings(): void {
    const a = this.activity();
    if (this.picks === a.maxPicks && this.places === a.places) return;
    if (!(this.picks >= 1 && this.picks <= 50) || !(this.places >= 1 && this.places <= 10)) {
      this.toast.warning('Picks must be 1–50 and places 1–10.');
      return;
    }
    this.api
      .updateActivity(a.id, { title: a.title, maxPicks: this.picks, places: this.places })
      .subscribe({
        next: (saved) => {
          this.applyActivity(saved);
          this.toast.success('Saved.');
        },
        error: () => {
          this.picks = a.maxPicks;
          this.places = a.places;
        },
      });
  }

  open(): void {
    this.run(this.api.openNomination(this.activity().id), (saved) => {
      if (this.applyActivity(saved) && this.notSent())
        this.toast.info('Voting is open. Send the links so people can vote.');
    });
  }

  async close(): Promise<void> {
    const id = this.activity().id;
    const ok = await this.confirm.confirm({
      title: 'Close voting?',
      message: 'Links stop working and the winners can be shown. You can open it again later.',
      confirmText: 'Close voting',
      tone: 'error',
    });
    if (!ok || this.destroyRef.destroyed || this.activity().id !== id) return;
    this.run(this.api.closeNomination(id), (saved) => this.applyActivity(saved));
  }

  sendLinks(): void {
    const id = this.activity().id;
    this.run(this.api.sendNominationLinks(id), (r) => {
      if (r.sent) this.toast.success(`${r.sent} link${r.sent === 1 ? '' : 's'} sent.`);
      else this.toast.warning('No link could be sent.');
      this.list()?.load(id);
    });
  }

  /** Picks up a status change made elsewhere (Play opens voting). */
  reload(): void {
    this.api
      .activity(this.activity().id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (activity) => this.applyActivity(activity),
        error: () => {},
      });
  }

  showWinners(): void {
    const id = this.activity().id;
    this.api
      .nominationResults(id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (results) => {
          if (this.activity().id === id && this.activity().status === 'Closed') {
            this.results.set(results);
          }
        },
        error: () => {},
      });
  }

  private applyActivity(activity: Activity): boolean {
    if (this.destroyRef.destroyed || this.activity().id !== activity.id) return false;
    this.activity.set(activity);
    this.loadBoard();
    return true;
  }

  private run<T>(call: Observable<T>, next: (v: T) => void): void {
    const id = this.activity().id;
    this.busy.set(true);
    call.subscribe({
      next: (v) => {
        this.busy.set(false);
        if (!this.destroyRef.destroyed && this.activity().id === id) next(v);
      },
      // The error toast is shown by the HTTP interceptor.
      error: () => this.busy.set(false),
    });
  }
}
