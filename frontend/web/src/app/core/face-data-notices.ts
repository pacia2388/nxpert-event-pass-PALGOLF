import { DestroyRef, Injectable, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Subject, fromEvent, merge } from 'rxjs';
import type { FaceChanges } from './offline-bundle';
import { ToastService } from './toast.service';

@Injectable({ providedIn: 'root' })
export class FaceDataNotices {
  private toast = inject(ToastService);
  private changes = new Subject<void>();
  private pending = new Map<number, string>();
  private key(id: number): string {
    return 'pending-bundle-face-notice:' + id;
  }

  // Called only after the templates and the corresponding event bundle are both saved.
  committed(eventId: number, change: FaceChanges): void {
    if (!change.added && !change.updated) return;
    const message =
      change.added && change.updated
        ? 'Faces were added and face data was updated in the local bundle for this event.'
        : change.added === 1
          ? 'A new face was added to the local bundle for this event.'
          : change.added
            ? change.added + ' new faces were added to the local bundle for this event.'
            : 'Face data was updated in the local bundle for this event.';
    try {
      localStorage.setItem(this.key(eventId), message);
    } catch {
      this.pending.set(eventId, message);
    }
    this.changes.next();
  }

  watch(route: ActivatedRoute, destroy: DestroyRef): void {
    let close: (() => void) | undefined;
    let displayedEvent = 0;
    const show = () => {
      const params = route.snapshot.paramMap;
      const id = Number(params.get('eventId') ?? params.get('id'));
      if (id !== displayedEvent || document.hidden) close?.();
      displayedEvent = id;
      if (!id || document.hidden) return;
      let message = this.pending.get(id);
      try {
        const stored = localStorage.getItem(this.key(id));
        if (stored) {
          message = stored;
          localStorage.removeItem(this.key(id));
        }
      } catch {
        /* Storage may be unavailable. */
      }
      if (!message) return;
      this.pending.delete(id);
      const ref = this.toast.eventUpdate(message.replace(/\boffline(?= bundle\b)/gi, 'local'));
      close = () => ref?.dismiss();
    };
    const sub = merge(
      this.changes,
      route.paramMap,
      fromEvent(window, 'storage'),
      fromEvent(document, 'visibilitychange'),
    ).subscribe(show);
    destroy.onDestroy(() => {
      sub.unsubscribe();
      close?.();
    });
  }
}
