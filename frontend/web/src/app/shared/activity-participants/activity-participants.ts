import { Component, computed, effect, inject, input, model, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';
import { firstValueFrom } from 'rxjs';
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

  readonly activityId = input.required<number>();
  readonly kind = input.required<ActivityKind>();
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
    effect(() => this.load(this.activityId()));
    this.api.listContacts().subscribe((c) => this.contacts.set(c));
    this.api.listEvents().subscribe((e) => this.events.set(e));
  }

  load(id: number): void {
    this.api.activityParticipants(id).subscribe((list) => {
      this.participants.set(list);
      // Photos are large: one request after the list, only when someone has one.
      if (list.some((p) => p.hasPhoto))
        this.api.activityPhotos(id).subscribe((photos) => this.photos.set(photos));
    });
  }

  loadOtherActivities(): void {
    const id = this.activityId();
    Promise.all([
      firstValueFrom(this.api.activities('Raffle')),
      firstValueFrom(this.api.activities('Nomination')),
    ]).then(([r, n]) =>
      this.otherActivities.set([...r, ...n].filter((a) => a.id !== id && a.participantCount > 0)),
    );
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
    this.dialog
      .open<ExternalParticipantDialogComponent, unknown, ExternalParticipantRequest>(
        ExternalParticipantDialogComponent,
        { width: '460px', maxWidth: '94vw' },
      )
      .afterClosed()
      .subscribe((body) => {
        if (!body) return;
        this.api.addExternalParticipant(this.activityId(), body).subscribe(() => {
          this.toast.success(`${body.name} added.`);
          this.load(this.activityId());
        });
      });
  }

  setEntries(p: ActivityParticipant, entries: number): void {
    // A winner stays on the list; 0 only takes them off the wheel.
    if (entries < 1 && !p.hasWon) {
      void this.remove(p);
      return;
    }
    if (entries < 0) return;
    this.api
      .setParticipantEntries(this.activityId(), p.id, entries)
      .subscribe(() =>
        this.participants.update((list) =>
          list.map((x) => (x.id === p.id ? { ...x, entries } : x)),
        ),
      );
  }

  async remove(p: ActivityParticipant): Promise<void> {
    const ok = await this.confirm.confirm({
      title: 'Remove from the list?',
      message:
        this.kind() === 'Nomination'
          ? `${p.name} will be removed, with their votes and the votes for them.`
          : `${p.name} will be removed from this raffle. Past winners stay on record.`,
      confirmText: 'Remove',
      tone: 'error',
    });
    if (!ok) return;
    this.api
      .removeActivityParticipant(this.activityId(), p.id)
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
    this.busy.set(true);
    call.subscribe({
      next: (r) => {
        this.busy.set(false);
        const skipped = r.skipped ? ` (${r.skipped} skipped: already listed or no email)` : '';
        this.toast.success(`${r.added} added${skipped}.`);
        after?.(r);
        this.load(this.activityId());
      },
      error: () => this.busy.set(false),
    });
  }
}
