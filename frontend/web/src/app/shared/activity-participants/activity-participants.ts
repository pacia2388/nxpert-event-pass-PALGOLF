import {
  Component,
  DestroyRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  model,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatTabsModule } from '@angular/material/tabs';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Subscription, finalize, forkJoin, of } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { ConfirmService } from '../../core/confirm.service';
import {
  ActivityKind,
  ActivityListItem,
  ActivityParticipant,
  ContactDto,
  EventDto,
  ExternalParticipantRequest,
  ParticipantAddResult,
} from '../../core/models';
import { ToastService } from '../../core/toast.service';
import { AvatarComponent } from '../avatar/avatar';
import { ExternalParticipantDialogComponent } from './external-participant-dialog';

type AddMethod = 'email' | 'event' | 'activity';

/**
 * The people in one raffle or nomination, and the ways to add them: users by email, an event's
 * confirmed attendees, a person outside the user list, or a copy of another activity's list.
 * Raffles show the +/- entries; nominations show whether each personal link was sent.
 */
@Component({
  selector: 'app-activity-participants',
  imports: [
    FormsModule,
    MatAutocompleteModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    MatTabsModule,
    MatTooltipModule,
    AvatarComponent,
  ],
  templateUrl: './activity-participants.html',
  styleUrl: './activity-participants.scss',
})
export class ActivityParticipantsComponent {
  private api = inject(ApiService);
  private toast = inject(ToastService);
  private confirm = inject(ConfirmService);
  private dialog = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private rosterWork = new Subscription();
  private rosterId: number | null = null;
  private readonly photoRoster = signal<{ id: number; work: Subscription } | null>(null);

  readonly activityId = input.required<number>();
  readonly kind = input.required<ActivityKind>();
  readonly initialParticipants = input<ActivityParticipant[] | null>(null);
  readonly photosEnabled = input(true);
  /** Nomination: links can be (re)sent only while it is open. */
  readonly canSendLinks = input(false);
  /** The loaded list; the raffle wheel draws from it. */
  readonly participants = model<ActivityParticipant[]>([]);

  readonly photos = signal<Record<number, string>>({});
  readonly busy = signal(false);
  readonly emailText = signal('');
  readonly contacts = signal<ContactDto[]>([]);
  readonly events = signal<EventDto[]>([]);
  readonly otherActivities = signal<ActivityListItem[]>([]);
  readonly totalEntries = computed(() => this.participants().reduce((n, p) => n + p.entries, 0));
  protected readonly maxEntries = 1000;
  protected readonly pendingEntries = signal<ReadonlyMap<number, number>>(new Map());
  protected readonly addMethods = computed(() => {
    const raffle = this.kind() === 'Raffle';
    return [
      { id: 'email', label: 'Email', text: 'Email', icon: 'mail_outline' },
      { id: 'event', label: 'Event attendees', text: 'Attendees', icon: 'event' },
      {
        id: 'activity',
        label: raffle ? 'From nomination' : 'From activity',
        text: raffle ? 'Nomination' : 'Activity',
        icon: raffle ? 'how_to_vote' : 'content_copy',
      },
    ] as const;
  });
  protected readonly addMethod = linkedSignal<number, AddMethod>({
    source: this.activityId,
    computation: () => 'email',
  });
  readonly search = linkedSignal({ source: this.activityId, computation: () => '' });
  readonly searchQuery = computed(() => this.search().trim().toLowerCase());
  readonly visibleParticipants = computed(() => {
    const query = this.searchQuery();
    const participants = this.participants();
    return query
      ? participants.filter(
          (p) => p.name.toLowerCase().includes(query) || p.email.toLowerCase().includes(query),
        )
      : participants;
  });

  // Contacts matching the last word typed, not already in the list.
  readonly suggestions = computed(() => {
    const words = this.emailText().split(/[\s,;]+/);
    const q = (words[words.length - 1] ?? '').toLowerCase();
    if (q.length < 2) return [];
    const inList = new Set(this.participants().map((p) => p.email.toLowerCase()));
    return this.contacts()
      .filter((c) => !inList.has(c.email.toLowerCase()))
      .filter((c) => c.email.toLowerCase().includes(q) || c.fullName.toLowerCase().includes(q))
      .slice(0, 8);
  });

  constructor() {
    this.destroyRef.onDestroy(() => this.rosterWork.unsubscribe());
    effect(() => {
      const id = this.activityId();
      const initial = this.initialParticipants();
      untracked(() => this.load(id, initial));
    });

    effect((onCleanup) => {
      const roster = this.photoRoster();
      if (!roster || !this.photosEnabled()) return;

      const work = new Subscription();
      roster.work.add(work);
      onCleanup(() => work.unsubscribe());
      let frame = 0;
      const render = afterNextRender(
        () => {
          // The first frame gives the usable roster a chance to paint before fetching the map.
          frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() => {
              if (this.photoRoster() === roster && this.activityId() === roster.id) {
                this.fetchPhotos(roster.id, work);
              }
            });
          });
        },
        { injector: this.injector },
      );
      work.add(() => {
        render.destroy();
        cancelAnimationFrame(frame);
      });
    });

    this.api
      .listContacts()
      .pipe(takeUntilDestroyed())
      .subscribe((c) => this.contacts.set(c));
    this.api
      .listEvents()
      .pipe(takeUntilDestroyed())
      .subscribe((e) => this.events.set(e));
  }

  load(id: number, initial: ActivityParticipant[] | null = null): void {
    this.rosterWork.unsubscribe();
    const work = new Subscription();
    this.rosterWork = work;
    this.photoRoster.set(null);
    if (this.rosterId !== id) {
      this.rosterId = id;
      this.photos.set({});
    }

    const roster = initial ? of(initial) : this.api.activityParticipants(id);
    work.add(
      roster.subscribe({
        next: (list) => {
          if (this.activityId() !== id) return;
          this.participants.set(list);
          if (!list.some((participant) => participant.hasPhoto)) {
            this.photos.set({});
          } else {
            this.photoRoster.set({ id, work });
          }
        },
        error: () => {},
      }),
    );
  }

  private fetchPhotos(id: number, work: Subscription): void {
    work.add(
      this.api.activityPhotos(id, { quiet: true }).subscribe({
        next: (map) => {
          if (this.activityId() === id) this.photos.set(map);
        },
        error: () => {},
      }),
    );
  }

  loadOtherActivities(): void {
    const id = this.activityId();
    const kinds: ActivityKind[] =
      this.kind() === 'Raffle' ? ['Nomination'] : ['Raffle', 'Nomination'];
    forkJoin(kinds.map((kind) => this.api.activities(kind))).subscribe({
      next: (lists) => {
        if (this.activityId() === id) {
          this.otherActivities.set(
            lists.flat().filter((a) => a.id !== id && a.participantCount > 0),
          );
        }
      },
      error: () => {},
    });
  }

  /** The box text with the word being typed replaced by this contact's email. */
  withSuggestion(c: ContactDto): string {
    const words = this.emailText().split(/[\s,;]+/);
    words[words.length - 1] = c.email;
    return words.filter(Boolean).join(', ') + ', ';
  }

  addEmails(): void {
    const emails = this.emailText()
      .split(/[\s,;]+/)
      .map((e) => e.trim())
      .filter(Boolean);
    if (!emails.length) return;
    this.run(this.api.addActivityParticipants(this.activityId(), emails), (r) => {
      this.emailText.set(r.notFound.join(', '));
      if (r.notFound.length)
        this.toast.warning(
          `No active user with: ${r.notFound.join(', ')}. Add them as an outside person.`,
        );
    });
  }

  addEvent(eventId: number | null): void {
    if (!eventId) return;
    this.run(this.api.addActivityParticipantsFromEvent(this.activityId(), eventId));
  }

  copyFrom(sourceId: number | null): void {
    if (!sourceId) return;
    this.run(this.api.copyActivityParticipants(this.activityId(), sourceId));
  }

  openExternal(): void {
    const id = this.activityId();
    this.dialog
      .open<ExternalParticipantDialogComponent, unknown, ExternalParticipantRequest>(
        ExternalParticipantDialogComponent,
        { width: '460px', maxWidth: '94vw' },
      )
      .afterClosed()
      .subscribe((body) => {
        if (!body || this.destroyRef.destroyed || this.activityId() !== id) return;
        this.api.addExternalParticipant(id, body).subscribe(() => {
          this.toast.success(`${body.name} added.`);
          if (!this.destroyRef.destroyed && this.activityId() === id) this.load(id);
        });
      });
  }

  commitEntries(p: ActivityParticipant, input: HTMLInputElement): void {
    const entries = input.valueAsNumber;
    input.value = String(p.entries);
    this.setEntries(p, entries);
  }

  setEntries(p: ActivityParticipant, entries: number): void {
    if (entries === p.entries || this.pendingEntries().has(p.id)) return;
    if (!Number.isInteger(entries) || entries < 0 || entries > this.maxEntries) {
      this.toast.warning(`Enter a whole number from 0 to ${this.maxEntries.toLocaleString()}.`);
      return;
    }

    // A winner stays on the list; 0 only takes them off the wheel.
    if (entries === 0 && !p.hasWon) {
      void this.remove(p);
      return;
    }

    const id = this.activityId();
    this.pendingEntries.update((pending) => new Map(pending).set(p.id, entries));
    this.api
      .setParticipantEntries(id, p.id, entries)
      .pipe(
        finalize(() => {
          this.pendingEntries.update((pending) => {
            const remaining = new Map(pending);
            remaining.delete(p.id);
            return remaining;
          });
        }),
      )
      .subscribe({
        next: () => {
          if (!this.destroyRef.destroyed && this.activityId() === id) {
            this.participants.update((list) =>
              list.map((x) => (x.id === p.id ? { ...x, entries } : x)),
            );
          }
        },
        error: () => {},
      });
  }

  async remove(p: ActivityParticipant): Promise<void> {
    const id = this.activityId();
    const ok = await this.confirm.confirm({
      title: 'Remove from the list?',
      message:
        this.kind() === 'Nomination'
          ? `${p.name} will be removed, with their votes and the votes for them.`
          : `${p.name} will be removed from this raffle. Past winners stay on record.`,
      confirmText: 'Remove',
      tone: 'error',
    });
    if (!ok || this.destroyRef.destroyed || this.activityId() !== id) return;
    this.api
      .removeActivityParticipant(id, p.id)
      .subscribe(() => this.participants.update((list) => list.filter((x) => x.id !== p.id)));
  }

  resend(p: ActivityParticipant): void {
    this.api.resendNominationLink(this.activityId(), p.id).subscribe((r) => {
      if (r.sent) this.toast.success(`Link sent to ${p.name}.`);
      else this.toast.error(`The link to ${p.name} could not be sent.`);
      this.load(this.activityId());
    });
  }

  private run(
    call: ReturnType<ApiService['addActivityParticipants']>,
    after?: (r: ParticipantAddResult) => void,
  ): void {
    const id = this.activityId();
    this.busy.set(true);
    call.subscribe({
      next: (r) => {
        this.busy.set(false);
        const skipped = r.skipped ? ` (${r.skipped} skipped: already listed or no email)` : '';
        this.toast.success(`${r.added} added${skipped}.`);
        if (!this.destroyRef.destroyed && this.activityId() === id) {
          after?.(r);
          this.load(id);
        }
      },
      error: () => this.busy.set(false),
    });
  }
}
