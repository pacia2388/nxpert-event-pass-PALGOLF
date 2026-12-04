import { FaceDataNotices } from '../../core/face-data-notices';
import {
  Component,
  DestroyRef,
  ElementRef,
  OnDestroy,
  OnInit,
  ViewChild,
  effect,
  inject,
  signal,
} from '@angular/core';
import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { firstValueFrom, timeout } from 'rxjs';
import { Html5Qrcode } from 'html5-qrcode';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatIconModule } from '@angular/material/icon';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatDialog } from '@angular/material/dialog';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RealtimeService } from '../../core/realtime.service';
import { ApiService } from '../../core/api.service';
import { CAMERA_FAILURE_MESSAGES, cameraFailure } from '../../core/camera-failure';
import { OfflineService } from '../../core/offline.service';
import { CheckInFaceMatcher, FaceHit } from '../../core/checkin-face-matcher.service';
import { BeepService } from '../../core/beep.service';
import { BundleButtonsComponent } from '../../shared/bundle-buttons';
import { Mp4ShowButtonComponent } from './mp4-show-button';
import { openScreenDisplay } from './screen-display-dialog';
import {
  CheckInOptions,
  CheckInResult,
  MealStubScanResult,
  OfflineBundle,
  SessionDto,
} from '../../core/models';

type ScanMode = 'camera' | 'barcode' | 'face' | 'auto';
// What a scan does: record attendance (check-in) or redeem the sub-event's meal stubs.
type ScanAction = 'checkin' | 'meal';

// The saved bundle is refreshed (changes only) after a registration / attendance push (debounced,
// so a bulk confirm is one refresh), on page open, after a hub reconnect, and as a safety net.
const BUNDLE_REFRESH_DEBOUNCE_MS = 2000;
const BUNDLE_REFRESH_EVERY_MS = 15 * 60 * 1000;
// The same person must be the confident match on this many consecutive good frames before a
// check-in happens (one noisy frame can't check anyone in). Auto mode watches the QR camera,
// where faces are often small or angled, so it asks for more.
const FACE_CONFIRM_FRAMES = { face: 2, auto: 3 } as const;
// Frames further apart than this don't count as consecutive.
const FACE_CONFIRM_WINDOW_MS = 2500;
const FACE_CHECK_INTERVAL_MS = 600;
// Camera preview frame rate (ideal, not required, so cameras that can't do it still open).
const CAMERA_FPS = 30;
// After a result clears, the same pass/face is ignored for a short, fixed time so it doesn't
// re-fire the instant the banner disappears. Errors come back quickly; successes wait longer.
const ERROR_COOLDOWN_MS = 1000;
// How long a scan result stays up in the pop-up before the scanner is ready again.
const RESULT_POPUP_MS = 3000;
const SUCCESS_COOLDOWN_MS = 4000;
// A camera held by another app is retried this often.
const CAMERA_RETRY_MS = 3000;

// Which physical camera to open: "environment" = back, "user" = front (selfie).
type CameraFacing = 'environment' | 'user';
const QR_FACING_KEY = 'scanner_qr_camera';
const FACE_FACING_KEY = 'scanner_face_camera';

// Camera preview size (Medium = the original size). Remembered per device.
type CamSize = 'sm' | 'md' | 'lg';
const CAM_SIZE_KEY = 'scanner_preview_size';
const CAM_SIZES: CamSize[] = ['sm', 'md', 'lg'];

function loadCamSize(): CamSize {
  try {
    const v = localStorage.getItem(CAM_SIZE_KEY) as CamSize | null;
    return v && CAM_SIZES.includes(v) ? v : 'md';
  } catch {
    return 'md';
  }
}

// The chosen sub-event is remembered per event on this device. (Verify-only is stored on the
// event in the database, so it applies to every scanner.)
const sessionKey = (eventId: number) => `scanner_session_${eventId}`;

function loadFacing(key: string, fallback: CameraFacing): CameraFacing {
  try {
    const v = localStorage.getItem(key);
    return v === 'user' || v === 'environment' ? v : fallback;
  } catch {
    return fallback;
  }
}

function saveFacing(key: string, value: CameraFacing): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable — keep the in-memory choice */
  }
}

type BannerState =
  | 'idle'
  | 'valid'
  | 'verified'
  | 'already'
  | 'invalid'
  | 'unconfirmed'
  | 'notstarted'
  | 'ended'
  | 'nomatch'
  | 'notreg'
  | 'error'
  | 'mealvalid'
  | 'mealalready'
  | 'mealnone'
  | 'mealnotvalid';

// Results that mean "done" (checked in / redeemed); anything else is a validation error.
const SUCCESS_STATES = new Set<BannerState>([
  'valid',
  'verified',
  'already',
  'mealvalid',
  'mealalready',
]);

@Component({
  selector: 'app-scanner',
  imports: [
    DatePipe,
    NgTemplateOutlet,
    FormsModule,
    RouterLink,
    MatButtonModule,
    MatButtonToggleModule,
    MatIconModule,
    MatCardModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressSpinnerModule,
    MatSelectModule,
    MatSlideToggleModule,
    BundleButtonsComponent,
    Mp4ShowButtonComponent,
  ],
  templateUrl: './scanner.html',
  styleUrl: './scanner.scss',
})
export class ScannerComponent implements OnInit, OnDestroy {
  private api = inject(ApiService);
  private route = inject(ActivatedRoute);
  protected offline = inject(OfflineService);
  protected matcher = inject(CheckInFaceMatcher);
  protected beeper = inject(BeepService);
  private dialog = inject(MatDialog);
  private realtime = inject(RealtimeService);
  private scanner: Html5Qrcode | null = null;
  // Bumped by every start/stop, so a start that loses the race stops its own stream.
  private cameraAttempt = 0;
  private readonly regionId = 'qr-reader';

  // Cached offline data for this event (members, registrations). Loaded on init when online,
  // and used to check people in without a network at the venue.
  private bundle: OfflineBundle | null = null;
  // When the saved bundle was made (its age is shown; the late-registrant hint quotes it).
  readonly bundleAt = signal<string | null>(null);
  syncMsg = signal<string | null>(null);
  private bundleRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private bundleRefreshEvery: ReturnType<typeof setInterval> | null = null;

  // The event this scanner session is for (its title + welcome greeting).
  eventId = 0;
  eventTitle = signal<string>('');
  eventWelcome = signal<string | null>(null);
  // The event's banner image (base64 data URL), shown as a header strip.
  eventBanner = signal<string | null>(null);

  // Input source: QR camera, hardware barcode scanner (keyboard-wedge), or facial recognition.
  mode = signal<ScanMode>('camera');
  // What a scan does. Meal redemption is token-based (camera/barcode) and requires a connection.
  scanAction = signal<ScanAction>('checkin');
  mealsRedeemedCount = signal(0);
  // Verify only: scans look passes up (who, confirmed?) without recording any check-in. Stored on
  // the event and enforced by the server, so every scanner and TV of the event follows it.
  verifyOnly = signal(false);
  verifyOnlySaving = signal(false);
  verifiedCount = signal(0);
  // Sub-events of this event; when one is chosen, only its passes are accepted.
  sessions = signal<SessionDto[]>([]);
  sessionId = signal<number | null>(null);
  barcodeValue = '';
  @ViewChild('barcodeInput') private barcodeInput?: ElementRef<HTMLInputElement>;

  // ---- Facial recognition state ----
  @ViewChild('faceVideo') private faceVideo?: ElementRef<HTMLVideoElement>;
  private faceStream: MediaStream | null = null;
  private faceTimer: ReturnType<typeof setTimeout> | null = null;
  private faceRun = 0;
  private faceBusy = false;
  faceHint = signal('Watching for faces…');
  // Identity seen on recent good frames, confirmed once it repeats FACE_CONFIRM_FRAMES times.
  // key = "u:{userId}" / "g:{token}" for a match, "none" for an unknown face (face mode).
  private faceCandidate: { key: string; hits: number; at: number } | null = null;
  faceLoading = signal(false);
  faceReady = signal(false);
  faceError = signal<string | null>(null);

  // ---- One scan at a time, across QR, barcode and face ----
  // `busy` is held from the moment a scan is accepted until its banner clears, so QR and face
  // (auto mode) can never both be in flight. `attempt` numbers each accepted scan: an async
  // result whose number is no longer current (superseded, mode switched) is dropped instead of
  // overwriting the screen with a stale message.
  private busy = false;
  private attempt = 0;
  private resumeTimer: ReturnType<typeof setTimeout> | null = null;
  // Recently handled inputs → "ignore until" time (a short, fixed cooldown after the banner
  // clears). Keys: 'q:{token}', 'u:{userId}', 'g:{token}', 'f:none'.
  private recent = new Map<string, number>();
  private activeKeys: string[] = [];

  // ---- Front / back camera ----
  // QR scanning defaults to the back camera, face recognition to the front; each choice is
  // remembered per device. The switch only shows when the device has more than one camera.
  qrFacing = signal<CameraFacing>(loadFacing(QR_FACING_KEY, 'environment'));
  faceFacing = signal<CameraFacing>(loadFacing(FACE_FACING_KEY, 'user'));
  canSwitchCamera = signal(false);
  // Mirror the QR preview like face mode unless the camera that actually opened is a back camera.
  // Laptop webcams usually don't report a facing, so they mirror too.
  qrMirrored = signal(false);

  // ---- Camera preview size (Small / Medium / Large) ----
  camSize = signal<CamSize>(loadCamSize());
  readonly camSizes: { value: CamSize; label: string }[] = [
    { value: 'sm', label: 'Small' },
    { value: 'md', label: 'Medium' },
    { value: 'lg', label: 'Large' },
  ];
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  switchingCamera = signal(false);

  // The facing in use for the current input.
  currentFacing(): CameraFacing {
    return this.mode() === 'face' ? this.faceFacing() : this.qrFacing();
  }

  scanning = signal(false);
  starting = signal(false);
  cameraError = signal<string | null>(null);
  private cameraPermission: PermissionStatus | null = null;
  private cameraRetryTimer: ReturnType<typeof setTimeout> | null = null;
  banner = signal<BannerState>('idle');
  // Bumped on every result so the pop-up re-renders (and bounces again) even when a forced
  // barcode scan replaces a result that is still showing.
  resultSeq = signal(0);
  readonly popupMs = RESULT_POPUP_MS;
  resultName = signal<string | null>(null);
  resultEvent = signal<string | null>(null);
  resultMessage = signal<string | null>(null);
  resultLevel = signal<string | null>(null);
  resultSenateNo = signal<string | null>(null);
  resultOrganization = signal<string | null>(null);
  resultWelcome = signal<string | null>(null);
  resultPhoto = signal<string | null>(null);
  resultSession = signal<string | null>(null);
  // Shared totals for the event (distinct attendees), from the database — identical on every
  // scanner device. Never summed from this device's scans; refreshed after changes instead.
  checkedCount = signal(0);
  registeredCount = signal(0);
  countsReady = signal(false);
  countSyncState = signal<'loading' | 'live' | 'stale' | 'offline'>('loading');
  private countRequestBusy = false;
  private countRefreshNeeded = false;
  private countsDestroyed = false;
  private countRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private countPollTimer: ReturnType<typeof setInterval> | null = null;
  private watchCountConnection = effect(() => {
    const online = this.offline.online();
    this.offline.pending(); // Refresh after an automatic offline sync drains the queue.
    this.realtime.connected(); // Re-fetch after a hub reconnect, covering missed pushes.
    if (!online) this.countSyncState.set('offline');
    if (online && this.eventId) this.requestAttendanceRefresh();
  });
  // Back online, or the hub reconnected (pushes may have been missed): refresh the saved bundle.
  private watchBundleConnection = effect(() => {
    if (this.offline.online() && this.realtime.connected() && this.eventId)
      this.scheduleBundleRefresh();
  });

  constructor() {
    inject(FaceDataNotices).watch(this.route, inject(DestroyRef));
    this.realtime.faceGalleryChanged$.pipe(takeUntilDestroyed()).subscribe((n) => {
      if (n.eventId !== this.eventId) return;
      this.scheduleBundleRefresh();
    });
    this.realtime.verifyOnlyChanged$.pipe(takeUntilDestroyed()).subscribe((n) => {
      if (n.eventId !== this.eventId || n.enabled === this.verifyOnly()) return;
      this.verifyOnly.set(n.enabled);
      if (n.enabled) this.verifiedCount.set(0);
    });
    // Any committed attendance change for this event (from any device) refreshes the totals.
    // Any committed attendance change for this event (from any device) refreshes the totals, and
    // the saved bundle so late registrants / confirmations are known if the connection drops.
    this.realtime.attendeesChanged$.pipe(takeUntilDestroyed()).subscribe((n) => {
      if (n.eventId !== this.eventId) return;
      this.requestAttendanceRefresh();
      this.scheduleBundleRefresh();
    });
  }

  ngOnInit(): void {
    this.eventId = +(this.route.snapshot.paramMap.get('eventId') ?? 0);
    this.matcher.selectEvent(this.eventId);
    if (this.eventId) {
      // Reconcile missed pushes (and other API instances without a SignalR backplane).
      this.countPollTimer = setInterval(() => this.requestAttendanceRefresh(), 5000);
      void this.refreshAttendanceCounts();
      // The event (title, banner, sub-events, verify-only) comes from the saved bundle, refreshed
      // with changes only; the server is asked directly only when nothing is saved yet.
      void this.loadBundle();
      this.bundleRefreshEvery = setInterval(
        () => this.scheduleBundleRefresh(),
        BUNDLE_REFRESH_EVERY_MS,
      );
      // Flush anything queued from a previous offline session.
      if (this.offline.online() && this.offline.pending() > 0) void this.syncNow();
    }
    this.beeper.warmUp();
    void this.watchCameraPermission();
    this.start();
  }

  // Reopen the camera by itself once the browser grants permission (no Retry click needed).
  private async watchCameraPermission(): Promise<void> {
    try {
      this.cameraPermission = await navigator.permissions.query({
        name: 'camera' as PermissionName,
      });
      this.cameraPermission.onchange = () => {
        if (this.cameraPermission?.state === 'granted') this.reopenCamera();
      };
    } catch {
      /* Firefox can't query camera permission; Retry camera still works */
    }
  }

  // Restart the current input's camera if it failed to open. A no-op once it is running.
  private reopenCamera(): void {
    if (this.countsDestroyed) return;
    const mode = this.mode();
    if ((mode === 'camera' || mode === 'auto') && this.cameraError() && !this.starting()) {
      void this.start();
    } else if (mode === 'face' && !this.faceReady() && !this.faceLoading() && this.faceError()) {
      void this.startFace();
    }
  }

  private scheduleCameraRetry(): void {
    if (this.cameraRetryTimer || this.countsDestroyed) return;
    this.cameraRetryTimer = setTimeout(() => {
      this.cameraRetryTimer = null;
      this.reopenCamera();
    }, CAMERA_RETRY_MS);
  }

  // Page open: show the saved copy at once (works offline), then bring it up to date.
  private async loadBundle(): Promise<void> {
    this.applyBundle(await this.offline.getBundle(this.eventId).catch(() => null));
    await this.matcher.refresh(this.eventId);
    await this.refreshBundleNow();
    if (!this.bundle && this.offline.online()) this.loadEventFromServer();
  }

  // No saved bundle (e.g. the server refused it): the page still needs the event's details.
  private loadEventFromServer(): void {
    this.api.getEvent(this.eventId).subscribe({
      next: (e) => {
        if (this.bundle) return;
        this.eventTitle.set(e.title);
        this.eventWelcome.set(e.welcomeMessage);
        this.eventBanner.set(e.bannerImage);
        this.sessions.set(e.sessions ?? []);
        this.verifyOnly.set(e.verifyOnly);
        this.restoreSession();
      },
      error: () => {},
    });
  }

  private applyBundle(b: OfflineBundle | null): void {
    this.bundle = b;
    this.bundleAt.set(b?.generatedAt ?? null);
    if (!b) return;
    const e = b.event;
    this.eventTitle.set(e.title);
    this.eventWelcome.set(e.welcomeMessage);
    this.eventBanner.set(e.bannerImage);
    this.verifyOnly.set(!!e.verifyOnly);
    // The sub-event picker needs only id / title / dates.
    this.sessions.set(
      b.sessions.map((s) => ({
        ...s,
        description: null,
        registeredCount: 0,
        checkedInCount: 0,
        isFull: false,
        posterImage: null,
        meals: [],
      })),
    );
    this.restoreSession();
  }

  // Debounced: a bulk confirm or CSV import is one refresh (OfflineService runs one at a time).
  private scheduleBundleRefresh(): void {
    if (this.countsDestroyed || !this.eventId) return;
    if (this.bundleRefreshTimer) clearTimeout(this.bundleRefreshTimer);
    this.bundleRefreshTimer = setTimeout(() => {
      this.bundleRefreshTimer = null;
      void this.refreshBundleNow();
    }, BUNDLE_REFRESH_DEBOUNCE_MS);
  }

  private async refreshBundleNow(): Promise<void> {
    const b = await this.offline.refreshBundle(this.eventId);
    if (this.countsDestroyed) return;
    if (b) this.applyBundle(b);
    await this.matcher.refresh(this.eventId);
  }

  // A download or import on this browser (event page or here): re-read what is saved.
  async onBundleChanged(): Promise<void> {
    this.applyBundle(await this.offline.getBundle(this.eventId).catch(() => null));
    this.faceCandidate = null;
    await this.matcher.refresh(this.eventId);
  }

  private flashSyncMsg(msg: string): void {
    this.syncMsg.set(msg);
    setTimeout(() => this.syncMsg.set(null), 5000);
  }

  // Debounced: a burst of pushes / scans triggers one summary request.
  private requestAttendanceRefresh(): void {
    if (this.countsDestroyed || !this.eventId || this.countRefreshTimer) return;
    this.countRefreshTimer = setTimeout(() => {
      this.countRefreshTimer = null;
      void this.refreshAttendanceCounts();
    }, 150);
  }

  // Serialized: one request at a time; a refresh requested meanwhile runs once it finishes.
  // Failures keep the last good snapshot and label it, rather than showing an invented zero.
  private async refreshAttendanceCounts(): Promise<void> {
    if (this.countsDestroyed || !this.eventId) return;
    if (!this.offline.online()) {
      this.countSyncState.set('offline');
      return;
    }
    if (this.countRequestBusy) {
      this.countRefreshNeeded = true;
      return;
    }
    this.countRequestBusy = true;
    const started = performance.now();
    let answered = false;
    try {
      // This 5-second poll doubles as the connection speed check for the status pill.
      const summary = await firstValueFrom(
        this.api.attendanceSummary(this.eventId).pipe(timeout(5000)),
      );
      answered = true;
      this.offline.recordResponseTime(performance.now() - started);
      if (this.countsDestroyed) return;
      if (
        summary.eventId !== this.eventId ||
        !Number.isInteger(summary.checkedIn) ||
        !Number.isInteger(summary.registered) ||
        summary.checkedIn < 0 ||
        summary.registered < summary.checkedIn
      )
        throw new Error('Invalid attendance totals.');
      this.checkedCount.set(summary.checkedIn);
      this.registeredCount.set(summary.registered);
      this.countsReady.set(true);
      this.countSyncState.set(this.offline.online() ? 'live' : 'offline');
    } catch {
      // No answer counts as the slowest possible response.
      if (!answered && this.offline.online()) this.offline.recordResponseTime(5000, true);
      if (!this.countsDestroyed)
        this.countSyncState.set(this.offline.online() ? 'stale' : 'offline');
    } finally {
      this.countRequestBusy = false;
      if (this.countRefreshNeeded && !this.countsDestroyed) {
        this.countRefreshNeeded = false;
        this.requestAttendanceRefresh();
      }
    }
  }

  ngOnDestroy(): void {
    this.countsDestroyed = true;
    if (this.countRefreshTimer) clearTimeout(this.countRefreshTimer);
    if (this.countPollTimer) clearInterval(this.countPollTimer);
    if (this.bundleRefreshTimer) clearTimeout(this.bundleRefreshTimer);
    if (this.bundleRefreshEvery) clearInterval(this.bundleRefreshEvery);
    this.matcher.release();
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    if (this.cameraRetryTimer) clearTimeout(this.cameraRetryTimer);
    if (this.cameraPermission) this.cameraPermission.onchange = null;
    this.stop();
    this.stopFace();
  }

  async start(): Promise<void> {
    if (this.starting()) return;
    const attempt = ++this.cameraAttempt;
    this.cameraError.set(null);
    this.starting.set(true);
    let scanner: Html5Qrcode | undefined;
    try {
      scanner = new Html5Qrcode(this.regionId, { verbose: false });
      await scanner.start(
        { facingMode: this.qrFacing() },
        {
          fps: CAMERA_FPS,
          // Ask the camera itself for 30 fps; otherwise many devices default to a choppy stream.
          videoConstraints: {
            facingMode: this.qrFacing(),
            frameRate: { ideal: CAMERA_FPS },
            ...(this.mode() === 'auto' ? { width: { ideal: 960 }, height: { ideal: 540 } } : {}),
          },
          // Adaptive scan box: sized to the actual viewfinder so it stays valid whether the
          // preview is Small, Medium or Large.
          qrbox: (vw: number, vh: number) => {
            const s = Math.max(120, Math.floor(Math.min(vw, vh) * 0.8));
            return { width: s, height: s };
          },
        },
        (decoded) => {
          if (attempt === this.cameraAttempt) this.onScan(decoded);
        },
        () => {}, // per-frame decode failures are noise; ignore
      );
      if (attempt !== this.cameraAttempt) {
        // A start that lost the race (mode switched, page left) closes its own stream.
        await this.releaseCamera(scanner);
        return;
      }
      this.scanner = scanner;
      this.scanning.set(true);
      this.qrMirrored.set(this.runningFacing() !== 'environment');
      void this.detectCameras();
    } catch (err) {
      if (attempt !== this.cameraAttempt) return;
      const failure = cameraFailure(err);
      this.cameraError.set(
        failure === 'other'
          ? 'Could not open the camera. Grant camera permission and use HTTPS (or localhost).'
          : CAMERA_FAILURE_MESSAGES[failure],
      );
      // Keep trying unless only the operator can fix it (blocked, no camera, no HTTPS).
      if (failure === 'busy' || failure === 'other') this.scheduleCameraRetry();
    } finally {
      if (scanner && this.scanner !== scanner) await this.releaseCamera(scanner);
      this.starting.set(false);
    }
  }

  // Stops the camera only. The result banner keeps its own timer (clearing it here left a
  // banner stuck on screen when the camera restarted mid-result).
  async stop(): Promise<void> {
    this.cameraAttempt++;
    const scanner = this.scanner;
    this.scanner = null;
    if (scanner) await this.releaseCamera(scanner);
    this.scanning.set(false);
  }

  private async releaseCamera(scanner: Html5Qrcode): Promise<void> {
    // Not gated on isScanning: html5-qrcode sets it only once the video plays, so a camera
    // that opened but hadn't shown a frame yet was never stopped. stop() throws if never started.
    try {
      await scanner.stop();
    } catch {
      /* not started */
    }
    try {
      scanner.clear();
    } catch {
      /* the container may already be gone when leaving the page */
    }
  }

  private runningFacing(): string | undefined {
    try {
      return this.scanner?.getRunningTrackSettings().facingMode;
    } catch {
      return this.qrFacing();
    }
  }

  // Show the switch only when there's a second camera to switch to. Device labels/count are only
  // reliable after camera permission is granted, so this runs once a camera has started.
  private async detectCameras(): Promise<void> {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      this.canSwitchCamera.set(devices.filter((d) => d.kind === 'videoinput').length > 1);
    } catch {
      this.canSwitchCamera.set(false);
    }
  }

  // Flip between the front and back camera for the current input (QR / auto, or face) and
  // restart that camera. A result already on screen stays and clears on its own timer.
  async switchCamera(): Promise<void> {
    if (this.switchingCamera()) return;
    this.switchingCamera.set(true);
    try {
      const flip = (f: CameraFacing): CameraFacing => (f === 'user' ? 'environment' : 'user');
      if (this.mode() === 'face') {
        const next = flip(this.faceFacing());
        this.faceFacing.set(next);
        saveFacing(FACE_FACING_KEY, next);
        this.stopFace();
        await this.startFace();
      } else if (this.mode() === 'camera' || this.mode() === 'auto') {
        const next = flip(this.qrFacing());
        this.qrFacing.set(next);
        saveFacing(QR_FACING_KEY, next);
        // Auto mode's face loop reads the QR camera's <video> and re-attaches by itself.
        await this.stop();
        await this.start();
      }
    } finally {
      this.switchingCamera.set(false);
    }
  }

  // Screen Display: the event banner, large, in a framed dialog (scanning keeps running).
  openScreenDisplay(): void {
    openScreenDisplay(this.dialog, this.eventBanner(), this.eventTitle());
  }

  // Resize the camera preview. html5-qrcode measures its scan region only when it starts, so a
  // running QR camera is restarted once the new layout has settled.
  // Face mode reads the <video> directly and needs no restart.
  setCamSize(size: CamSize): void {
    if (size === this.camSize()) return;
    this.camSize.set(size);
    try {
      localStorage.setItem(CAM_SIZE_KEY, size);
    } catch {
      /* storage unavailable — keep the in-memory choice */
    }
    if ((this.mode() === 'camera' || this.mode() === 'auto') && this.scanner) {
      if (this.resizeTimer) clearTimeout(this.resizeTimer);
      // Debounced, so stepping S → M → L quickly restarts the camera only once.
      this.resizeTimer = setTimeout(async () => {
        this.resizeTimer = null;
        if (!(this.mode() === 'camera' || this.mode() === 'auto')) return;
        await this.stop();
        await this.start();
      }, 350);
    }
  }

  // Switch between check-in and meal-stub redemption. Meal redemption is token-based, so face
  // input isn't available for it — fall back to the QR camera.
  setVerifyOnly(on: boolean): void {
    const was = this.verifyOnly();
    this.verifyOnly.set(on);
    if (on) this.verifiedCount.set(0);
    this.verifyOnlySaving.set(true);
    this.api.setVerifyOnly(this.eventId, on).subscribe({
      next: (r) => {
        this.verifyOnly.set(r.enabled);
        this.verifyOnlySaving.set(false);
      },
      error: () => {
        // Not saved (offline / no permission) — put the switch back so it shows the real state.
        this.verifyOnly.set(was);
        this.verifyOnlySaving.set(false);
        this.syncMsg.set('Could not change verify-only mode — it needs a connection.');
        setTimeout(() => this.syncMsg.set(null), 4000);
      },
    });
  }

  setSession(id: number | null): void {
    this.sessionId.set(id);
    try {
      if (id === null) localStorage.removeItem(sessionKey(this.eventId));
      else localStorage.setItem(sessionKey(this.eventId), String(id));
    } catch {
      /* storage unavailable — keep the in-memory choice */
    }
  }

  // Re-select the sub-event chosen last time, if it still exists.
  private restoreSession(): void {
    try {
      const id = Number(localStorage.getItem(sessionKey(this.eventId)));
      if (id && this.sessions().some((s) => s.id === id)) this.sessionId.set(id);
    } catch {
      /* storage unavailable — default to all sub-events */
    }
  }

  // What the current scanner settings ask of a check-in.
  private checkOptions(): CheckInOptions {
    // verify mirrors the event's flag; the server applies the stored flag either way.
    return { eventId: this.eventId, sessionId: this.sessionId(), verify: this.verifyOnly() };
  }

  setAction(a: ScanAction): void {
    if (a === this.scanAction()) return;
    this.scanAction.set(a);
    this.resetResult();
    // Meal redemption is token-only, so drop face input (dedicated or auto) back to the QR camera.
    if (a === 'meal' && (this.mode() === 'face' || this.mode() === 'auto'))
      void this.setMode('camera');
  }

  // ---- Input source switching (camera <-> barcode scanner) ----
  async setMode(m: ScanMode): Promise<void> {
    if (m === this.mode()) return;
    // Face check-in needs the event bundle saved in this browser (both paths); QR never does.
    if ((m === 'face' || m === 'auto') && !(await this.matcher.refresh(this.eventId)).usable) {
      this.flashSyncMsg(
        'Download the event bundle on the event page to start face check-in. QR scanning works meanwhile.',
      );
      return;
    }
    await this.stop(); // stop QR camera
    this.stopFace(); // stop face camera
    this.mode.set(m);
    this.barcodeValue = '';
    this.resetResult();
    if (m === 'camera') {
      // Defer so the #qr-reader element is rendered before html5-qrcode attaches to it.
      setTimeout(() => this.start(), 0);
    } else if (m === 'auto') {
      // QR camera + face detection on the same stream.
      setTimeout(() => {
        void this.start();
        this.startAutoFace();
      }, 0);
    } else if (m === 'barcode') {
      this.focusBarcode();
    } else {
      setTimeout(() => this.startFace(), 0);
    }
  }

  // ---- Facial recognition mode (dedicated) ----
  async startFace(): Promise<void> {
    if (this.countsDestroyed || this.mode() !== 'face') return;
    const run = ++this.faceRun;
    this.faceError.set(null);
    this.faceReady.set(false);
    this.faceLoading.set(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: this.faceFacing(),
          width: { ideal: 960 },
          height: { ideal: 540 },
          frameRate: { ideal: CAMERA_FPS },
        },
        audio: false,
      });
      if (run !== this.faceRun) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this.faceStream = stream;
      const v = this.faceVideo!.nativeElement;
      v.srcObject = this.faceStream;
      await v.play();
      if (run !== this.faceRun) return;
      this.faceLoading.set(false);
      void this.detectCameras();
      this.startFaceLoop();
    } catch (err) {
      if (run !== this.faceRun) return;
      this.stopFace();
      this.faceLoading.set(false);
      const failure = cameraFailure(err);
      this.faceError.set(
        failure === 'other'
          ? 'Could not start facial recognition. Grant camera permission and use HTTPS (or localhost).'
          : CAMERA_FAILURE_MESSAGES[failure],
      );
      if (failure === 'busy') this.scheduleCameraRetry();
    }
  }

  // Auto shares the QR camera. Both modes use the ArcFace detector directly.
  private startAutoFace(): void {
    if (this.countsDestroyed || this.mode() !== 'auto') return;
    this.faceError.set(null);
    this.startFaceLoop();
  }

  private startFaceLoop(): void {
    this.faceReady.set(true);
    this.faceHint.set('Watching for faces…');
    if (this.faceTimer) clearTimeout(this.faceTimer);
    const run = this.faceRun;
    const local = () => this.matcher.localOnly() || this.matcher.state() === 'device';
    const tick = async () => {
      const started = performance.now();
      await this.detectFace();
      if (run !== this.faceRun || !this.faceReady()) return;
      // Local inference rests after each frame. Server scans retain their start-to-start cadence.
      const elapsed = performance.now() - started;
      const delay = local()
        ? this.matcher.localWaitMs()
        : Math.max(1, Math.ceil(elapsed / FACE_CHECK_INTERVAL_MS)) * FACE_CHECK_INTERVAL_MS -
          elapsed;
      this.faceTimer = setTimeout(tick, delay);
    };
    this.faceTimer = setTimeout(
      tick,
      local() ? this.matcher.localWaitMs() : FACE_CHECK_INTERVAL_MS,
    );
  }

  // The video element face detection reads from: the QR camera's own <video> in auto mode,
  // or the dedicated face-mode video otherwise.
  private faceSourceVideo(): HTMLVideoElement | null {
    if (this.mode() === 'auto') {
      return document.querySelector<HTMLVideoElement>(`#${this.regionId} video`);
    }
    return this.faceVideo?.nativeElement ?? null;
  }

  // A face was seen but matches no one. On the saved bundle the person may have registered after
  // it was made, so the hint sends them to the desk instead of calling the face unknown.
  private async showNoMatch(onBundle: boolean, t: number): Promise<void> {
    const hint = onBundle ? await this.offline.staleHintFor(this.eventId) : null;
    if (!this.isCurrent(t)) return;
    this.setResult('nomatch', { message: hint ?? 'This face is not registered in the system.' });
    this.scheduleResume();
  }

  // Face matched a member in the user master, but they aren't registered for THIS event.
  private showNotRegistered(name: string | null, message?: string | null): void {
    this.setResult('notreg', {
      name,
      event: this.eventTitle() || null,
      message: message || 'This member is not registered for this event.',
    });
    this.scheduleResume();
  }

  stopFace(): void {
    this.faceRun++;
    this.faceLoading.set(false);
    if (this.faceTimer) {
      clearTimeout(this.faceTimer);
      this.faceTimer = null;
    }
    this.faceStream?.getTracks().forEach((t) => t.stop());
    this.faceStream = null;
    this.faceReady.set(false);
    this.faceBusy = false;
    this.faceCandidate = null;
  }

  private async detectFace(): Promise<void> {
    if (this.faceBusy || !this.faceReady()) return;
    // QR priority: never run face while a QR scan is being handled or a result is on screen.
    if (this.busy || this.banner() !== 'idle') return;
    const video = this.faceSourceVideo();
    if (!video || video.readyState < 2) return; // camera not delivering frames yet
    const run = this.faceRun;
    const attempt = this.attempt;
    const camera = this.cameraAttempt;
    this.faceBusy = true;
    try {
      const r = await this.matcher.recognize(this.eventId, video);
      if (run !== this.faceRun) return;
      if (
        camera !== this.cameraAttempt ||
        !this.isCurrent(attempt) ||
        this.busy ||
        this.banner() !== 'idle'
      ) {
        this.faceCandidate = null;
        return;
      }
      if (!r.face) {
        this.faceHint.set(r.path === 'off' ? this.matcher.label() : 'Watching for faces…');
        this.faceCandidate = null;
        return;
      }
      this.faceHint.set(
        r.hit ? 'Face detected — confirming match…' : 'Face detected — no match yet',
      );
      const match = r.hit ? this.matchOf(r.hit) : null;
      const key = match ? match.key : 'none';
      const required = FACE_CONFIRM_FRAMES[this.mode() === 'auto' ? 'auto' : 'face'];
      if (!this.confirmFace(key, required)) {
        return;
      }

      if (match) {
        const t = this.accept([match.key]);
        if (t === null) {
          return; // same person still in frame since their last result — don't re-check
        }
        this.faceCandidate = null;
        this.beeper.beep(); // face recognized
        if (match.userId != null) void this.checkInFace(match.userId, match.name, t);
        else void this.checkInGuestFace(match.token!, t);
      } else if (this.mode() === 'face') {
        // Dedicated face mode: a face that matches no one is reported — once, not on every
        // detection while that unknown face stays in front of the camera.
        const t = this.accept(['f:none']);
        if (t !== null) {
          this.faceCandidate = null;
          void this.showNoMatch(r.path === 'device', t);
        }
      }
    } catch {
      if (run === this.faceRun) {
        this.faceCandidate = null;
        this.faceHint.set('Could not read this frame — retrying…');
      }
    } finally {
      if (run === this.faceRun) this.faceBusy = false;
    }
  }

  // The engine's person id → the check-in call: "u{userId}" (member) or "g{token}" (guest).
  private matchOf(
    hit: FaceHit,
  ): { key: string; name: string; userId?: number; token?: string } | null {
    const id = hit.personId.slice(1);
    if (hit.personId.startsWith('u') && Number(id) > 0)
      return { key: `u:${id}`, name: hit.name, userId: Number(id) };
    if (hit.personId.startsWith('g') && id) return { key: `g:${id}`, name: hit.name, token: id };
    return null;
  }

  // Count consecutive good frames agreeing on the same identity; true once `required` is reached.
  private confirmFace(key: string, required: number): boolean {
    const now = Date.now();
    const c = this.faceCandidate;
    if (c && c.key === key && now - c.at <= FACE_CONFIRM_WINDOW_MS) {
      c.hits++;
      c.at = now;
    } else {
      this.faceCandidate = { key, hits: 1, at: now };
    }
    return this.faceCandidate!.hits >= required;
  }

  // Hardware barcode/QR scanners type the code then press Enter into the focused field.
  submitBarcode(): void {
    const v = this.barcodeValue.trim();
    this.barcodeValue = '';
    // A hardware scan is a deliberate action: it may replace a result that is still showing.
    if (v) {
      this.beeper.beep(); // code read
      void this.check(v, this.accept(this.tokenKeys(v), true)!);
    }
    this.focusBarcode();
  }

  // Keep the barcode field focused so scanner keystrokes always land there.
  onBarcodeBlur(): void {
    if (this.mode() === 'barcode') this.focusBarcode();
  }

  private focusBarcode(): void {
    setTimeout(() => this.barcodeInput?.nativeElement?.focus(), 60);
  }

  private onScan(decoded: string): void {
    const t = this.accept(this.tokenKeys(decoded));
    if (t === null) return; // busy, or this pass is still in frame since its last result
    this.beeper.beep(); // QR read
    void this.check(decoded, t);
  }

  // Shared check-in for both the camera and the barcode scanner. Uses the server when online and
  // falls back to the cached local bundle (queuing the check-in for later sync) otherwise.
  private async check(token: string, t: number): Promise<void> {
    // Meal-stub redemption path (token-based, online only).
    if (this.scanAction() === 'meal') {
      await this.redeemMeal(token, t);
      return;
    }
    await this.checkToken(token, t);
  }

  /**
   * Offline or slow with a bundle saved: check in from the bundle and queue it (it syncs in the
   * background). Otherwise the server, which also times each answer for the connection pill.
   */
  private useBundle(): boolean {
    return !!this.bundle && this.offline.preferBundle();
  }

  private async serverCheckIn(call: () => Promise<CheckInResult>): Promise<CheckInResult> {
    const started = performance.now();
    try {
      const r = await call();
      this.offline.recordResponseTime(performance.now() - started);
      return r;
    } catch (err) {
      // An HTTP error status is still an answer; no status (0) = the server didn't answer.
      const status = (err as { status?: number }).status;
      this.offline.recordResponseTime(performance.now() - started, !status);
      throw err;
    }
  }

  // A pass token (QR, barcode or a recognized guest's face).
  private async checkToken(token: string, t: number): Promise<void> {
    const opts = this.checkOptions();
    try {
      const res =
        this.useBundle() || !this.offline.online()
          ? await this.offline.localCheckIn(this.eventId, token, opts)
          : await this.serverCheckIn(() => firstValueFrom(this.api.checkIn(token, opts)));
      if (this.isCurrent(t)) this.showResult(res);
    } catch {
      // Online request failed (e.g. network dropped mid-scan) → try the local bundle.
      try {
        const res = await this.offline.localCheckIn(this.eventId, token, opts);
        if (this.isCurrent(t)) this.showResult(res);
      } catch {
        if (this.isCurrent(t)) this.showError();
      }
    }
  }

  // Redeem the sub-event's meal stubs from a scanned entry-pass token (online only).
  private async redeemMeal(token: string, t: number): Promise<void> {
    if (!this.offline.online()) {
      this.setResult('error', { name: 'Meal redemption needs a connection' });
      this.scheduleResume();
      return;
    }
    try {
      const res = await firstValueFrom(this.api.redeemMealStub(token));
      if (this.isCurrent(t)) this.showStubResult(res);
    } catch {
      if (this.isCurrent(t)) this.showError();
    }
  }

  private showStubResult(res: MealStubScanResult): void {
    const map: Record<string, BannerState> = {
      valid: 'mealvalid',
      already: 'mealalready',
      invalid: 'invalid',
      notvalid: 'mealnotvalid',
    };
    // Meal results don't use the member-info / welcome fields (setResult clears them).
    this.setResult(map[res.status] ?? 'error', {
      name: res.fullName ?? 'Meal stub',
      event: res.label,
      session: res.label,
      message:
        res.status === 'valid'
          ? `₱${res.value.toFixed(2)} · ${res.label ?? ''}`
          : (res.message ?? (res.status === 'invalid' ? 'Not a valid meal stub.' : null)),
    });
    if (res.status === 'valid') this.mealsRedeemedCount.update((c) => c + 1);
    this.scheduleResume();
  }

  // Check in a face-recognized member. Online uses the server; offline resolves the member's
  // registration token from the cached bundle and records the check-in locally. The person was
  // matched in the user master, so a "not found for this event" result means they're recognized
  // but simply not registered for it — reported with their name, not as an unknown face.
  private async checkInFace(userId: number, name: string, t: number): Promise<void> {
    const opts = this.checkOptions();
    if (this.offline.online() && !this.useBundle()) {
      try {
        const res = await this.serverCheckIn(() =>
          firstValueFrom(
            this.api.checkInUser(this.eventId, userId, {
              sessionId: opts.sessionId,
              verify: opts.verify,
            }),
          ),
        );
        if (!this.isCurrent(t)) return;
        if (res.status === 'invalid') {
          this.showNotRegistered(res.fullName ?? name, res.message);
        } else {
          this.showResult(res);
        }
        return;
      } catch {
        /* network dropped — fall through to the local bundle */
      }
    }
    if (!this.isCurrent(t)) return;
    const token = this.bundle
      ? this.offline.resolveFaceToken(this.bundle, userId, opts.sessionId)
      : null;
    if (!token) {
      this.showNotRegistered(name); // recognized, but no registration for this event in the bundle
      return;
    }
    try {
      const res = await this.offline.localCheckIn(this.eventId, token, opts);
      if (this.isCurrent(t)) this.showResult(res);
    } catch {
      if (this.isCurrent(t)) this.showError();
    }
  }

  // Check in a face-recognized guest (identified by their registration token — no user account).
  private checkInGuestFace(token: string, t: number): Promise<void> {
    return this.checkToken(token, t);
  }

  private showError(): void {
    this.setResult('error', { name: 'Check-in request failed' });
    this.scheduleResume();
  }

  // Push queued offline check-ins + registrations to the server.
  async syncNow(): Promise<void> {
    if (!this.offline.online() || this.offline.syncing()) return;
    const res = await this.offline.syncAll();
    if (res) {
      const parts: string[] = [];
      if (res.checkins) parts.push(`${res.checkins} check-in${res.checkins === 1 ? '' : 's'}`);
      if (res.regs) parts.push(`${res.regs} registration${res.regs === 1 ? '' : 's'}`);
      const refused = res.refused
        ? ` ${res.refused} not applied by the server (already checked in elsewhere, or not found).`
        : '';
      this.syncMsg.set(
        (parts.length ? `Synced ${parts.join(' + ')}.` : 'Everything is up to date.') + refused,
      );
      // Refresh the bundle so newly-synced state is reflected locally.
      void this.refreshBundleNow();
    } else {
      this.syncMsg.set('Sync failed — will retry automatically.');
    }
    setTimeout(() => this.syncMsg.set(null), 4000);
  }

  private showResult(res: CheckInResult): void {
    this.setResult(res.status, {
      name: res.fullName,
      event: res.eventTitle,
      message: res.message,
      level: res.level,
      senateNo: res.senateNo,
      organization: res.organization,
      welcome: res.welcomeMessage,
      photo: res.photoUrl,
      session: res.sessionTitle,
    });
    if (res.status === 'valid') this.requestAttendanceRefresh();
    if (this.verifyOnly() && (res.status === 'verified' || res.status === 'already'))
      this.verifiedCount.update((c) => c + 1);
    this.scheduleResume();
  }

  // Show a result. Every field is reset first, so nothing from the previous scan (photo,
  // designation, ID No., welcome text…) can leak into this one.
  private setResult(
    state: BannerState,
    f: {
      name?: string | null;
      event?: string | null;
      message?: string | null;
      level?: string | null;
      senateNo?: string | null;
      organization?: string | null;
      welcome?: string | null;
      photo?: string | null;
      session?: string | null;
    } = {},
  ): void {
    this.resultName.set(f.name ?? null);
    this.resultEvent.set(f.event ?? null);
    this.resultMessage.set(f.message ?? null);
    this.resultLevel.set(f.level ?? null);
    this.resultSenateNo.set(f.senateNo ?? null);
    this.resultOrganization.set(f.organization ?? null);
    this.resultWelcome.set(f.welcome ?? null);
    this.resultPhoto.set(f.photo ?? null);
    this.resultSession.set(f.session ?? null);
    this.banner.set(state);
    if (state !== 'idle') this.resultSeq.update((n) => n + 1);
  }

  // Close the result pop-up early (click): same as its 3 s timer running out.
  dismissResult(): void {
    if (this.resumeTimer) this.scheduleResume(0);
  }

  // ---- Scan gating ----

  // Accept a new scan for the given input keys. Returns its attempt number, or null when another
  // scan is in progress / on screen, or when the input was just handled and hasn't left the
  // camera yet. `force` (hardware barcode) replaces whatever is showing.
  private accept(keys: string[], force = false): number | null {
    if (!force) {
      if (this.busy) return null;
      // Fixed cooldown only (never extended while the input stays in view), so presenting the
      // same pass/face again always gets its message back after a short pause.
      const now = Date.now();
      if (keys.some((k) => (this.recent.get(k) ?? 0) > now)) return null;
    }
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
    this.busy = true;
    this.activeKeys = keys;
    return ++this.attempt;
  }

  // Is this attempt still the one the screen belongs to?
  private isCurrent(t: number): boolean {
    return t === this.attempt;
  }

  // Keys for a scanned pass: the token itself, plus the person it belongs to (from the offline
  // bundle) so their face isn't immediately re-detected right after their QR check-in.
  private tokenKeys(token: string): string[] {
    const keys = [`q:${token}`];
    const reg = this.bundle?.registrations.find((r) => r.token === token);
    if (reg) keys.push(reg.userId != null ? `u:${reg.userId}` : `g:${token}`);
    return keys;
  }

  // Drop any result on screen and anything still in flight (mode / action / input switch).
  private resetResult(): void {
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
    this.attempt++; // in-flight requests become stale and are ignored when they return
    this.setResult('idle');
    this.busy = false;
    this.faceCandidate = null;
    this.activeKeys = [];
    this.recent.clear();
  }

  // Clear the banner and allow the next scan after a short pause.
  private scheduleResume(delayMs = RESULT_POPUP_MS): void {
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    const t = this.attempt;
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null;
      if (!this.isCurrent(t)) return;
      // Brief pause before the same pass/face can fire again: short after a validation error
      // (so re-presenting it shows the message again), longer after a successful check-in (so a
      // face still in view doesn't immediately flash "already checked in").
      const success = SUCCESS_STATES.has(this.banner());
      const until = Date.now() + (success ? SUCCESS_COOLDOWN_MS : ERROR_COOLDOWN_MS);
      this.setResult('idle');
      this.busy = false;
      for (const k of this.activeKeys) this.recent.set(k, until);
      this.activeKeys = [];
      this.pruneRecent();
    }, delayMs);
  }

  private pruneRecent(): void {
    const now = Date.now();
    for (const [k, until] of this.recent) if (until <= now) this.recent.delete(k);
  }
}
