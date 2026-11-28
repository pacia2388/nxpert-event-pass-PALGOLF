import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { ExternalParticipantRequest, Gender } from '../../core/models';
import { UserFieldsService } from '../../core/user-fields.service';
import { AvatarComponent } from '../avatar/avatar';

/** Adds a person who has no account: name and email, optional gender and photo. */
@Component({
  selector: 'app-external-participant-dialog',
  imports: [
    FormsModule,
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    AvatarComponent,
  ],
  templateUrl: './external-participant-dialog.html',
  styleUrl: './external-participant-dialog.scss',
})
export class ExternalParticipantDialogComponent {
  private ref = inject(
    MatDialogRef<ExternalParticipantDialogComponent, ExternalParticipantRequest>,
  );
  protected userFields = inject(UserFieldsService);

  name = '';
  email = '';
  gender: Gender | '' = '';
  readonly photo = signal<string | null>(null);
  readonly photoError = signal<string | null>(null);

  // Same limits as the account photo: images only, up to 8 MB, scaled to 512 px JPEG.
  onPhotoSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.photoError.set(null);
    if (!file.type.startsWith('image/')) {
      this.photoError.set('Please choose an image file.');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      this.photoError.set('Image is too large (max 8 MB).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 512 / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
        this.photo.set(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => this.photoError.set('Could not read that image.');
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  }

  save(): void {
    this.ref.close({
      name: this.name.trim(),
      email: this.email.trim(),
      gender: this.userFields.genderEnabled() && this.gender ? this.gender : null,
      photo: this.photo(),
    });
  }
}
