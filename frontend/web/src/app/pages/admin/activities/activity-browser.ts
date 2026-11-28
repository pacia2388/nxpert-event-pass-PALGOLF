import { DatePipe } from '@angular/common';
import {
  Component,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ApiService } from '../../../core/api.service';
import { ConfirmService } from '../../../core/confirm.service';
import { Activity, ActivityKind, ActivityListItem, ActivityStatus } from '../../../core/models';
import { ToastService } from '../../../core/toast.service';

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
    MatTooltipModule,
  ],
  templateUrl: './activity-browser.html',
  styleUrl: './activity-browser.scss',
})
export class ActivityBrowserComponent {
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
  readonly noun = computed(() => (this.kind() === 'Raffle' ? 'raffle' : 'nomination'));
  readonly icon = computed(() => (this.kind() === 'Raffle' ? 'casino' : 'how_to_vote'));
  readonly today = new Date();
  title = '';
  newTitle = '';

  constructor() {
    effect(() => this.reload(this.kind()));
    effect(() => {
      // Keep the title box and the list (status, counts) in step with the picked activity.
      this.title = this.selected()?.title ?? '';
      if (this.selected()) untracked(() => this.reload());
    });
  }

  reload(kind: ActivityKind = this.kind()): void {
    this.api.activities(kind).subscribe({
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
    this.api.activity(id).subscribe((a) => this.selected.set(a));
  }

  create(): void {
    const title = this.newTitle.trim();
    if (title && title.length < 3) {
      this.toast.warning('The title needs at least 3 characters.');
      return;
    }
    this.busy.set(true);
    this.api.createActivity(this.kind(), title || undefined).subscribe({
      next: (a) => {
        this.busy.set(false);
        this.newTitle = '';
        this.selected.set(a);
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
    this.api.updateActivity(a.id, { title }).subscribe((saved) => {
      this.selected.set(saved);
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
      if (this.selected()?.id === a.id) this.selected.set(null);
      this.reload();
    });
  }
}
