import { DatePipe } from '@angular/common';
import {
  Component,
  computed,
  effect,
  inject,
  model,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatTooltipModule } from '@angular/material/tooltip';
import { finalize } from 'rxjs';
import { ApiService } from '../../../../core/api.service';
import { ConfirmService } from '../../../../core/confirm.service';
import { Activity, ActivityParticipant, RaffleDraw, RafflePrize } from '../../../../core/models';
import { ActivityParticipantsComponent } from '../../../../shared/activity-participants/activity-participants';
import { RaffleWheelComponent } from './raffle-wheel';
import { buildSlices } from './wheel-math';

/**
 * One raffle: a single preview wheel of its list, prizes, people and past
 * winners. Spinning happens in the full-screen Play view (RafflePlayComponent).
 */
@Component({
  selector: 'app-raffle-editor',
  imports: [
    DatePipe,
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatTooltipModule,
    ActivityParticipantsComponent,
    RaffleWheelComponent,
  ],
  templateUrl: './raffle-editor.html',
  styleUrl: './raffle-editor.scss',
})
export class RaffleEditorComponent {
  private api = inject(ApiService);
  private confirm = inject(ConfirmService);

  readonly activity = model.required<Activity>();
  readonly participants = signal<ActivityParticipant[]>([]);
  readonly draws = signal<RaffleDraw[]>([]);
  readonly savingPrizeId = signal<number | null>(null);
  /** Asks the page to open the full-screen Play view for this raffle. */
  readonly playActivity = output<number>();

  readonly slices = computed(() => buildSlices(this.participants()));
  private list = viewChild(ActivityParticipantsComponent);

  newPrize = '';
  newQuantity = 1;

  constructor() {
    effect(() => this.loadDraws(this.activity().id));
  }

  loadDraws(id: number = this.activity().id): void {
    this.api.raffleDraws(id).subscribe((d) => this.draws.set(d));
  }

  // ---- Prizes ----

  /** True when the typed prize name is already on this raffle (ignoring case and outer spaces). */
  duplicatePrize(): boolean {
    const name = this.newPrize.trim().toLowerCase();
    return !!name && this.activity().prizes.some((p) => p.name.trim().toLowerCase() === name);
  }

  addPrize(): void {
    const name = this.newPrize.trim();
    if (!name || this.duplicatePrize()) return;
    const a = this.activity();
    this.api.addRafflePrize(a.id, name, this.newQuantity || 1).subscribe((p) => {
      this.activity.set({ ...a, prizes: [...a.prizes, p] });
      this.newPrize = '';
      this.newQuantity = 1;
    });
  }

  savePrize(p: RafflePrize, input: HTMLInputElement): void {
    const quantity = input.valueAsNumber;
    input.value = String(p.quantity);
    if (this.savingPrizeId() !== null || Number.isNaN(quantity) || quantity === p.quantity) return;

    const id = this.activity().id;
    this.savingPrizeId.set(p.id);
    this.api
      .updateRafflePrize(id, p.id, p.name, quantity)
      .pipe(finalize(() => this.savingPrizeId.set(null)))
      .subscribe({
        next: (saved) => {
          if (this.activity().id === id) this.replacePrize(saved);
        },
        // The HTTP interceptor shows the error. The field already shows the saved quantity.
        error: () => {},
      });
  }

  async deletePrize(p: RafflePrize): Promise<void> {
    const ok = await this.confirm.confirm({
      title: `Delete "${p.name}"?`,
      message: 'No one has won it yet. It will no longer be offered on the wheel.',
      confirmText: 'Delete',
      tone: 'error',
    });
    if (!ok) return;
    const a = this.activity();
    this.api
      .deleteRafflePrize(a.id, p.id)
      .subscribe(() => this.activity.set({ ...a, prizes: a.prizes.filter((x) => x.id !== p.id) }));
  }

  private replacePrize(p: RafflePrize): void {
    const a = this.activity();
    this.activity.set({ ...a, prizes: a.prizes.map((x) => (x.id === p.id ? p : x)) });
  }

  /** Reloads everything after a Play session changed prizes, entries and winners. */
  reload(): void {
    const id = this.activity().id;
    this.api.activity(id).subscribe((a) => this.activity.set(a));
    this.list()?.load(id);
  }
}
