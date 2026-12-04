import { AsyncPipe } from '@angular/common';
import { Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { catchError, of } from 'rxjs';
import { ApiService } from '../../core/api.service';

export interface MailRecipientsDialogData {
  sendId: number;
  subject: string;
  channel: 'email' | 'viber';
}

@Component({
  selector: 'app-mail-recipients-dialog',
  imports: [AsyncPipe, MatButtonModule, MatDialogModule],
  template: `
    <h2 mat-dialog-title>
      {{ data.channel === 'email' ? 'Email recipients' : 'Viber / SMS recipients' }}
    </h2>
    <mat-dialog-content>
      <p class="recipient-subject">{{ data.subject }}</p>
      @let recipients = recipients$ | async;
      @if (recipients === null) {
        <p role="status">Loading recipients…</p>
      } @else if (recipients === false) {
        <p role="alert">Could not load recipients. Close this window and try again.</p>
      } @else if (recipients.length) {
        <ul class="recipient-list">
          @for (recipient of recipients; track $index) {
            <li>
              {{ recipient.address }}
              @if (recipient.fullName) {
                <span> — {{ recipient.fullName }}</span>
              }
            </li>
          }
        </ul>
      } @else {
        <p>No recipients recorded for this channel.</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button type="button" mat-button mat-dialog-close>Close</button>
    </mat-dialog-actions>
  `,
  styles: `
    .recipient-subject,
    .recipient-list {
      overflow-wrap: anywhere;
    }
  `,
})
export class MailRecipientsDialogComponent {
  readonly data: MailRecipientsDialogData = inject(MAT_DIALOG_DATA);
  readonly recipients$ = inject(ApiService)
    .mailPlanSendRecipients(this.data.sendId, this.data.channel)
    .pipe(catchError(() => of(false as const)));
}
