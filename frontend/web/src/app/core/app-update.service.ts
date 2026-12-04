import { DOCUMENT, DestroyRef, Injectable, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { SwUpdate } from '@angular/service-worker';
import { fromEvent, interval, merge } from 'rxjs';

const CHECK_EVERY_MS = 30 * 60 * 1000;
const LAST_BUILD_KEY = 'evt_last_frontend_build';
const RELOAD_BUILD_KEY = 'evt_update_reload_from_build';

// Tells the shell when a new version has been downloaded and is ready to use.
@Injectable({ providedIn: 'root' })
export class AppUpdateService {
  // Optional: an environment without service workers has no SwUpdate at all.
  private readonly updates = inject(SwUpdate, { optional: true });
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);

  readonly ready = signal(false);
  readonly installed = signal(false);
  private build = '';

  constructor() {
    const updates = this.updates;
    if (!updates?.isEnabled) return;
    this.rememberLoadedBuild();
    updates.versionUpdates.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((event) => {
      if (event.type === 'VERSION_READY') this.ready.set(true);
    });
    const check = () => {
      if (this.ready()) return;
      void updates
        .checkForUpdate()
        .then((downloaded) => {
          if (downloaded) this.ready.set(true);
        })
        .catch(() => {
          // The next check can retry after a transient failure.
        });
    };
    merge(
      interval(CHECK_EVERY_MS),
      fromEvent(this.document, 'visibilitychange'),
      fromEvent(globalThis, 'online'),
    )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        if (this.document.visibilityState === 'visible') check();
      });
    check();
  }

  dismissInstalled(): void {
    this.installed.set(false);
  }

  /** Switches to the downloaded version now and reloads the page. */
  async reload(): Promise<void> {
    const updates = this.updates;
    if (!updates?.isEnabled) return;
    try {
      await updates.activateUpdate();
    } catch {
      /* the reload below still picks the new version up */
    }
    if (this.build) {
      try {
        globalThis.sessionStorage.setItem(RELOAD_BUILD_KEY, this.build);
      } catch {
        // Reload still works when browser storage is unavailable.
      }
    }
    globalThis.location.reload();
  }

  private rememberLoadedBuild(): void {
    // Use the entry assets in the running page. The server can already be on a newer build.
    const main = this.document
      .querySelector<HTMLScriptElement>('script[type="module"][src*="main-"]')
      ?.getAttribute('src');
    if (!main) return;
    const styles = this.document
      .querySelector<HTMLLinkElement>('link[rel="stylesheet"][href*="styles-"]')
      ?.getAttribute('href');
    this.build = styles ? `${main} ${styles}` : main;

    try {
      const previous = globalThis.localStorage.getItem(LAST_BUILD_KEY);
      const requestedReload = globalThis.sessionStorage.getItem(RELOAD_BUILD_KEY);
      globalThis.sessionStorage.removeItem(RELOAD_BUILD_KEY);
      globalThis.localStorage.setItem(LAST_BUILD_KEY, this.build);
      this.installed.set(!!previous && previous !== this.build && requestedReload !== previous);
    } catch {
      // Version checks can still run without access to browser storage.
    }
  }
}
