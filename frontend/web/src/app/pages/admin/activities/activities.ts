import { Component, inject, signal, viewChild } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { Activity, ActivityKind } from '../../../core/models';
import { ActivityBrowserComponent } from './activity-browser';
import { NominationEditorComponent } from './nomination/nomination-editor';
import { NominationPlayComponent, NominationPlayData } from './nomination/nomination-play';
import { RaffleEditorComponent } from './raffle/raffle-editor';
import { RafflePlayComponent, RafflePlayData } from './raffle/raffle-play';

/** Activities (admin): Raffle and Nomination tabs; more activities can be added as tabs. */
@Component({
  selector: 'app-activities',
  imports: [
    MatIconModule,
    ActivityBrowserComponent,
    NominationEditorComponent,
    RaffleEditorComponent,
  ],
  templateUrl: './activities.html',
  styleUrl: './activities.scss',
})
export class ActivitiesComponent {
  private dialog = inject(MatDialog);

  readonly tab = signal<ActivityKind>('Raffle');
  // Kept here so switching tabs comes back to the same entry.
  readonly raffle = signal<Activity | null>(null);
  readonly nomination = signal<Activity | null>(null);

  private raffleEditor = viewChild(RaffleEditorComponent);
  private nominationEditor = viewChild(NominationEditorComponent);
  private browser = viewChild(ActivityBrowserComponent);

  private readonly fullScreen = {
    width: '100vw',
    height: '100dvh',
    maxWidth: '100vw',
    maxHeight: '100dvh',
    panelClass: 'raffle-play-panel',
    autoFocus: false,
  };

  /** Full-screen wheel(s) and prizes; the editor and list catch up afterwards. */
  play(activityId: number): void {
    this.dialog
      .open<RafflePlayComponent, RafflePlayData>(RafflePlayComponent, {
        ...this.fullScreen,
        data: { activityId },
      })
      .afterClosed()
      .subscribe(() => {
        if (this.raffle()?.id === activityId) this.raffleEditor()?.reload();
        this.browser()?.reload();
      });
  }

  /** Opens voting and shows the live board full screen; closing only hides the board. */
  playNomination(activityId: number): void {
    this.dialog
      .open<NominationPlayComponent, NominationPlayData>(NominationPlayComponent, {
        ...this.fullScreen,
        data: { activityId },
      })
      .afterClosed()
      .subscribe(() => {
        if (this.nomination()?.id === activityId) this.nominationEditor()?.reload();
        this.browser()?.reload();
      });
  }
}
