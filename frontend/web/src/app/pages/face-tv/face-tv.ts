import type { Box } from '../../core/arcface/arcface.types';
import { FaceDataNotices } from '../../core/face-data-notices';
import { FaceService } from '../../core/face.service';
import {
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  OnDestroy,
  OnInit,
  ViewChild,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatIconModule } from '@angular/material/icon';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { debounceTime, filter, firstValueFrom, tap, timeout } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { CAMERA_FAILURE_MESSAGES, CameraFailure, cameraFailure } from '../../core/camera-failure';
import {
  EngineCheckIn,
  EngineDetectionMode,
  EngineScanMode,
  EngineSnapshot,
  EngineTrack,
  FaceEngineService,
} from '../../core/face-engine.service';
import { AttendeeDto, CheckInResult, OfflineBundle } from '../../core/models';
import { OfflineService } from '../../core/offline.service';
import { CheckInFaceMatcher, FaceMatcherState } from '../../core/checkin-face-matcher.service';
import { MatchConfirmer, STEADY_FRAMES } from '../../core/arcface/match-confirmer';
import { readQr } from '../../core/qr-frame-reader';
import { ModelAutoDownload } from '../../shared/model-download';
import { RealtimeService } from '../../core/realtime.service';
import { TvBanner, TvBannerService } from '../../core/tv-banner.service';

const POLL_MS = 250;
// The gallery re-syncs as soon as the backend reports a change (registration added/removed,
// photo changed). Changes that arrive together (a bulk import) are batched into one reload.
const GALLERY_CHANGE_DEBOUNCE_MS = 2000;
// Safety net for pushes the TV missed (hub dropped, change made outside the API).
const GALLERY_SYNC_MS = 5 * 60 * 1000;
// On first load only check-ins from the last few seconds are shown, so a refresh doesn't replay
// the whole session but someone who just arrived is still greeted.
const REPLAY_RECENT_SECONDS = 30;
const QUEUE_SLOTS = 4;
// The attendee list also refreshes on its own, to pick up QR and manual check-ins.
const ATTENDEES_REFRESH_MS = 30 * 1000;
const SERVER_CHECK_MS = 5000;
const SERVER_CHECK_TIMEOUT_MS = 5000;
const CAMERA_RETRY_MS = 3000;
const BANNER_IDLE_MS = 3000;
const BANNER_SLIDE_MS = 5000;
// An engine that accepts connections but never answers counts as offline.
const ENGINE_TIMEOUT_MS = 10 * 1000;
// Frames go to the engine at its own working width (FRE_VIDEO_FRAME_WIDTH), so it sees the same
// detail as from a local camera and no bandwidth is spent on pixels it would discard.
const FRAME_WIDTH = 960;
// Below this, small faces (far from the camera) start to lose recognition similarity.
const FRAME_JPEG_QUALITY = 0.92;
// A second frame is already on its way when the engine finishes one, so it doesn't sit idle while
// answers travel over the network. More would only make the frames older.
const FRAMES_IN_FLIGHT = 2;
const FRAME_MIN_INTERVAL_MS = 100;
const FRAME_TIMEOUT_MS = 10 * 1000;
// A check-in the backend never answers ends as an error, so it can't hold up the queue.
const CHECK_IN_TIMEOUT_MS = 10 * 1000;
const CHECK_IN_ARTWORK_TIMEOUT_MS = 3000;
const FRAME_STATS_SMOOTHING = 0.9;
// Zooms of angled faces inside the camera preview, like the insets on the engine's own video.
const MAX_ZOOMS = 4;
const ZOOM_REFRESH_MS = 250;
const BOX_EASE_MAX_MS = 250;
// A face is announced as not registered only after a fair look, so a registered person who just
// walked in, or something in the background that resembles a face, doesn't get flagged.
const NOT_REGISTERED_MIN_ATTEMPTS = 3;
const NOT_REGISTERED_MIN_SECONDS = 1.5;
const NOT_REGISTERED_MIN_FACE_WIDTH = 0.08; // of the frame's width
const NOT_REGISTERED_PHOTO_SIZE = 320;
const NOT_REGISTERED_PHOTO_MARGIN = 0.25;
// An announced face shows again only after its box has been gone this many engine frames (about a
// second). Counted in frames so a slow engine or a detector blink doesn't re-announce someone
// who never left.
const NOT_REGISTERED_GONE_FRAMES = 10;
// Exit waits this long at most for the engine to stop before leaving.
const EXIT_RELEASE_TIMEOUT_MS = 8000;
// The TV's scan mode is remembered per device.
const SCAN_MODE_KEY = 'nxpass.tvScanMode';
const SCAN_MODES: EngineScanMode[] = ['qr', 'face', 'auto'];
// So is the face detection mode: wait until people are steady, or detect continuously.
const DETECTION_MODE_KEY = 'nxpass.tvDetectionMode';
const DETECTION_MODES: EngineDetectionMode[] = ['steady', 'continuous'];
// The camera preview's size is remembered per device too; null means the default size.
const CAMERA_WIDTH_KEY = 'nxpass.tvCameraWidth';
const CAMERA_MIN_WIDTH = 120;
const CAMERA_ASPECT = 16 / 9;
const CAMERA_KEY_STEP = 24;
// How a banner fills the screen, remembered per device: cover (no borders, may crop), contain
// (whole image over a blurred copy of itself) or fill (stretched to the screen).
type BannerFit = 'cover' | 'contain' | 'fill';
const BANNER_FIT_KEY = 'nxpass.tvBannerFit';
const BANNER_FITS: BannerFit[] = ['cover', 'contain', 'fill'];
const BANNER_NOTICE_MS = 6000;
// On this device (offline / slow / engine down): how often a still is checked, how long the same
// pass or person is ignored after their result, and how many unmatched looks make a face "unknown".
const CAMERA_IDLE_WAIT_MS = 400;
const LOCAL_UNKNOWN_REPEAT_MS = 10 * 1000;
const LOCAL_CAMERA_REPEAT_MS = 3 * 1000;
const LOCAL_UNKNOWN_FRAMES = 6;

function loadBannerFit(): BannerFit {
  try {
    const v = localStorage.getItem(BANNER_FIT_KEY) as BannerFit | null;
    return v && BANNER_FITS.includes(v) ? v : 'cover';
  } catch {
    return 'cover';
  }
}

function loadCameraWidth(): number | null {
  try {
    const v = Number(localStorage.getItem(CAMERA_WIDTH_KEY));
    return v >= CAMERA_MIN_WIDTH ? v : null;
  } catch {
    return null;
  }
}

// Up to 60% of the screen in either direction, so the preview never covers the spotlight.
function clampCameraWidth(width: number): number {
  const max = Math.min(window.innerWidth * 0.6, window.innerHeight * 0.6 * CAMERA_ASPECT);
  return Math.round(Math.max(CAMERA_MIN_WIDTH, Math.min(width, max)));
}

function loadScanMode(): EngineScanMode {
  try {
    const v = localStorage.getItem(SCAN_MODE_KEY) as EngineScanMode | null;
    return v && SCAN_MODES.includes(v) ? v : 'face';
  } catch {
    return 'face';
  }
}

function loadDetectionMode(): EngineDetectionMode {
  try {
    const v = localStorage.getItem(DETECTION_MODE_KEY) as EngineDetectionMode | null;
    return v && DETECTION_MODES.includes(v) ? v : 'steady';
  } catch {
    return 'steady';
  }
}

// A face box over the camera preview, in percent of the preview.
interface FaceBox {
  id: number;
  left: number;
  top: number;
  width: number;
  height: number;
  status: EngineTrack['status'];
}

function smoothed(previous: number | null, value: number): number {
  return previous === null
    ? value
    : FRAME_STATS_SMOOTHING * previous + (1 - FRAME_STATS_SMOOTHING) * value;
}

// The preview is mirrored like a selfie camera, so the boxes are too; the frames stay unmirrored.
function faceBox(
  id: number,
  status: FaceBox['status'],
  bbox: EngineTrack['bbox'],
  w: number,
  h: number,
): FaceBox {
  const { x1, y1, x2, y2 } = bbox;
  return {
    id,
    left: (1 - x2 / w) * 100,
    top: (y1 / h) * 100,
    width: ((x2 - x1) / w) * 100,
    height: ((y2 - y1) / h) * 100,
    status,
  };
}

function isNotRegistered(track: EngineTrack, frameWidth: number): boolean {
  return (
    track.status === 'unknown' &&
    track.recognition_count >= NOT_REGISTERED_MIN_ATTEMPTS &&
    track.seconds_tracked >= NOT_REGISTERED_MIN_SECONDS &&
    (track.bbox.x2 - track.bbox.x1) / frameWidth >= NOT_REGISTERED_MIN_FACE_WIDTH
  );
}

// The backend's answer, or 'notregistered': a face that matches no registrant, which the TV
// announces on its own.
type TvResult = Omit<CheckInResult, 'status'> & {
  status: CheckInResult['status'] | 'notregistered';
  queued?: boolean; // recorded from the saved bundle; syncs to the server later
  registrationToken?: string;
};

// One person on the TV. Someone recognized is shown as soon as the engine reports them; result is
// null until the backend has recorded (or refused) the check-in.
interface TvItem {
  sequence: number;
  personId?: string;
  name: string;
  photo: string;
  result: TvResult | null;
  checkInImage?: string;
}

interface TvAttendee {
  id: number | string;
  token?: string;
  fullName: string;
  senateNo?: string | null;
  sessionTitle: string | null;
  checkedInAt: string | null;
  confirmed: boolean;
}

/**
 * Door TV for camera check-in. This browser's webcam sends frames to the face engine, which
 * reports who it recognized; each person is checked in through the backend, and the backend's
 * answer is what the TV shows (so only confirmed registrations, inside the event window, are
 * checked in).
 */
@Component({
  selector: 'app-face-tv',
  imports: [MatIconModule, RouterLink],
  templateUrl: './face-tv.html',
  styleUrl: './face-tv.scss',
})
export class FaceTvComponent implements OnInit, OnDestroy {
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private api = inject(ApiService);
  private engine = inject(FaceEngineService);
  private realtime = inject(RealtimeService);
  private tvBanners = inject(TvBannerService);
  private faceFinder = inject(FaceService);
  protected offline = inject(OfflineService);
  protected matcher = inject(CheckInFaceMatcher);
  private modelDownload = inject(ModelAutoDownload);

  readonly eventId = Number(this.route.snapshot.paramMap.get('eventId'));
  readonly cameraStream = signal<MediaStream | null>(null);
  readonly cameraProblem = signal<string | null>(null);
  // Width / height of the camera's picture, so the preview and the boxes line up with it.
  readonly cameraAspect = signal<number | null>(null);
  readonly faceBoxes = signal<FaceBox[]>([]);
  private readonly faceDetected = signal(false);
  private readonly fallbackFaceDetected = signal<boolean | null>(null);
  readonly faceZooms = signal<{ id: number; url: string }[]>([]);
  // Smoothed time from sending a frame to the engine's answer (upload + recognition + download).
  readonly frameRoundTripMs = signal<number | null>(null);
  readonly framesPerSecond = signal(0);
  readonly frameStats = computed(() => {
    const ms = this.frameRoundTripMs();
    return ms === null
      ? 'Connecting to the face engine…'
      : `Recognizing ${this.framesPerSecond().toFixed(1)} frames/s · answers in ${Math.round(ms)} ms`;
  });
  // Each box glides for as long as the next answer takes, so it keeps moving between answers.
  readonly boxEaseMs = computed(() => {
    const fps = this.framesPerSecond();
    return fps > 0 ? Math.min(BOX_EASE_MAX_MS, 1000 / fps) : BOX_EASE_MAX_MS;
  });
  readonly engineOnline = signal(true);
  readonly exiting = signal(false);
  readonly galleryMessage = signal('');
  readonly galleryError = signal(false);

  // The event's own branding (set on the event form): banner image and TV welcome message.
  readonly eventTitle = signal('');
  readonly eventWelcome = signal<string | null>(null);
  readonly eventBanner = signal<string | null>(null);
  // Verify-only mode (stored on the event): the TV identifies people but nobody is checked in.
  readonly verifyOnly = signal(false);

  readonly current = signal<TvItem | null>(null);
  readonly activeArtwork = computed(() =>
    this.cameraOn() ? (this.current()?.checkInImage ?? null) : null,
  );
  readonly artworkOnly = computed(
    () => !!this.activeArtwork() && this.current()?.result?.showOverlay === false,
  );
  readonly attendanceOverlay = computed(() => {
    const result = this.current()?.result;
    if (!this.cameraOn() || !result || result.showOverlay === false) return null;
    const { status } = result;
    return status === 'valid' || status === 'already' || status === 'verified' ? result : null;
  });
  readonly attendanceVisible = computed(
    () => !this.artworkOnly() && (!!this.attendanceOverlay() || this.sideOpen()),
  );
  readonly shown = computed(() => (this.current() ? [this.current()!] : []));
  readonly waiting = signal<TvItem[]>([]);
  readonly queuePreview = computed(() => this.waiting().slice(0, QUEUE_SLOTS));
  // Offline, slow, or the engine not answering: the TV works from the saved bundle on this device
  // (browser ArcFace + QR read here, check-ins queued) and uploads no frames.
  readonly localMode = computed(
    () => this.matcher.localOnly() || this.offline.preferBundle() || !this.engineOnline(),
  );
  // Face check-in needs the event bundle saved in this browser (downloaded on the event page).
  readonly faceUsable = computed(() => !!this.matcher.status()?.usable);
  readonly bundleAt = signal<string | null>(null);
  // Where faces are recognized (label states mapped in CheckInFaceMatcher).
  readonly faceMatcher = computed<FaceMatcherState>(() =>
    !this.faceUsable() || this.deviceFailed() ? 'off' : this.localMode() ? 'device' : 'server',
  );
  private readonly deviceFailed = signal(false);
  private readonly bundle = signal<OfflineBundle | null>(null);
  private confirmer = new MatchConfirmer(STEADY_FRAMES);
  private localRecent = new Map<string, number>();
  private unknownStreak = 0;
  // Toolbar wifi icon: connection to the server (fast / slow / offline).
  readonly net = computed(() =>
    !this.offline.online()
      ? { state: 'offline', icon: 'wifi_off', label: 'Offline' }
      : !this.offline.serverReachable()
        ? {
            state: 'offline',
            icon: 'cloud_off',
            label: 'Server not reachable: checking in on this device',
          }
        : this.offline.speed() === 'slow'
          ? {
              state: 'slow',
              icon: 'network_wifi_1_bar',
              label: 'Slow connection: the server is answering slowly',
            }
          : { state: 'online', icon: 'wifi', label: 'Online' },
  );
  readonly queueOverflow = computed(() => Math.max(0, this.waiting().length - QUEUE_SLOTS));
  readonly displaySeconds = signal(3);
  readonly artworkDisplaySeconds = 3;

  // What the camera checks people in with: QR passes, faces, or both (auto).
  readonly scanMode = signal<EngineScanMode>(loadScanMode());
  readonly scanModes: { value: EngineScanMode; label: string }[] = [
    { value: 'qr', label: 'QR' },
    { value: 'face', label: 'Face' },
    { value: 'auto', label: 'Auto' },
  ];
  readonly idleTitle = computed(
    () =>
      ({
        qr: 'Show your QR pass to the camera',
        face: 'Look at the camera to check in',
        auto: 'Look at the camera or show your QR pass',
      })[this.scanMode()],
  );

  // When faces are identified: once the person stands or moves a little (steady), or right
  // away even while walking quickly (continuous). Only matters when faces are scanned.
  readonly detectionMode = signal<EngineDetectionMode>(loadDetectionMode());
  readonly detectionModes: { value: EngineDetectionMode; label: string; hint: string }[] = [
    {
      value: 'steady',
      label: 'Steady',
      hint: 'Detect once the person stands still or moves a little',
    },
    {
      value: 'continuous',
      label: 'Continuous',
      hint: 'Detect right away, even people walking quickly',
    },
  ];
  readonly idleHint = computed(() =>
    this.scanMode() !== 'qr' && this.detectionMode() === 'steady'
      ? 'Stand still for a moment in front of the camera.'
      : 'Registered participants appear here automatically.',
  );

  // Width of the camera preview in px, set by dragging its corner; null uses the CSS default.
  readonly cameraWidth = signal<number | null>(loadCameraWidth());

  // The attendee sidebar can be closed so the stage takes the full width.
  readonly sideOpen = signal(true);

  // Turning the camera off releases the webcam and leaves the presentation on screen.
  readonly cameraOn = signal(true);
  readonly cameraSwitching = signal(false);
  readonly bannerFit = signal<BannerFit>(loadBannerFit());
  readonly bannerFits: { value: BannerFit; label: string; hint: string }[] = [
    {
      value: 'cover',
      label: 'Fill screen',
      hint: 'Covers the whole screen without borders; edges may be cropped',
    },
    {
      value: 'contain',
      label: 'Fit whole image',
      hint: 'Shows the whole image over a blurred copy of itself',
    },
    {
      value: 'fill',
      label: 'Stretch',
      hint: 'Fills the screen and shows everything, but may distort the image',
    },
  ];
  // Custom TV banner, saved per event in this browser (IndexedDB).
  readonly customBanner = signal<TvBanner | null>(null);
  readonly bannerBusy = signal(false);
  readonly bannerNotice = signal<string | null>(null);
  readonly canEditBanner = computed(
    () => !this.cameraOn() && !this.cameraSwitching() && !this.bannerBusy(),
  );
  private readonly presentationImages = signal<(string | null)[]>([], {
    equal: (a, b) => a.length === b.length && a.every((image, i) => image === b[i]),
  });
  private readonly standbySlides = computed(() => {
    const slides = this.presentationImages().filter((image): image is string => !!image);
    if (slides.length) return slides;
    const banner = this.customBanner()?.image ?? this.eventBanner();
    return banner ? [banner] : [];
  });
  readonly mp4ShowUrl = signal<string | null>(null);
  private readonly mp4Player = viewChild<ElementRef<HTMLVideoElement>>('mp4Player');
  private readonly hasStandbyImages = computed(() => this.standbySlides().length > 0);
  private readonly standbySlide = signal({ index: 0, previous: null as number | null });
  readonly standbyFrames = computed(() => {
    if (this.mp4ShowUrl()) return [];
    const images = this.standbySlides();
    const { index, previous } = this.standbySlide();
    if (!images.length) return [];
    if (previous === null || !images[previous] || !images[index])
      return [
        { index: images[index] ? index : 0, image: images[index] ?? images[0], phase: 'still' },
      ];
    return [
      { index: previous, image: images[previous], phase: 'outgoing' },
      { index, image: images[index], phase: 'incoming' },
    ];
  });
  private readonly usePresenceDetector = computed(
    () =>
      !this.faceUsable() || this.scanMode() === 'qr' || (this.localMode() && this.deviceFailed()),
  );
  // Missing or failed presence readings must not be treated as an empty camera frame.
  private readonly faceAbsent = computed(() =>
    this.usePresenceDetector() ? this.fallbackFaceDetected() === false : !this.faceDetected(),
  );
  private readonly idleDelayElapsed = signal(false);
  private readonly displayClicks = signal(0);
  readonly operatorControlsVisible = signal(false);
  readonly bannerOnly = computed(() => {
    if (!this.cameraOn()) return false;
    if (this.mp4ShowUrl()) {
      // Keep playing while the camera detects and a check-in is pending.
      return !this.current()?.result && !this.operatorControlsVisible();
    }
    return (
      this.hasStandbyImages() &&
      this.idleDelayElapsed() &&
      this.faceAbsent() &&
      !this.current() &&
      this.waiting().length === 0
    );
  });
  readonly standbyVisible = computed(() => !this.cameraOn() || this.bannerOnly());

  private readonly liveAttendees = signal<TvAttendee[] | null>(null);
  private attendanceRefreshChanges: Map<number, TvAttendee | null> | null = null;
  private readonly cachedAttendees = computed(() => {
    const bundle = this.bundle();
    if (!bundle) return [];
    const members = new Map(bundle.members.map((member) => [member.userId, member]));
    const sessions = new Map(bundle.sessions.map((session) => [session.id, session.title]));
    return bundle.registrations.map((reg): TvAttendee => {
      const member = reg.userId == null ? undefined : members.get(reg.userId);
      return {
        id: reg.token,
        token: reg.token.toLowerCase(),
        fullName: member?.fullName ?? reg.guestName ?? 'Guest',
        senateNo: member?.senateNo,
        sessionTitle: reg.sessionId == null ? null : (sessions.get(reg.sessionId) ?? null),
        checkedInAt: reg.checkedInAt,
        confirmed: reg.confirmed,
      };
    });
  });
  private readonly attendeesForDisplay = computed(() => {
    const live = this.liveAttendees();
    const rows = [
      ...(this.bundle() && this.offline.preferBundle()
        ? this.cachedAttendees()
        : (live ?? this.cachedAttendees())),
    ];
    const result = this.attendanceOverlay();
    const active = result ? this.findAttendee(rows, result) : undefined;
    if (active) rows.splice(rows.indexOf(active), 1);
    rows.sort((a, b) => {
      if (a.checkedInAt && b.checkedInAt) return b.checkedInAt.localeCompare(a.checkedInAt);
      if (a.checkedInAt || b.checkedInAt) return a.checkedInAt ? -1 : 1;
      return a.fullName.localeCompare(b.fullName);
    });
    const highlighted =
      result && (active || result.registrationToken || !rows.length)
        ? {
            id: active?.id ?? result.registrationToken ?? 'current-check-in',
            fullName: active?.fullName ?? result.fullName ?? this.current()?.name ?? 'Guest',
            sessionTitle: active?.sessionTitle ?? result.sessionTitle,
            checkedInAt: result.checkedInAt ?? active?.checkedInAt ?? null,
            confirmed: true,
          }
        : null;
    return { rows: highlighted ? [highlighted, ...rows] : rows, highlighted };
  });

  // Put the current registration first, followed by the latest check-ins and then by name.
  readonly attendeeRows = computed(() => {
    const result = this.attendanceOverlay();
    const { rows, highlighted: active } = this.attendeesForDisplay();
    return rows.map((a) => {
      const highlighted = a === active;
      return {
        id: a.id,
        name: a.fullName,
        detail: a.sessionTitle,
        highlighted,
        ...(highlighted && result?.status === 'verified'
          ? { tone: 'muted', label: 'Verified' }
          : a.checkedInAt
            ? { tone: 'good', label: `✓ ${this.formatTime(new Date(a.checkedInAt))}` }
            : a.confirmed
              ? { tone: 'muted', label: 'Not yet' }
              : { tone: 'warn', label: 'Pending' }),
      };
    });
  });
  readonly checkedInCount = computed(
    () => this.attendeesForDisplay().rows.filter((a) => a.checkedInAt).length,
  );

  private readonly defaultCheckInImage = signal<string | null>(null);
  readonly spotlightBackground = computed(() =>
    this.current() ? this.defaultCheckInImage() : null,
  );

  // The check-in result drives the spotlight text and the fallback background colour.
  readonly spotlight = computed(() => {
    const item = this.current();
    if (!item) return null;
    const r = item.result;
    // Nothing is promised until the backend answers.
    if (!r)
      return {
        tone: 'info',
        kicker: null,
        badge: 'Checking…',
        note: null,
        chips: [],
        event: null,
        session: null,
      };
    const at = r.checkedInAt ? `at ${this.formatTime(new Date(r.checkedInAt))}` : null;
    const chips = [r.level, r.senateNo ? `ID No. ${r.senateNo}` : null, r.organization].filter(
      (c): c is string => !!c,
    );
    const details = { chips, event: r.eventTitle, session: r.sessionTitle };
    const none = { chips: [] as string[], event: null, session: null };
    switch (r.status) {
      case 'valid':
        return {
          tone: 'good',
          kicker: r.welcomeMessage || this.eventWelcome() || 'Welcome',
          badge: r.queued ? '✓ Checked in (will sync)' : '✓ Checked in',
          note: at,
          ...details,
        };
      case 'verified':
        return {
          tone: 'info',
          kicker: r.welcomeMessage || this.eventWelcome() || 'Welcome',
          badge: '✓ Recognized — Verify only',
          note: 'Confirmed registration — not checked in.',
          ...details,
        };
      case 'already':
        return {
          tone: 'warn',
          kicker: 'Welcome back',
          badge: 'Already checked in',
          note: at,
          ...details,
        };
      case 'unconfirmed':
        return {
          tone: 'warn',
          kicker: null,
          badge: 'Registration not yet confirmed',
          note: 'Please see the registration desk.',
          ...none,
        };
      case 'notregistered':
        return {
          tone: 'notice',
          kicker: null,
          badge: 'Please see the registration desk',
          // On the saved bundle: "Not in this PC's data (downloaded …) — check at the desk".
          note: r.message || null,
          ...none,
        };
      case 'notstarted':
      case 'ended':
        return {
          tone: 'muted',
          kicker: null,
          badge: r.status === 'ended' ? 'Check-in closed' : 'Check-in not open yet',
          note: r.message,
          ...none,
        };
      default:
        return {
          tone: 'bad',
          kicker: null,
          badge: 'Not checked in',
          note: r.message || 'Please see the registration desk.',
          ...none,
        };
    }
  });

  // Shown in place of the photo when there is none.
  initials(name: string): string {
    return name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0].toUpperCase())
      .join('');
  }

  private sessionId: string | null = null;
  private lastSequence = 0;
  private isPolling = false;
  private timers: ReturnType<typeof setInterval>[] = [];
  private showTimer: ReturnType<typeof setTimeout> | null = null;
  private cameraRetry: ReturnType<typeof setTimeout> | null = null;
  @ViewChild('cameraVideo') private cameraVideo?: ElementRef<HTMLVideoElement>;
  private frameCanvas = document.createElement('canvas');
  // Bumped whenever the camera stops or restarts, which ends the running start / frame loops.
  private cameraRun = 0;
  private nextFrameAt = 0;
  private lastAnswerAt: number | null = null;
  private frameIntervalMs: number | null = null;
  private lastFrameIndex = 0;
  private zoomVersion = 0;
  private lastZoomAt = 0;
  // The engine holds this event's current registrants, so a face that matches none isn't theirs.
  private galleryReady = false;
  private remoteStreamRequested = false;
  private skipEngineBacklog = false;
  // Faces announced as not registered, with the engine frame each was last in view. A face is
  // announced once while its box stays up; once the box has gone, it can be announced again.
  private announcedTracks = new Map<number, number>();
  // Queue entries that aren't engine check-ins count down, so they never clash with its sequence.
  private localSequence = 0;
  private galleryLoading = false;
  private galleryReloadQueued = false;
  private hubWasDown = false;
  private destroyed = false;
  private bannerVersion = 0;
  private bannerNoticeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.matcher.selectEvent(this.eventId);
    effect(() => {
      const video = this.mp4Player()?.nativeElement;
      if (!video) return;
      if (this.standbyVisible()) {
        void video.play().catch((error: unknown) => {
          if (
            this.standbyVisible() &&
            this.mp4Player()?.nativeElement === video &&
            !(error instanceof DOMException && error.name === 'AbortError')
          )
            this.dismissMp4Show();
        });
      } else {
        video.pause();
      }
    });
    effect((onCleanup) => {
      const standby = this.standbyVisible();
      const mp4 = this.mp4ShowUrl();
      const slides = this.standbySlides();
      this.standbySlide.set({ index: 0, previous: null });
      if (!standby || mp4 || slides.length < 2) return;

      let cancelled = false;
      let index = 0;
      let candidate = 0;
      let timer: ReturnType<typeof setTimeout>;
      const schedule = () => {
        timer = setTimeout(async () => {
          candidate = (candidate + 1) % slides.length;
          if (candidate !== index && (await this.prepareSlide(slides[candidate])) && !cancelled) {
            this.standbySlide.set({ index: candidate, previous: index });
            index = candidate;
          }
          if (!cancelled) schedule();
        }, BANNER_SLIDE_MS);
      };
      schedule();
      onCleanup(() => {
        cancelled = true;
        clearTimeout(timer);
      });
    });
    effect((onCleanup) => {
      this.displayClicks();
      this.idleDelayElapsed.set(false);
      if (!this.cameraOn()) return;
      const canHideControls = this.mp4ShowUrl()
        ? this.operatorControlsVisible()
        : this.hasStandbyImages() && this.faceAbsent();
      if (!canHideControls) return;

      const timer = setTimeout(() => {
        this.idleDelayElapsed.set(true);
        this.operatorControlsVisible.set(false);
      }, BANNER_IDLE_MS);
      onCleanup(() => clearTimeout(timer));
    });
    let previous = this.matcher.localOnly();
    effect(() => {
      const local = this.matcher.localOnly();
      if (local === previous) return;
      previous = local;
      untracked(() => {
        this.setFaceBoxes([]);
        this.faceZooms.set([]);
        this.confirmer.reset();
        if (local) void this.stopRemoteStream();
        else {
          this.skipEngineBacklog = true;
          this.loadGallery();
        }
        if (this.cameraOn()) void this.startCamera();
      });
    });
    inject(FaceDataNotices).watch(this.route, inject(DestroyRef));
    this.realtime.attendeesChanged$
      .pipe(
        filter((n) => n.eventId === this.eventId),
        tap((n) => this.applyAttendeeChanges(n.attendees, n.removedIds)),
        debounceTime(GALLERY_CHANGE_DEBOUNCE_MS),
        takeUntilDestroyed(),
      )
      .subscribe(() => void this.refreshBundle());
    this.realtime.faceGalleryChanged$
      .pipe(
        filter((n) => n.eventId === this.eventId),
        debounceTime(GALLERY_CHANGE_DEBOUNCE_MS),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.loadGallery());
    this.realtime.verifyOnlyChanged$
      .pipe(
        filter((n) => n.eventId === this.eventId),
        takeUntilDestroyed(),
      )
      .subscribe((n) => this.verifyOnly.set(n.enabled));
    // Pushes sent while the hub was down are lost — re-sync once it's back.
    effect(() => {
      if (!this.realtime.connected()) this.hubWasDown = true;
      else if (this.hubWasDown) {
        this.hubWasDown = false;
        untracked(() => this.loadGallery());
      }
    });
  }

  ngOnInit(): void {
    void this.startCamera();
    void this.loadBundle();
    this.loadGallery();
    this.loadAttendees();
    this.loadCustomBanner();
    void this.loadMp4Show();
    this.poll();
    this.timers.push(
      setInterval(() => this.poll(), POLL_MS),
      // Engine faces and the saved bundle refresh together (changes only); this also picks up
      // banner / welcome message edits made while the TV is open.
      setInterval(() => this.loadGallery(), GALLERY_SYNC_MS),
      setInterval(() => this.loadAttendees(), ATTENDEES_REFRESH_MS),
      setInterval(() => this.checkServer(), SERVER_CHECK_MS),
    );
    void this.checkServer();
  }

  // The saved copy first (works offline), then brought up to date; the server is asked for the
  // event directly only when nothing is saved.
  private async loadBundle(): Promise<void> {
    this.applyBundle(await this.offline.getBundle(this.eventId).catch(() => null));
    await this.refreshBundle();
    if (!this.bundle()) this.loadEvent();
    // No face engine model on this PC yet, or an older one: download it (cancellable).
    if (await this.modelDownload.run()) await this.refreshBundle();
  }

  private async refreshBundle(): Promise<void> {
    const b = await this.offline.refreshBundle(this.eventId);
    if (this.destroyed) return;
    if (b) this.applyBundle(b);
    const wasUsable = this.faceUsable();
    await this.matcher.refresh(this.eventId);
    if (wasUsable !== this.faceUsable()) this.applyScanMode();
  }

  private applyBundle(b: OfflineBundle | null): void {
    this.bundle.set(b);
    this.bundleAt.set(b?.generatedAt ?? null);
    if (!b) return;
    this.eventTitle.set(b.event.title);
    this.eventWelcome.set(b.event.welcomeMessage);
    this.verifyOnly.set(!!b.event.verifyOnly);
    this.eventBanner.set(b.event.bannerImage);
    this.defaultCheckInImage.set(b.event.defaultCheckInImage ?? null);
    this.presentationImages.set(b.event.presentationImages ?? []);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.dismissMp4Show();
    this.timers.forEach(clearInterval);
    if (this.showTimer) clearTimeout(this.showTimer);
    if (this.cameraRetry) clearTimeout(this.cameraRetry);
    if (this.bannerNoticeTimer) clearTimeout(this.bannerNoticeTimer);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    this.stopLocalCamera();
    void this.stopRemoteStream();
    this.matcher.release();
  }

  // The webcam is released right away, so the scanner can open it as soon as we get there.
  async exit(): Promise<void> {
    if (this.exiting()) return;
    this.exiting.set(true);
    this.stopLocalCamera();
    await this.stopRemoteStream();
    void this.router.navigate(['/scanner', this.eventId]);
  }

  @HostListener('window:pagehide')
  onPageHide(): void {
    if (this.remoteStreamRequested) this.engine.stopStreamOnUnload();
  }

  private async stopRemoteStream(): Promise<void> {
    if (!this.remoteStreamRequested) return;
    this.remoteStreamRequested = false;
    try {
      await firstValueFrom(this.engine.stopStream().pipe(timeout(EXIT_RELEASE_TIMEOUT_MS)));
    } catch {
      /* The engine may already be offline. */
    }
  }

  // The camera runs only while the TV is showing. The scanner page may still be releasing it for
  // a moment, and the engine may be restarting; both are retried by themselves. The webcam opens
  // first, so the preview still shows while the engine is unavailable.
  private async startCamera(): Promise<void> {
    const run = ++this.cameraRun;
    if (!this.cameraStream() && !(await this.openWebcam(run))) return;
    // Runs alongside the engine and takes over whenever the TV is on the saved bundle.
    void this.scanLocally(run);
    void this.watchFacePresence(run);
    if (this.matcher.localOnly()) return;
    this.remoteStreamRequested = true;
    try {
      await firstValueFrom(this.engine.startStream(this.eventId).pipe(timeout(ENGINE_TIMEOUT_MS)));
      if (run !== this.cameraRun) return;
      this.applyScanMode(); // the engine forgets both on restart
      this.applyDetectionMode();
    } catch {
      if (run === this.cameraRun) this.onCameraError();
      return;
    }
    this.lastAnswerAt = null;
    this.frameIntervalMs = null;
    this.lastFrameIndex = 0;
    this.announcedTracks.clear(); // a restarted engine numbers frames and tracks from the start
    for (let i = 0; i < FRAMES_IN_FLIGHT; i++) void this.sendFrames(run);
  }

  // False when the webcam didn't open (a retry is scheduled unless it can't help) or isn't
  // needed any more.
  private async openWebcam(run: number): Promise<boolean> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      });
      if (run !== this.cameraRun) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      this.cameraProblem.set(null);
      this.cameraStream.set(stream);
      return true;
    } catch (err) {
      if (run !== this.cameraRun) return false;
      const failure: CameraFailure = cameraFailure(err);
      this.cameraProblem.set(
        failure === 'other'
          ? 'Could not open the camera. Check that it is connected.'
          : CAMERA_FAILURE_MESSAGES[failure],
      );
      if (failure !== 'insecure') this.onCameraError();
      return false;
    }
  }

  private stopLocalCamera(): void {
    this.cameraRun++;
    this.cameraStream()
      ?.getTracks()
      .forEach((t) => t.stop());
    this.cameraStream.set(null);
    this.fallbackFaceDetected.set(null);
    this.setFaceBoxes([]);
    this.faceZooms.set([]);
    this.announcedTracks.clear();
    this.frameRoundTripMs.set(null);
    this.framesPerSecond.set(0);
  }

  // One of FRAMES_IN_FLIGHT senders: sends the camera's newest picture, waits for the answer, then
  // repeats. On a slow network or engine fewer frames go through, but they are always current and
  // never pile up (the engine only ever works on the newest one it has).
  private async sendFrames(run: number): Promise<void> {
    while (run === this.cameraRun) {
      await this.waitForFrameTurn();
      if (run !== this.cameraRun) return;
      // On the saved bundle no frames are uploaded (they're what slow venue internet chokes on).
      if (this.localMode()) {
        await new Promise((resolve) => setTimeout(resolve, CAMERA_IDLE_WAIT_MS));
        continue;
      }
      const startedAt = performance.now();
      try {
        const frame = await this.grabFrame();
        if (frame && run === this.cameraRun && !this.matcher.localOnly()) {
          const snapshot = await firstValueFrom(
            this.engine.sendFrame(frame).pipe(timeout(FRAME_TIMEOUT_MS)),
          );
          if (run !== this.cameraRun) return;
          if (this.localMode()) continue;
          this.onFrameAnswered(snapshot, performance.now() - startedAt);
        }
      } catch {
        // The engine restarted or the network dropped: start it again once it's reachable.
        if (run === this.cameraRun && this.localMode()) continue;
        if (run === this.cameraRun) {
          this.setFaceBoxes([]);
          this.faceZooms.set([]);
          this.onCameraError();
        }
        return;
      }
    }
  }

  private async watchFacePresence(run: number): Promise<void> {
    let delay = CAMERA_IDLE_WAIT_MS;
    while (run === this.cameraRun) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (run !== this.cameraRun) return;

      const video = this.cameraVideo?.nativeElement;
      if (
        !this.usePresenceDetector() ||
        this.mp4ShowUrl() ||
        !this.hasStandbyImages() ||
        !video?.videoWidth ||
        video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
      ) {
        this.fallbackFaceDetected.set(null);
        delay = CAMERA_IDLE_WAIT_MS;
        continue;
      }

      let detected: boolean | null;
      try {
        detected = await this.faceFinder.hasFace(video);
      } catch {
        detected = null;
      }
      if (run !== this.cameraRun) return;
      if (this.usePresenceDetector()) this.fallbackFaceDetected.set(detected);
      delay = detected === null ? CAMERA_RETRY_MS : CAMERA_IDLE_WAIT_MS;
    }
  }

  /**
   * The TV on this device: while offline, slow or without the engine, QR passes are read here and
   * faces recognized with ArcFace on the saved face data (only once the bundle is saved); each
   * check-in goes through record() like the engine's.
   */
  private async scanLocally(run: number): Promise<void> {
    while (run === this.cameraRun && !this.destroyed) {
      await new Promise((resolve) =>
        setTimeout(resolve, this.localMode() ? this.matcher.localWaitMs() : CAMERA_IDLE_WAIT_MS),
      );
      if (run !== this.cameraRun || !this.localMode() || !this.cameraOn()) continue;
      try {
        if (!this.drawFrame()) continue;
        if (run !== this.cameraRun || !this.localMode()) continue;
        this.faceZooms.set([]);
        const mode = this.scanMode();
        if (mode !== 'face') {
          const qr = await readQr(this.frameCanvas);
          if (run !== this.cameraRun || !this.localMode() || mode !== this.scanMode()) continue;
          if (qr) {
            this.setFaceBoxes([]);
            const token = qr.trim().replace(/^REG:/i, '');
            this.addLocal(`q${token}`, 'QR pass');
            continue; // a QR pass takes priority, as on the engine
          }
        }
        if (mode !== 'qr' && this.faceUsable() && !this.deviceFailed())
          await this.recognizeLocally(run);
        else this.setFaceBoxes([]);
      } catch {
        /* a bad frame: try the next one */
      }
    }
  }

  private async recognizeLocally(run: number): Promise<void> {
    const { width, height } = this.frameCanvas;
    const active = () =>
      run === this.cameraRun && this.localMode() && this.scanMode() !== 'qr' && this.faceUsable();
    const overlay = ([x1, y1, x2, y2]: Box, index: number, status: FaceBox['status']) =>
      faceBox(index, status, { x1, y1, x2, y2 }, width, height);
    let faces;
    try {
      faces = await this.matcher.recognizeOnDevice(this.eventId, this.frameCanvas, (boxes) => {
        if (active())
          this.setFaceBoxes(boxes.map((box, index) => overlay(box, index, 'identifying')));
      });
    } catch {
      if (!active()) return;
      this.setFaceBoxes([]);
      this.deviceFailed.set(true); // "Face check-in off — use QR"
      return;
    }
    if (!active()) return;
    this.setFaceBoxes(
      faces.map(({ bbox, hit }, index) => overlay(bbox, index, hit ? 'matched' : 'unknown')),
    );
    const r = faces[0];
    if (!r) {
      this.confirmer.reset(); // the face left: it may be confirmed again next time
      this.unknownStreak = 0;
      return;
    }
    const steady = this.detectionMode() === 'steady';
    const id = this.confirmer.push({
      personId: r.hit?.personId ?? null,
      bbox: r.bbox,
      timeMs: performance.now(),
    });
    if (id) {
      this.unknownStreak = 0;
      this.addLocal(id, r.hit!.name);
    } else if (!r.hit && ++this.unknownStreak >= (steady ? LOCAL_UNKNOWN_FRAMES : STEADY_FRAMES)) {
      this.unknownStreak = 0;
      if (this.recentlyHandled('unknown', LOCAL_UNKNOWN_REPEAT_MS)) return;
      const hint = await this.offline.staleHintFor(this.eventId);
      this.waiting.update((list) => [
        ...list,
        {
          sequence: --this.localSequence,
          name: 'Not Registered For This Event',
          photo: this.frameCanvas.toDataURL('image/jpeg', 0.8),
          result: {
            ...this.errorResult('Not Registered For This Event', hint ?? ''),
            status: 'notregistered',
          },
        },
      ]);
      this.showNext();
    }
  }

  private recentlyHandled(key: string, repeatMs: number): boolean {
    const now = Date.now();
    if ((this.localRecent.get(key) ?? 0) > now) return true;
    this.localRecent.set(key, now + repeatMs);
    return false;
  }

  private addLocal(personId: string, name: string): void {
    if (this.recentlyHandled(personId, LOCAL_CAMERA_REPEAT_MS)) return;
    const checkIn: EngineCheckIn = {
      sequence: --this.localSequence,
      person: { person_id: personId, name, photo_url: '' },
      similarity: 0,
      checked_in_at: Date.now() / 1000,
    };
    if (!this.enqueueCheckIns([checkIn]).length) return;
    this.showNext();
    void this.record(checkIn).then(() => this.loadAttendees());
  }

  // Spaces the senders' frames at least FRAME_MIN_INTERVAL_MS apart.
  private async waitForFrameTurn(): Promise<void> {
    const now = performance.now();
    const turn = Math.max(now, this.nextFrameAt);
    this.nextFrameAt = turn + FRAME_MIN_INTERVAL_MS;
    if (turn > now) await new Promise((resolve) => setTimeout(resolve, turn - now));
  }

  // Null until the video has a picture.
  private drawFrame(): boolean {
    const video = this.cameraVideo?.nativeElement;
    if (!video || !video.videoWidth) return false;
    const canvas = this.frameCanvas;
    canvas.width = Math.min(FRAME_WIDTH, video.videoWidth);
    canvas.height = Math.round((video.videoHeight * canvas.width) / video.videoWidth);
    const context = canvas.getContext('2d')!;
    context.imageSmoothingQuality = 'high';
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return true;
  }

  private grabFrame(): Promise<Blob | null> {
    if (!this.drawFrame()) return Promise.resolve(null);
    return new Promise((resolve) =>
      this.frameCanvas.toBlob(resolve, 'image/jpeg', FRAME_JPEG_QUALITY),
    );
  }

  private onFrameAnswered(snapshot: EngineSnapshot, roundTripMs: number): void {
    // With two frames on their way, an older answer can arrive after a newer one.
    if (snapshot.frame_index < this.lastFrameIndex) return;
    const processed = snapshot.frame_index - this.lastFrameIndex;
    this.lastFrameIndex = snapshot.frame_index;
    this.announceNotRegistered(snapshot);
    // Once a face has been announced as not registered, it stops being marked on the preview.
    const marked = snapshot.tracks.filter(
      (track) => !(track.status === 'unknown' && this.announcedTracks.has(track.track_id)),
    );
    this.setFaceBoxes(
      marked.map((track) =>
        faceBox(
          track.track_id,
          track.status,
          track.bbox,
          snapshot.frame_width,
          snapshot.frame_height,
        ),
      ),
      snapshot.tracks.length > 0,
    );
    this.frameRoundTripMs.update((previous) => smoothed(previous, roundTripMs));
    // Two answers can report the same processed frame when the engine skipped an older one.
    const now = performance.now();
    if (now - this.lastZoomAt >= ZOOM_REFRESH_MS) {
      this.lastZoomAt = now;
      this.zoomVersion++;
    }
    this.faceZooms.set(
      marked
        .filter((track) => track.head_pose.is_angled)
        .slice(0, MAX_ZOOMS)
        .map((track) => ({
          id: track.track_id,
          url: this.engine.zoomUrl(track, this.zoomVersion),
        })),
    );
    if (processed > 0) {
      if (this.lastAnswerAt !== null) {
        // Smooth the time per frame, not the rate: answers arrive in bursts, which inflate a rate.
        this.frameIntervalMs = smoothed(
          this.frameIntervalMs,
          (now - this.lastAnswerAt) / processed,
        );
        this.framesPerSecond.set(1000 / this.frameIntervalMs);
      }
      this.lastAnswerAt = now;
    }
  }

  // A registrant with no photo isn't in the gallery either, so they show as not registered too.
  private announceNotRegistered(snapshot: EngineSnapshot): void {
    // Forget faces that have gone first, so one coming back in this frame counts as new.
    for (const [trackId, lastSeenFrame] of this.announcedTracks) {
      if (snapshot.frame_index - lastSeenFrame >= NOT_REGISTERED_GONE_FRAMES)
        this.announcedTracks.delete(trackId);
    }
    for (const track of snapshot.tracks) {
      if (this.announcedTracks.has(track.track_id))
        this.announcedTracks.set(track.track_id, snapshot.frame_index);
    }
    if (!this.galleryReady) return;
    const fresh = snapshot.tracks.filter(
      (track) =>
        !this.announcedTracks.has(track.track_id) && isNotRegistered(track, snapshot.frame_width),
    );
    if (!fresh.length) return;
    for (const track of fresh) {
      this.announcedTracks.set(track.track_id, snapshot.frame_index);
      this.waiting.update((list) => [
        ...list,
        {
          sequence: --this.localSequence,
          name: 'Not Registered For This Event',
          photo: this.faceCrop(track),
          result: {
            ...this.errorResult('Not Registered For This Event', ''),
            status: 'notregistered',
          },
        },
      ]);
    }
    this.showNext();
  }

  // The face as the last frame sent shows it; this picture stays in the browser.
  private faceCrop(track: EngineTrack): string {
    const { x1, y1, x2, y2 } = track.bbox;
    const side = Math.max(x2 - x1, y2 - y1) * (1 + 2 * NOT_REGISTERED_PHOTO_MARGIN);
    const crop = document.createElement('canvas');
    crop.width = crop.height = NOT_REGISTERED_PHOTO_SIZE;
    crop
      .getContext('2d')!
      .drawImage(
        this.frameCanvas,
        (x1 + x2 - side) / 2,
        (y1 + y2 - side) / 2,
        side,
        side,
        0,
        0,
        NOT_REGISTERED_PHOTO_SIZE,
        NOT_REGISTERED_PHOTO_SIZE,
      );
    return crop.toDataURL('image/jpeg', FRAME_JPEG_QUALITY);
  }

  onCameraMetadata(video: HTMLVideoElement): void {
    if (video.videoWidth && video.videoHeight)
      this.cameraAspect.set(video.videoWidth / video.videoHeight);
  }

  setScanMode(mode: EngineScanMode): void {
    if (mode === this.scanMode()) return;
    this.scanMode.set(mode);
    this.setFaceBoxes([]);
    try {
      localStorage.setItem(SCAN_MODE_KEY, mode);
    } catch {
      /* storage unavailable — keep the in-memory choice */
    }
    this.applyScanMode();
  }

  // Faces only once the event bundle is saved in this browser (mandatory); QR always works.
  private applyScanMode(): void {
    const mode = this.faceUsable() ? this.scanMode() : 'qr';
    if (this.matcher.localOnly()) return;
    this.engine.setScanMode(mode).subscribe({ error: () => {} });
  }

  setDetectionMode(mode: EngineDetectionMode): void {
    if (mode === this.detectionMode()) return;
    this.detectionMode.set(mode);
    try {
      localStorage.setItem(DETECTION_MODE_KEY, mode);
    } catch {
      /* storage unavailable — keep the in-memory choice */
    }
    this.applyDetectionMode();
  }

  private applyDetectionMode(): void {
    if (this.matcher.localOnly()) return;
    this.engine.setDetectionMode(this.detectionMode()).subscribe({ error: () => {} });
  }

  loadGallery(): void {
    // The saved bundle follows the same pushes (OfflineService runs one refresh at a time).
    void this.refreshBundle();
    if (this.matcher.localOnly()) return;
    // One reload at a time; a change that comes in mid-reload gets one more pass afterwards.
    if (this.galleryLoading) {
      this.galleryReloadQueued = true;
      return;
    }
    this.galleryLoading = true;
    this.galleryReady = false;
    this.engine.loadGallery(this.eventId).subscribe({
      complete: () => this.onGalleryLoaded(),
      next: () => {
        this.galleryError.set(false);
        this.galleryReady = true;
      },
      error: (err) => {
        this.galleryError.set(true);
        this.galleryMessage.set(
          err?.error?.detail ?? 'Could not load registered faces from the face engine.',
        );
        this.onGalleryLoaded();
      },
    });
  }

  private onGalleryLoaded(): void {
    this.galleryLoading = false;
    if (this.galleryReloadQueued) {
      this.galleryReloadQueued = false;
      this.loadGallery();
    }
  }

  private async loadDefaultCheckInImage(file: string): Promise<void> {
    const image = await this.offline.presentationImage(file).catch(() => null);
    if (!this.destroyed && !this.bundle()) this.defaultCheckInImage.set(image);
  }

  private loadEvent(): void {
    this.api.getEvent(this.eventId).subscribe({
      next: async (e) => {
        this.eventTitle.set(e.title);
        this.eventWelcome.set(e.welcomeMessage);
        this.verifyOnly.set(e.verifyOnly);
        this.eventBanner.set(e.bannerImage);
        if (e.defaultCheckInImageFile) void this.loadDefaultCheckInImage(e.defaultCheckInImageFile);
        const images: string[] = [];
        try {
          for (const file of e.presentationFiles ?? [])
            images.push(await this.offline.presentationImage(file));
          if (!this.destroyed && !this.bundle()) this.presentationImages.set(images);
        } catch {
          // Keep the event banner visible if the presentation files cannot be loaded.
        }
      },
      error: () => {},
    });
  }

  loadAttendees(): void {
    // Keep pushes that arrive while this snapshot is in flight.
    const changes = new Map<number, TvAttendee | null>();
    this.attendanceRefreshChanges = changes;
    this.api.attendance(this.eventId).subscribe({
      next: (list) => {
        if (this.attendanceRefreshChanges !== changes) return;
        this.liveAttendees.set(this.mergeAttendees(list.map(this.toTvAttendee), changes));
        this.attendanceRefreshChanges = null;
      },
      error: () => {
        if (this.attendanceRefreshChanges === changes) this.attendanceRefreshChanges = null;
      },
    });
  }

  private toTvAttendee(a: AttendeeDto): TvAttendee {
    return {
      id: a.registrationId,
      token: a.token?.toLowerCase(),
      fullName: a.fullName,
      senateNo: a.senateNo,
      sessionTitle: a.sessionTitle,
      checkedInAt: a.checkedInAt,
      confirmed: !!a.confirmedAt,
    };
  }

  private applyAttendeeChanges(attendees: AttendeeDto[], removedIds: number[]): void {
    const changes = new Map<number, TvAttendee | null>();
    for (const a of attendees) changes.set(a.registrationId, this.toTvAttendee(a));
    for (const id of removedIds) changes.set(id, null);
    for (const [id, row] of changes) this.attendanceRefreshChanges?.set(id, row);
    this.liveAttendees.update((list) => this.mergeAttendees(list ?? [], changes));
  }

  private mergeAttendees(
    rows: TvAttendee[],
    changes: Map<number, TvAttendee | null>,
  ): TvAttendee[] {
    const merged = new Map(rows.map((row) => [row.id, row]));
    for (const [id, row] of changes) {
      if (row) merged.set(id, row);
      else merged.delete(id);
    }
    return [...merged.values()];
  }

  private findAttendee(rows: TvAttendee[], result: TvResult): TvAttendee | undefined {
    if (result.registrationToken) return rows.find((row) => row.token === result.registrationToken);
    const matches = rows.filter(
      (row) =>
        row.fullName === result.fullName &&
        row.sessionTitle === result.sessionTitle &&
        (!result.senateNo || row.senateNo === result.senateNo),
    );
    if (matches.length === 1) return matches[0];
    if (!result.checkedInAt) return undefined;
    const checkedIn = matches.filter((row) => row.checkedInAt === result.checkedInAt);
    return checkedIn.length === 1 ? checkedIn[0] : undefined;
  }

  @HostListener('document:keydown', ['$event'])
  onKey(event: KeyboardEvent): void {
    if ((event.key === 'f' || event.key === 'F') && !event.ctrlKey && !event.metaKey)
      this.toggleFullscreen();
  }

  toggleFullscreen(): void {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else {
      // Going fullscreen gives the stage the whole screen; "Attendees" brings the list back.
      this.sideOpen.set(false);
      document.documentElement.requestFullscreen().catch(() => {});
    }
  }

  // The preview sits in the bottom-left corner, so dragging the handle up or right grows it.
  startCameraResize(event: PointerEvent): void {
    event.preventDefault();
    const handle = event.currentTarget as HTMLElement;
    const preview = handle.parentElement!;
    const startWidth = preview.getBoundingClientRect().width;
    const { clientX: startX, clientY: startY } = event;
    handle.setPointerCapture(event.pointerId);

    const move = (e: PointerEvent) => {
      const dx = e.clientX - startX;
      const dy = (startY - e.clientY) * CAMERA_ASPECT;
      this.cameraWidth.set(clampCameraWidth(startWidth + (Math.abs(dx) > Math.abs(dy) ? dx : dy)));
    };
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      this.saveCameraWidth();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }

  onCameraResizeKey(event: KeyboardEvent): void {
    const steps: Record<string, number> = {
      ArrowUp: 1,
      ArrowRight: 1,
      ArrowDown: -1,
      ArrowLeft: -1,
    };
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    const preview = (event.currentTarget as HTMLElement).parentElement!;
    this.cameraWidth.set(
      clampCameraWidth(preview.getBoundingClientRect().width + step * CAMERA_KEY_STEP),
    );
    this.saveCameraWidth();
  }

  resetCameraSize(): void {
    this.cameraWidth.set(null);
    this.saveCameraWidth();
  }

  private saveCameraWidth(): void {
    const width = this.cameraWidth();
    try {
      if (width === null) localStorage.removeItem(CAMERA_WIDTH_KEY);
      else localStorage.setItem(CAMERA_WIDTH_KEY, String(width));
    } catch {
      /* storage unavailable — keep the in-memory size */
    }
  }

  private onCameraError(): void {
    if (this.cameraRetry || !this.cameraOn() || this.destroyed) return;
    // Start again too (a no-op if it's running): the engine may have restarted, or the camera
    // was released by another app.
    this.cameraRetry = setTimeout(() => {
      this.cameraRetry = null;
      if (this.cameraOn()) void this.startCamera();
    }, CAMERA_RETRY_MS);
  }

  private async prepareSlide(source: string): Promise<boolean> {
    const image = new Image();
    image.src = source;
    try {
      await image.decode();
      return true;
    } catch {
      return false;
    }
  }

  revealDisplay(): void {
    this.idleDelayElapsed.set(false);
    this.operatorControlsVisible.set(true);
    this.displayClicks.update((clicks) => clicks + 1);
  }

  private setFaceBoxes(boxes: FaceBox[], detected = boxes.length > 0): void {
    this.faceBoxes.set(boxes);
    this.faceDetected.set(detected);
  }

  // ---- Camera on / off ----

  async setCamera(on: boolean): Promise<void> {
    if (this.cameraSwitching() || on === this.cameraOn()) return;
    this.cameraSwitching.set(true);
    try {
      if (on) {
        this.cameraOn.set(true);
        void this.startCamera();
      } else {
        this.cameraOn.set(false);
        this.clearShown();
        if (this.cameraRetry) {
          clearTimeout(this.cameraRetry);
          this.cameraRetry = null;
        }
        this.stopLocalCamera();
        this.cameraProblem.set(null);
        await this.stopRemoteStream();
      }
    } catch {
      /* engine offline or slow — it has no stream to show either way */
    } finally {
      this.cameraSwitching.set(false);
    }
  }

  // Drops the current and queued welcome screens.
  private clearShown(): void {
    if (this.showTimer) clearTimeout(this.showTimer);
    this.showTimer = null;
    this.current.set(null);
    this.waiting.set([]);
  }

  // ---- Banner display ----

  setBannerFit(fit: BannerFit): void {
    this.bannerFit.set(fit);
    try {
      localStorage.setItem(BANNER_FIT_KEY, fit);
    } catch {
      /* storage unavailable — keep the in-memory choice */
    }
  }

  private async loadMp4Show(): Promise<void> {
    const show = await this.tvBanners.loadMp4(this.eventId).catch(() => null);
    if (show && !this.destroyed) this.mp4ShowUrl.set(URL.createObjectURL(show.video));
  }

  dismissMp4Show(): void {
    const url = this.mp4ShowUrl();
    if (url) {
      this.mp4ShowUrl.set(null);
      URL.revokeObjectURL(url);
    }
  }

  private async loadCustomBanner(): Promise<void> {
    const version = this.bannerVersion;
    try {
      const saved = await this.tvBanners.load(this.eventId);
      if (!this.destroyed && version === this.bannerVersion) this.customBanner.set(saved);
    } catch {
      /* no saved banner, or storage unavailable — the event banner is used */
    }
  }

  // PNG / JPEG / WebP up to 10 MB; only while the camera is off.
  async uploadBanner(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file || !this.canEditBanner()) return;
    const version = ++this.bannerVersion;
    this.bannerBusy.set(true);
    try {
      const banner = await this.tvBanners.prepare(file, this.eventId);
      if (this.destroyed || version !== this.bannerVersion || this.cameraOn()) return;
      this.customBanner.set(banner);
      try {
        await this.tvBanners.save(banner);
      } catch {
        this.showBannerNotice(
          'Banner shown for this session only — browser storage is unavailable.',
        );
      }
    } catch (error) {
      if (version === this.bannerVersion)
        this.showBannerNotice(
          error instanceof Error ? error.message : 'Could not read the banner image.',
        );
    } finally {
      this.bannerBusy.set(false);
    }
  }

  async removeBanner(): Promise<void> {
    if (!this.canEditBanner() || !this.customBanner()) return;
    ++this.bannerVersion;
    this.bannerBusy.set(true);
    try {
      await this.tvBanners.remove(this.eventId);
      this.customBanner.set(null);
    } catch {
      this.showBannerNotice('Could not remove the saved banner. Please try again.');
    } finally {
      this.bannerBusy.set(false);
    }
  }

  private showBannerNotice(message: string): void {
    this.bannerNotice.set(message);
    if (this.bannerNoticeTimer) clearTimeout(this.bannerNoticeTimer);
    this.bannerNoticeTimer = setTimeout(() => {
      this.bannerNoticeTimer = null;
      this.bannerNotice.set(null);
    }, BANNER_NOTICE_MS);
  }

  // The wifi icon's measurement: the backend's attendance totals every 5 s, like the scanner.
  // No answer (refused, down, timed out) = "Server not reachable".
  private serverCheckBusy = false;
  private async checkServer(): Promise<void> {
    if (this.serverCheckBusy || !this.offline.online()) return;
    this.serverCheckBusy = true;
    const started = performance.now();
    try {
      await firstValueFrom(
        this.api.attendanceSummary(this.eventId).pipe(timeout(SERVER_CHECK_TIMEOUT_MS)),
      );
      this.offline.recordResponseTime(performance.now() - started);
    } catch {
      this.offline.recordResponseTime(SERVER_CHECK_TIMEOUT_MS, true);
    } finally {
      this.serverCheckBusy = false;
    }
  }

  private async poll(): Promise<void> {
    if (this.matcher.localOnly() || this.isPolling) return;
    this.isPolling = true;
    try {
      // The engine's poll says only whether the engine answers; the wifi icon follows the
      // backend (checkServer).
      const data = await firstValueFrom(
        this.engine.checkIns(this.lastSequence).pipe(timeout(ENGINE_TIMEOUT_MS)),
      );
      if (this.matcher.localOnly() || this.destroyed) return;
      this.engineOnline.set(true);
      const isFirstLoad = this.sessionId === null;
      if (data.session_id !== this.sessionId) {
        // The engine started a new session: sequence numbers restarted.
        this.sessionId = data.session_id;
        this.lastSequence = 0;
        this.waiting.set([]);
        if (!isFirstLoad) {
          // A restarted engine has no gallery until it's told which event to load.
          this.loadGallery();
          this.isPolling = false;
          await this.poll();
          return;
        }
      }
      this.displaySeconds.set(data.display_seconds);
      this.lastSequence = data.last_sequence;
      const replayAfter = Date.now() / 1000 - REPLAY_RECENT_SECONDS;
      const fresh =
        this.cameraOn() && !this.skipEngineBacklog
          ? data.check_ins.filter((c) => !isFirstLoad || c.checked_in_at >= replayAfter)
          : [];
      this.skipEngineBacklog = false;
      // People join the queue right away, in the order they were recognized; the backend's answers
      // fill in as they arrive, without holding up the next poll.
      const queued = this.enqueueCheckIns(fresh);
      if (queued.length) {
        void Promise.all(queued.map((c) => this.record(c))).then(() => this.loadAttendees());
      }
      this.showNext();
    } catch {
      this.engineOnline.set(false); // engine restarting: keep the screen and retry
    } finally {
      this.isPolling = false;
    }
  }

  private enqueueCheckIns(checkIns: EngineCheckIn[]): EngineCheckIn[] {
    if (!checkIns.length) return [];
    const waiting = new Set(this.waiting().map((item) => item.personId));
    const current = this.current();
    if (current?.personId && !current.result) waiting.add(current.personId);
    const queued = checkIns.filter(({ person }) => {
      const id = person.person_id;
      if (waiting.has(id)) return false;
      waiting.add(id);
      return true;
    });
    if (queued.length)
      this.waiting.update((list) => [...list, ...queued.map((c) => this.toItem(c))]);
    return queued;
  }

  // Recognition supplies identity only. Wait for the API's chosen display photo for every mode;
  // the face capture used for recognition is never shown.
  private toItem(checkIn: EngineCheckIn): TvItem {
    const { person } = checkIn;
    const isQr = person.person_id.startsWith('q');
    return {
      sequence: checkIn.sequence,
      personId: person.person_id,
      name: person.name || (isQr ? 'QR pass' : 'Guest'),
      photo: '',
      result: null,
    };
  }

  /** Record the check-in in the backend; its answer decides what the TV shows. */
  private async record(checkIn: EngineCheckIn): Promise<void> {
    const { person } = checkIn;
    let result: TvResult;
    // Offline or slow with a bundle saved: record it here and queue it (no double queueing: the
    // bundle already marks someone checked in here).
    const local = !!this.bundle() && this.offline.preferBundle();
    try {
      if (local) throw new Error('use the bundle');
      const started = performance.now();
      const reply = await firstValueFrom(
        this.checkInRequest(person.person_id).pipe(timeout(CHECK_IN_TIMEOUT_MS)),
      );
      result = { ...reply, registrationToken: this.registrationToken(person.person_id, reply) };
      this.offline.recordResponseTime(performance.now() - started);
    } catch {
      result =
        (await this.localCheckIn(person.person_id)) ??
        this.errorResult(
          person.name,
          'Could not record this check-in. Please see the registration desk.',
        );
    }
    const checkInImage = await this.resolveCheckInImage(result);
    if (this.destroyed) return;
    const answered = (item: TvItem): TvItem =>
      item.sequence === checkIn.sequence
        ? {
            ...item,
            result,
            name: result.fullName || item.name,
            photo: item.photo || result.photoUrl || '',
            checkInImage,
          }
        : item;
    this.waiting.update((list) => list.map(answered));
    const current = this.current();
    if (current?.sequence === checkIn.sequence) {
      this.current.set(answered(current));
      this.startDisplayTimer();
    }
  }

  private async resolveCheckInImage(result: TvResult): Promise<string | undefined> {
    const file = result.checkInImageFile;
    const status = result.status;
    if (!file || (status !== 'valid' && status !== 'already' && status !== 'verified')) return;

    let image = this.bundle()?.checkInImages?.[file];
    if (!image && !this.offline.preferBundle()) {
      image = await this.offline
        .presentationImage(file, CHECK_IN_ARTWORK_TIMEOUT_MS)
        .catch(() => undefined);
    }
    return image && (await this.prepareSlide(image)) ? image : undefined;
  }

  // The check-in from the saved bundle, queued for sync; null when nothing is saved.
  private async localCheckIn(personId: string): Promise<TvResult | null> {
    const bundle = this.bundle();
    if (!bundle) return null;
    let token = personId.slice(1);
    if (personId.startsWith('u')) {
      const found = this.offline.resolveFaceToken(bundle, Number(token));
      if (!found) return null;
      token = found;
    }
    try {
      const r = await this.offline.localCheckIn(this.eventId, token, { verify: this.verifyOnly() });
      const updated = await this.offline.getBundle(this.eventId);
      if (updated) this.bundle.set(updated);
      return {
        ...r,
        queued: r.status === 'valid',
        registrationToken: this.passToken(token),
      };
    } catch {
      return null;
    }
  }

  private checkInRequest(personId: string) {
    if (personId.startsWith('u'))
      return this.api.checkInUser(this.eventId, Number(personId.slice(1)));
    // "g{token}": a guest registration's face; "q{token}": a QR pass the camera read.
    return this.api.checkIn(personId.slice(1), { eventId: this.eventId });
  }

  private passToken(token: string): string {
    return token.trim().replace(/^REG:/i, '').toLowerCase();
  }

  private registrationToken(personId: string, result: TvResult): string | undefined {
    if (!personId.startsWith('u')) return this.passToken(personId.slice(1));
    const bundle = this.bundle();
    if (!bundle) return undefined;
    const userId = Number(personId.slice(1));
    const sessions = new Map(bundle.sessions.map((session) => [session.id, session.title]));
    const matches = bundle.registrations.filter(
      (reg) =>
        reg.userId === userId &&
        (reg.sessionId == null ? null : sessions.get(reg.sessionId)) === result.sessionTitle,
    );
    return matches.length === 1 ? this.passToken(matches[0].token) : undefined;
  }

  private showNext(): void {
    if (this.current()) return;
    const [next, ...rest] = this.waiting();
    if (!next) return;
    this.waiting.set(rest);
    this.current.set(next);
    if (next.result) this.startDisplayTimer();
  }

  // Runs from the backend's answer, so everyone's status gets its full time on screen.
  private startDisplayTimer(): void {
    const seconds =
      this.activeArtwork() && !this.artworkOnly()
        ? this.artworkDisplaySeconds
        : this.displaySeconds();
    this.showTimer = setTimeout(() => {
      this.showTimer = null;
      this.current.set(null);
      this.showNext();
    }, seconds * 1000);
  }

  private errorResult(name: string, message: string): CheckInResult {
    return {
      status: 'error',
      fullName: name,
      eventTitle: null,
      checkedInAt: null,
      message,
      level: null,
      senateNo: null,
      organization: null,
      welcomeMessage: null,
      photoUrl: null,
      sessionTitle: null,
    };
  }

  // "5 min ago", "2 h ago": how old the saved event data is.
  formatAge(iso: string): string {
    const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    return `${Math.round(minutes / 60)} h ago`;
  }

  private formatTime(date: Date): string {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
}
