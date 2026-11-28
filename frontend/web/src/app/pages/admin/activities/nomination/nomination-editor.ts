import {
  Component,
  computed,
  effect,
  inject,
  model,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Observable, filter } from 'rxjs';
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

  readonly activity = model.required<Activity>();
  /** Asks the page to open the full-screen live board for this nomination. */
  readonly playActivity = output<number>();
  readonly participants = signal<ActivityParticipant[]>([]);
  readonly live = signal<NominationLive | null>(null);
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
      untracked(() => this.loadBoard());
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
    this.results.set(null);
    if (a.status === 'Draft') {
      this.live.set(null);
      return;
    }
    this.api.nominationLive(a.id).subscribe((l) => this.live.set(l));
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
          this.activity.set(saved);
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
      this.activity.set(saved);
      if (this.notSent()) this.toast.info('Voting is open. Send the links so people can vote.');
    });
  }

  async close(): Promise<void> {
    const ok = await this.confirm.confirm({
      title: 'Close voting?',
      message: 'Links stop working and the winners can be shown. You can open it again later.',
      confirmText: 'Close voting',
      tone: 'error',
    });
    if (!ok) return;
    this.run(this.api.closeNomination(this.activity().id), (saved) => this.activity.set(saved));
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
    this.api.activity(this.activity().id).subscribe((a) => this.activity.set(a));
  }

  showWinners(): void {
    this.api.nominationResults(this.activity().id).subscribe((r) => this.results.set(r));
  }

  private run<T>(call: Observable<T>, next: (v: T) => void): void {
    this.busy.set(true);
    call.subscribe({
      next: (v) => {
        this.busy.set(false);
        next(v);
      },
      // The error toast is shown by the HTTP interceptor.
      error: () => this.busy.set(false),
    });
  }
}
