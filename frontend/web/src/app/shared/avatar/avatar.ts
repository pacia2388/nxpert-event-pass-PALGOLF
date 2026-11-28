import { Component, computed, input } from '@angular/core';
import { Gender } from '../../core/models';

/**
 * A round person picture: the photo, else initials. `anonymous` shows a male / female / neutral
 * silhouette with a "?" instead (hidden nominees on the live board).
 */
@Component({
  selector: 'app-avatar',
  templateUrl: './avatar.html',
  styleUrl: './avatar.scss',
  host: { '[style.--av-size.px]': 'size()' },
})
export class AvatarComponent {
  readonly name = input('');
  readonly photo = input<string | null | undefined>(null);
  readonly gender = input<Gender | null | undefined>(null);
  readonly anonymous = input(false);
  readonly size = input(40);

  protected readonly silhouette = computed(() => {
    const g = this.gender();
    return g === 'Male'
      ? 'avatars/anon-male.svg'
      : g === 'Female'
        ? 'avatars/anon-female.svg'
        : 'avatars/anon.svg';
  });

  protected readonly initials = computed(() => {
    const words = this.name().trim().split(/\s+/).filter(Boolean);
    if (!words.length) return '?';
    const first = words[0][0];
    const last = words.length > 1 ? words[words.length - 1][0] : '';
    return (first + last).toUpperCase();
  });
}
