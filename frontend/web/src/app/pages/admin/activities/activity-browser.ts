import { DatePipe } from '@angular/common';
import {
  Component,
  DestroyRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Observable, Subscription, forkJoin, map, of, switchMap } from 'rxjs';
import { ApiService } from '../../../core/api.service';
import { ConfirmService } from '../../../core/confirm.service';
import {
  Activity,
  ActivityKind,
  ActivityListItem,
  ActivityParticipant,
  ActivityStatus,
  NominationLive,
  RaffleDraw,
} from '../../../core/models';
import { ToastService } from '../../../core/toast.service';

type ActivityEditorData = { participants: ActivityParticipant[] } & (
  { kind: 'Raffle'; draws: RaffleDraw[] } | { kind: 'Nomination'; live: NominationLive | null }
);

type ActivitySelection =
  | { id: number; status: 'loading' | 'error' }
  | { id: number; status: 'preparing' | 'ready'; data: ActivityEditorData };

/**
 * Mail-Planner-style layout for one activity kind: the wide panel shows the picked raffle (or
 * nomination) with its editor projected in, or a blank "new" entry when none is picked; the side
 * card lists the saved ones. A new one is saved straight away (blank title = dated title).
 */
@Component({
  selector: 'app-activity-browser',
  imports: [
    DatePipe,
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressSpinnerModule,
    MatTooltipModule,
  ],
  templateUrl: './activity-browser.html',
  styleUrl: './activity-browser.scss',
})
export class ActivityBrowserComponent implements OnInit {
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private selectionWork = new Subscription();
  private selectionVersion = 0;

  private api = inject(ApiService);
  private toast = inject(ToastService);
  private confirm = inject(ConfirmService);

  readonly kind = input.required<ActivityKind>();
  /** The activity being edited (null = blank entry). */
  readonly selected = model<Activity | null>(null);
  /** Play: open this one full screen (raffle wheel, or the nomination's live board). */
  readonly playActivity = output<number>();

  readonly items = signal<ActivityListItem[]>([]);
  readonly loading = signal(true);
  readonly busy = signal(false);
  protected readonly selection = signal<ActivitySelection | null>(null);
  readonly editorData = computed(() => {
    const selection = this.selection();
    return selection && 'data' in selection ? selection.data : null;
  });
  // Each loaded selection owns its editor, even if a response arrives before the loading state renders.
  readonly raffleEditors = computed(() => {
    const data = this.editorData();
    return data?.kind === 'Raffle' ? [data] : [];
  });
  readonly nominationEditors = computed(() => {
    const data = this.editorData();
    return data?.kind === 'Nomination' ? [data] : [];
  });
  readonly editorLoading = computed(() => {
    const status = this.selection()?.status;
    return status === 'loading' || status === 'preparing';
  });
  protected readonly activeId = computed(() => this.selection()?.id ?? this.selected()?.id);
  readonly noun = computed(() => (this.kind() === 'Raffle' ? 'raffle' : 'nomination'));
  readonly icon = computed(() => (this.kind() === 'Raffle' ? 'casino' : 'how_to_vote'));
  readonly today = new Date();
  title = '';
  newTitle = '';

  constructor() {
    this.destroyRef.onDestroy(() => this.selectionWork.unsubscribe());
    effect(() => this.reload(this.kind()));
    effect(() => {
      // Keep the title box and the list (status, counts) in step with the picked activity.
      this.title = this.selected()?.title ?? '';
      if (this.selected()) untracked(() => this.reload());
    });
  }

  ngOnInit(): void {
    const selected = this.selected();
    if (selected) this.loadActivity(selected.id);
  }

  reload(kind: ActivityKind = this.kind()): void {
    this.api
      .activities(kind)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (list) => {
          this.items.set(list);
          this.loading.set(false);
        },
        error: () => this.loading.set(false),
      });
  }

  statusClass(s: ActivityStatus): string {
    return s === 'Open' ? 'ok' : s === 'Closed' ? 'closed' : 'pending';
  }

  pick(id: number): void {
    if (this.activeId() !== id || !this.editorLoading()) this.loadActivity(id);
  }

  protected clearSelection(): void {
    this.selectionVersion++;
    this.selectionWork.unsubscribe();
    this.selection.set(null);
    this.selected.set(null);
  }

  private loadActivity(id: number, created?: Activity): void {
    this.selectionWork.unsubscribe();
    const work = new Subscription();
    this.selectionWork = work;
    const version = ++this.selectionVersion;
    this.selection.set({ id, status: 'loading' });

    let prepared: ActivityEditorData | null = null;
    let loaderPainted = false;
    const finish = () => {
      if (prepared && loaderPainted && this.selectionVersion === version) {
        this.selection.set({ id, status: 'ready', data: prepared });
      }
    };

    // Give the loader a paint opportunity during the requests, including on fast switches.
    let frame = 0;
    const loaderRender = afterNextRender(
      () => {
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => {
            loaderPainted = true;
            finish();
          });
        });
      },
      { injector: this.injector },
    );
    work.add(() => {
      loaderRender.destroy();
      cancelAnimationFrame(frame);
    });

    work.add(
      this.getEditorData(id, created).subscribe({
        next: ({ activity, data }) => {
          this.selected.set(activity);
          this.selection.set({ id, status: 'preparing', data });
          const editorRender = afterNextRender(
            () => {
              prepared = data;
              finish();
            },
            { injector: this.injector },
          );
          work.add(() => editorRender.destroy());
        },
        error: () => this.selection.set({ id, status: 'error' }),
      }),
    );
  }

  private getEditorData(
    id: number,
    created?: Activity,
  ): Observable<{ activity: Activity; data: ActivityEditorData }> {
    const activity = created ? of(created) : this.api.activity(id);
    const participants = this.api.activityParticipants(id);
    if (this.kind() === 'Raffle') {
      return forkJoin({ activity, participants, draws: this.api.raffleDraws(id) }).pipe(
        map(({ activity, participants, draws }) => ({
          activity,
          data: { kind: 'Raffle', participants, draws },
        })),
      );
    }

    const nomination = activity.pipe(
      switchMap((activity) => {
        const board: Observable<NominationLive | null> =
          activity.status === 'Draft' ? of(null) : this.api.nominationLive(id);
        return board.pipe(map((live) => ({ activity, live })));
      }),
    );
    return forkJoin({ nomination, participants }).pipe(
      map(({ nomination: { activity, live }, participants }) => ({
        activity,
        data: { kind: 'Nomination', participants, live },
      })),
    );
  }

  create(): void {
    const title = this.newTitle.trim();
    if (title && title.length < 3) {
      this.toast.warning('The title needs at least 3 characters.');
      return;
    }
    const version = this.selectionVersion;
    this.busy.set(true);
    this.api.createActivity(this.kind(), title || undefined).subscribe({
      next: (a) => {
        this.busy.set(false);
        this.newTitle = '';
        if (this.destroyRef.destroyed) return;
        if (this.selectionVersion === version) this.loadActivity(a.id, a);
        else this.reload();
      },
      error: () => this.busy.set(false),
    });
  }

  saveTitle(): void {
    const a = this.selected();
    const title = this.title.trim();
    if (!a || title === a.title) return;
    if (title.length < 3) {
      this.toast.warning('The title needs at least 3 characters.');
      return;
    }
    const version = this.selectionVersion;
    this.api.updateActivity(a.id, { title }).subscribe((saved) => {
      if (!this.destroyRef.destroyed && this.selectionVersion === version) {
        this.selected.set(saved);
      }
      this.toast.success('Saved.');
    });
  }

  async remove(a: { id: number; title: string; kind: ActivityKind }): Promise<void> {
    const what =
      a.kind === 'Raffle' ? 'its people, prizes and winner records' : 'its people and votes';
    const ok = await this.confirm.confirm({
      title: `Delete "${a.title}"?`,
      message: `This deletes ${what}. It can't be undone.`,
      confirmText: 'Delete',
      tone: 'error',
    });
    if (!ok) return;
    this.api.deleteActivity(a.id).subscribe(() => {
      if (this.destroyRef.destroyed) return;
      if (this.activeId() === a.id) this.clearSelection();
      else if (this.selected()?.id === a.id) this.selected.set(null);
      this.reload();
    });
  }
}
