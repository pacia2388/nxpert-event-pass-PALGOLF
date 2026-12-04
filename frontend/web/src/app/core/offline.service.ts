import { FaceDataNotices } from './face-data-notices';
import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom, timeout } from 'rxjs';
import { ApiService } from './api.service';
import { classifySpeed, ConnectionSpeed, SAMPLES } from './connection-speed';
import { OfflineFaceService } from './offline-face.service';
import { CheckInResult, OfflineBundle, QueuedCheckIn, QueuedRegistration } from './models';
import {
  applyPhotos,
  EventDataFile,
  fileStamp,
  mergeBundle,
  missingCheckInImageFiles,
  missingPhotoKeys,
  parseEventDataFile,
} from './offline-bundle';

type BundleRefreshMode = 'background' | 'sync' | 'full';

const PHOTO_BATCH = 50;

const DB_NAME = 'eventpass-offline';
const DB_VERSION = 1;
const STORE_BUNDLES = 'bundles';
const STORE_CHECKINS = 'checkinQueue';
const STORE_REGS = 'regQueue';

function startOfDay(iso: string | Date): number {
  const d = new Date(iso);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Offline support: caches an event's data bundle in IndexedDB, resolves/records check-ins and
 * registrations locally when there's no network, and syncs the queued actions when back online.
 */
@Injectable({ providedIn: 'root' })
export class OfflineService {
  private faceNotices = inject(FaceDataNotices);
  private api = inject(ApiService);
  private offlineFace = inject(OfflineFaceService);
  private dbp?: Promise<IDBDatabase>;

  readonly online = signal(typeof navigator === 'undefined' ? true : navigator.onLine);
  readonly pending = signal(0); // queued items waiting to sync
  readonly syncing = signal(false);
  // How quickly the server answers, from response times the pages report (no extra requests).
  readonly speed = signal<ConnectionSpeed>('fast');
  /**
   * Offline or slow: the check-in pages use the saved bundle (and browser face matching) instead
   * of the server, when one is saved. Without a saved bundle they keep calling the server.
   */
  readonly preferBundle = computed(
    () => !this.online() || !this.serverReachable() || this.speed() === 'slow',
  );
  // One refresh per event at a time; a request meanwhile gets one more pass afterwards.
  private refreshing = new Map<number, Promise<OfflineBundle | null>>();
  private refreshAgain = new Set<number>();
  private speedSamples: number[] = [];

  // False after a server request that got no answer (refused, timed out); true after any answer.
  readonly serverReachable = signal(true);

  /** Report how long a server request took; a failed or timed-out one passes its timeout. */
  recordResponseTime(ms: number, failed = false): void {
    this.serverReachable.set(!failed);
    this.speedSamples = [...this.speedSamples, ms].slice(-SAMPLES);
    this.speed.set(classifySpeed(this.speedSamples, this.speed()));
    // A recovered connection can answer again without a browser "online" event.
    if (!this.preferBundle() && this.pending() > 0) void this.syncAll();
  }

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        this.online.set(true);
        void this.syncAll();
      });
      window.addEventListener('offline', () => this.online.set(false));
    }
    void this.refreshPending();
  }

  // ---- IndexedDB plumbing ----
  private db(): Promise<IDBDatabase> {
    if (!this.dbp) {
      this.dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_BUNDLES))
            db.createObjectStore(STORE_BUNDLES, { keyPath: 'eventId' });
          if (!db.objectStoreNames.contains(STORE_CHECKINS))
            db.createObjectStore(STORE_CHECKINS, { keyPath: 'id', autoIncrement: true });
          if (!db.objectStoreNames.contains(STORE_REGS))
            db.createObjectStore(STORE_REGS, { keyPath: 'id', autoIncrement: true });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return this.dbp;
  }

  private async tx<T>(
    store: string,
    mode: IDBTransactionMode,
    fn: (s: IDBObjectStore) => IDBRequest,
  ): Promise<T> {
    const db = await this.db();
    return new Promise<T>((resolve, reject) => {
      const t = db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => resolve(req.result as T);
      t.onabort = () => reject(t.error ?? new Error('Offline storage transaction was aborted.'));
      req.onerror = () => reject(req.error);
    });
  }

  private async getAll<T>(store: string): Promise<T[]> {
    return this.tx<T[]>(store, 'readonly', (s) => s.getAll());
  }

  // ---- Bundle ----
  /** Save a whole bundle (and its face data, when it has some) as this browser's copy. */
  async saveBundle(bundle: OfflineBundle): Promise<void> {
    // The ArcFace face data is kept with the face recognition files, not in the bundle store.
    const { faceData, ...rest } = bundle;
    const change =
      faceData &&
      (await this.offlineFace.mergeTemplates(bundle.event.id, faceData, bundle.generatedAt, true));
    await this.putBundle(rest);
    if (change) this.faceNotices.committed(bundle.event.id, change);
  }

  private async putBundle(bundle: OfflineBundle): Promise<void> {
    await this.tx(STORE_BUNDLES, 'readwrite', (s) => s.put({ eventId: bundle.event.id, bundle }));
  }

  async getBundle(eventId: number): Promise<OfflineBundle | null> {
    const row = await this.tx<{ eventId: number; bundle: OfflineBundle } | undefined>(
      STORE_BUNDLES,
      'readonly',
      (s) => s.get(eventId),
    );
    return row?.bundle ?? null;
  }

  /**
   * Bring this browser's copy up to date (when online) and return it. Fetches only what changed:
   * unchanged → one 304; else rows changed since the saved copy, and only new or changed photos.
   * A failed background refresh keeps the saved copy. Explicit sync and full requests throw for the
   * event page's download button.
   */
  async refreshBundle(
    eventId: number,
    mode: BundleRefreshMode = 'background',
  ): Promise<OfflineBundle | null> {
    const running = this.refreshing.get(eventId);
    if (running) {
      if (mode !== 'background') {
        await running.catch(() => null);
        return this.refreshBundle(eventId, mode);
      }
      this.refreshAgain.add(eventId);
      return running;
    }
    const run = (async () => {
      let result: OfflineBundle | null;
      do {
        this.refreshAgain.delete(eventId);
        result = await this.refreshOnce(eventId, mode);
      } while (this.refreshAgain.has(eventId));
      return result;
    })();
    this.refreshing.set(eventId, run);
    try {
      return await run;
    } finally {
      this.refreshing.delete(eventId);
    }
  }

  private async refreshOnce(
    eventId: number,
    mode: BundleRefreshMode,
  ): Promise<OfflineBundle | null> {
    const saved = await this.getBundle(eventId).catch(() => null);
    if (!this.online()) {
      if (mode !== 'background') throw new Error('Connect to the server to download.');
      return saved;
    }
    try {
      const canUseDelta =
        saved &&
        mode !== 'full' &&
        (await this.offlineFace.hasTemplatesFor(eventId, saved.generatedAt));
      const current = canUseDelta ? saved : null;
      let res;
      try {
        res = await firstValueFrom(
          this.api.getOfflineBundle(eventId, {
            since: current?.generatedAt,
            etag: current && !missingCheckInImageFiles(current).length ? current.etag : undefined,
            photos: mode === 'full',
          }),
        );
      } catch (err) {
        if (err instanceof HttpErrorResponse && err.status === 304 && saved) return saved;
        throw err;
      }
      const answer = res.body!;
      const merged = mergeBundle(saved, answer);
      merged.etag = res.headers.get('ETag');
      const keys = missingPhotoKeys(merged);
      for (let i = 0; i < keys.length; i += PHOTO_BATCH)
        applyPhotos(
          merged,
          await firstValueFrom(this.api.getOfflinePhotos(eventId, keys.slice(i, i + PHOTO_BATCH))),
        );
      const presentation = merged.event.presentationImages ?? [];
      const cachedSlides = new Map<string, string>();
      for (const [i, file] of (merged.presentationFiles ?? []).entries()) {
        const image =
          presentation[i] ?? cachedSlides.get(file) ?? (await this.presentationImage(file));
        presentation[i] = image;
        cachedSlides.set(file, image);
      }
      merged.event.presentationImages = presentation;
      const checkInImageFile = merged.event.defaultCheckInImageFile;
      if (checkInImageFile && !merged.event.defaultCheckInImage) {
        merged.event.defaultCheckInImage =
          cachedSlides.get(checkInImageFile) ??
          (await this.presentationImage(checkInImageFile).catch(() => null));
        // The rest of the bundle remains usable, and a later refresh can retry the image.
        if (!merged.event.defaultCheckInImage) merged.etag = null;
      }
      const checkInImages = (merged.checkInImages ??= {});
      for (const file of missingCheckInImageFiles(merged)) {
        try {
          checkInImages[file] =
            cachedSlides.get(file) ??
            (file === checkInImageFile ? merged.event.defaultCheckInImage : null) ??
            (await this.presentationImage(file));
        } catch (error) {
          if (mode === 'full')
            throw new Error('Could not download all attendee check-in images. Please try again.', {
              cause: error,
            });
          merged.etag = null;
        }
      }
      const change =
        answer.faceData &&
        (await this.offlineFace.mergeTemplates(
          eventId,
          answer.faceData,
          answer.generatedAt,
          !answer.since || !saved,
        ));
      await this.putBundle(merged);
      if (change) this.faceNotices.committed(eventId, change);
      return merged;
    } catch (err) {
      if (mode !== 'background') throw err;
      return saved;
    }
  }

  /** Use the original file bytes in the portable offline bundle, including GIF animation. */
  async presentationImage(file: string, timeoutMs?: number): Promise<string> {
    const request = this.api.getPresentationImage(file);
    const blob = await firstValueFrom(timeoutMs ? request.pipe(timeout(timeoutMs)) : request);
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(new Error('Could not read the presentation image.'));
      reader.readAsDataURL(blob);
    });
  }

  // ---- Event data file (.nxdata) ----

  /** Export a downloaded snapshot or this browser's saved copy, including artwork and face data. */
  async exportEventData(
    eventId: number,
    downloaded?: OfflineBundle | null,
  ): Promise<{ blob: Blob; name: string; bundle: OfflineBundle } | null> {
    const bundle = downloaded ?? (await this.getBundle(eventId));
    if (!bundle) return null;
    if (missingCheckInImageFiles(bundle).length)
      throw new Error('Some attendee check-in images are missing. Download the event data again.');
    const t = await this.offlineFace.savedTemplates(eventId);
    const faceData = t
      ? {
          embeddingModel: t.embeddingModel,
          matchThreshold: t.matchThreshold,
          topK: t.topK,
          people: t.people,
        }
      : null;
    const rest = { ...bundle, etag: null };
    const file: EventDataFile = { format: 'nxdata', version: 1, bundle: { ...rest, faceData } };
    return {
      blob: new Blob([JSON.stringify(file)], { type: 'application/json' }),
      name: `event-${eventId}-data-${fileStamp()}.nxdata`,
      bundle: { ...bundle, faceData },
    };
  }

  /**
   * Import an event data file (.nxdata, or an older local bundle .json) as this browser's copy.
   * Throws an Error with a message to show (wrong event, not a bundle); nothing saved changes then.
   */
  async importEventData(file: File, eventId: number): Promise<OfflineBundle> {
    const bundle = parseEventDataFile(await file.text(), eventId);
    // No etag: the next online refresh fetches the changes since the file was made.
    if (!bundle.faceData) await this.offlineFace.clearTemplates(eventId);
    await this.saveBundle({ ...bundle, etag: null });
    return bundle;
  }

  // ---- Queues ----
  private async refreshPending(): Promise<void> {
    try {
      const [c, r] = await Promise.all([
        this.getAll<QueuedCheckIn>(STORE_CHECKINS),
        this.getAll<QueuedRegistration>(STORE_REGS),
      ]);
      this.pending.set(c.length + r.length);
    } catch {
      this.pending.set(0);
    }
  }

  private async enqueueCheckIn(item: QueuedCheckIn): Promise<void> {
    await this.tx(STORE_CHECKINS, 'readwrite', (s) => s.add(item));
    await this.refreshPending();
    // A slow connection still syncs in the background, without making the scan wait.
    if (this.online()) void this.syncAll();
  }

  /** The copy may predate this person (registered or confirmed later): send them to the desk. */
  private staleHint(bundle: OfflineBundle): string {
    const at = new Date(bundle.generatedAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
    return `Not in this PC's data (downloaded ${at}) — check at the desk.`;
  }

  /** The hint for an unknown face while the page runs on the saved bundle. */
  async staleHintFor(eventId: number): Promise<string | null> {
    const b = await this.getBundle(eventId).catch(() => null);
    return b ? this.staleHint(b) : null;
  }

  async queueRegistration(item: QueuedRegistration): Promise<void> {
    await this.tx(STORE_REGS, 'readwrite', (s) => s.add(item));
    await this.refreshPending();
  }

  // ---- Local (offline) check-in ----
  private windowOf(
    bundle: OfflineBundle,
    sessionId: number | null,
  ): { start: string; end: string; title: string | null } {
    const s = sessionId != null ? bundle.sessions.find((x) => x.id === sessionId) : null;
    return {
      start: s ? s.startsAt : bundle.event.startsAt,
      end: s ? s.endsAt : bundle.event.endsAt,
      title: s ? s.title : null,
    };
  }

  /** Pick the registration token for a recognized member for today's sub-event. */
  resolveFaceToken(
    bundle: OfflineBundle,
    userId: number,
    sessionId: number | null = null,
  ): string | null {
    const regs = bundle.registrations.filter(
      (r) => r.userId === userId && (sessionId == null || r.sessionId === sessionId),
    );
    if (regs.length === 0) return null;
    const today = startOfDay(new Date());
    const inWindow = (r: (typeof regs)[number]) => {
      const w = this.windowOf(bundle, r.sessionId);
      return today >= startOfDay(w.start) && today <= startOfDay(w.end);
    };
    const pick =
      regs.find((r) => !r.checkedInAt && r.confirmed && inWindow(r)) ??
      regs.find(inWindow) ??
      [...regs].sort(
        (a, b) =>
          startOfDay(this.windowOf(bundle, a.sessionId).start) -
          startOfDay(this.windowOf(bundle, b.sessionId).start),
      )[0];
    return pick?.token ?? null;
  }

  /**
   * Validate and record a check-in against the cached bundle (no network). Mutates + persists
   * the bundle, queues the check-in for sync, and returns the same shape as the online API.
   */
  async localCheckIn(
    eventId: number,
    rawToken: string,
    opts: { sessionId?: number | null; verify?: boolean } = {},
  ): Promise<CheckInResult> {
    const bundle = await this.getBundle(eventId);
    const none = (
      status: CheckInResult['status'],
      message: string | null = null,
      fullName: string | null = null,
    ): CheckInResult => ({
      status,
      fullName,
      eventTitle: bundle?.event.title ?? null,
      checkedInAt: null,
      message,
      level: null,
      senateNo: null,
      organization: null,
      welcomeMessage: bundle?.event.welcomeMessage ?? null,
      photoUrl: null,
      sessionTitle: null,
    });

    if (!bundle)
      return none('error', 'No offline data for this event. Connect once to download it.');

    let token = rawToken.trim();
    if (token.toUpperCase().startsWith('REG:')) token = token.slice(4);
    const reg = bundle.registrations.find((r) => r.token.toLowerCase() === token.toLowerCase());
    if (!reg) return none('invalid', this.staleHint(bundle));

    const member = reg.userId != null ? bundle.members.find((m) => m.userId === reg.userId) : null;
    const name = member?.fullName ?? reg.guestName ?? 'Guest';
    const w = this.windowOf(bundle, reg.sessionId);

    const base = (
      status: CheckInResult['status'],
      checkedInAt: string | null,
      message: string | null = null,
    ): CheckInResult => ({
      status,
      fullName: name,
      eventTitle: bundle.event.title,
      checkedInAt,
      message,
      level: member?.level ?? null,
      senateNo: member?.senateNo ?? null,
      organization: member?.organization ?? null,
      welcomeMessage: bundle.event.welcomeMessage,
      // The display photo only: a guest's upload, otherwise the account photo.
      photoUrl: reg.displayPicture ?? member?.photoUrl ?? null,
      sessionTitle: w.title,
      ...(status === 'valid' || status === 'already' || status === 'verified'
        ? { checkInImageFile: reg.checkInImageFile ?? null, showOverlay: reg.showOverlay ?? true }
        : {}),
    });

    if (opts.sessionId != null && reg.sessionId !== opts.sessionId)
      return base(
        'invalid',
        null,
        `This pass is for ${w.title ?? 'the main event'}, not the selected sub-event.`,
      );
    if (reg.checkedInAt) return base('already', reg.checkedInAt);
    // Possibly confirmed after this copy was made; nothing is queued.
    if (!reg.confirmed) return base('unconfirmed', null, this.staleHint(bundle));
    // Verify only: report the confirmed pass without recording or queuing a check-in.
    if (opts.verify || bundle.event.verifyOnly) return base('verified', null);

    const today = startOfDay(new Date());
    if (today < startOfDay(w.start))
      return base(
        'notstarted',
        null,
        `This ${w.title ? 'sub-event' : 'event'} hasn't started yet.`,
      );
    if (today > startOfDay(w.end))
      return base('ended', null, `This ${w.title ? 'sub-event' : 'event'} has ended.`);

    // Record it: mutate the cached bundle + queue for sync.
    const now = new Date().toISOString();
    reg.checkedInAt = now;
    await this.putBundle(bundle);
    await this.enqueueCheckIn({ eventId, token: reg.token, checkedInAt: now });
    return base('valid', now);
  }

  // ---- Sync ----
  async syncAll(): Promise<{ checkins: number; regs: number; refused: number } | null> {
    if (!this.online() || this.syncing()) return null;
    this.syncing.set(true);
    let checkins = 0;
    let regs = 0;
    let refused = 0;
    try {
      const queuedC = await this.getAll<QueuedCheckIn & { id: number }>(STORE_CHECKINS);
      if (queuedC.length > 0) {
        const res = await firstValueFrom(
          this.api.syncCheckIns(
            queuedC.map((c) => ({ token: c.token, checkedInAt: c.checkedInAt })),
          ),
        );
        checkins = res.applied;
        // The server has the final say: e.g. already checked in at another door.
        refused = res.alreadyChecked + res.notFound;
        // Applied or already-recorded are done; drop them all (notFound also dropped to avoid loops).
        for (const c of queuedC) await this.tx(STORE_CHECKINS, 'readwrite', (s) => s.delete(c.id));
      }

      const queuedR = await this.getAll<QueuedRegistration & { id: number }>(STORE_REGS);
      if (queuedR.length > 0) {
        // Group by event slug.
        const bySlug = new Map<string, (QueuedRegistration & { id: number })[]>();
        for (const r of queuedR)
          (bySlug.get(r.slug) ?? bySlug.set(r.slug, []).get(r.slug)!).push(r);
        for (const [slug, items] of bySlug) {
          const res = await firstValueFrom(
            this.api.syncOfflineRegistrations(
              slug,
              items.map((i) => ({
                fullName: i.fullName,
                senateNo: i.senateNo ?? null,
                email: i.email,
                phone: i.phone,
                notificationChannel: i.notificationChannel ?? 'Email',
                sessionIds: i.sessionIds,
                responses: i.responses,
                registeredAt: i.registeredAt,
                facePhoto: i.facePhoto ?? null,
                displayPicture: i.displayPicture ?? null,
              })),
            ),
          );
          regs += res.created;
          for (const i of items) await this.tx(STORE_REGS, 'readwrite', (s) => s.delete(i.id));
        }
      }
      await this.refreshPending();
      return { checkins, regs, refused };
    } catch {
      return null; // stay queued; try again later
    } finally {
      this.syncing.set(false);
    }
  }
}
