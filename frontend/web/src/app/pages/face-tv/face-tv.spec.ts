import { ElementRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { NEVER, Subject, of } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { CheckInFaceMatcher } from '../../core/checkin-face-matcher.service';
import { FaceDataNotices } from '../../core/face-data-notices';
import { FaceService } from '../../core/face.service';
import { EngineCheckIn, FaceEngineService } from '../../core/face-engine.service';
import { AttendeeDto, AttendeesChangedNotice, OfflineBundle } from '../../core/models';
import { OfflineService } from '../../core/offline.service';
import { RealtimeService } from '../../core/realtime.service';
import { TvBannerService } from '../../core/tv-banner.service';
import { ModelAutoDownload } from '../../shared/model-download';
import { FaceTvComponent } from './face-tv';

describe('Face TV check-in', () => {
  const recognizeOnDevice = vi.fn();
  const hasFace = vi.fn();
  const faceUsable = signal(true);
  const checkIn = vi.fn();
  const attendance = vi.fn();
  const localCheckIn = vi.fn();
  const preferBundle = signal(false);
  const localOnly = signal(true);
  let tv: FaceTvComponent;
  let attendeesChanged: Subject<AttendeesChangedNotice>;
  beforeEach(() => {
    recognizeOnDevice.mockReset();
    hasFace.mockReset();
    faceUsable.set(true);
    checkIn.mockReset().mockReturnValue(of({ status: 'valid' }));
    attendance.mockReset().mockReturnValue(of([]));
    attendeesChanged = new Subject<AttendeesChangedNotice>();
    localCheckIn.mockReset().mockResolvedValue({ status: 'valid' });
    preferBundle.set(false);
    localOnly.set(true);
    TestBed.configureTestingModule({
      providers: [
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => '1' } } } },
        { provide: Router, useValue: {} },
        { provide: ApiService, useValue: { checkIn, attendance } },
        { provide: FaceEngineService, useValue: {} },
        {
          provide: OfflineService,
          useValue: {
            online: () => false,
            preferBundle,
            localCheckIn,
            getBundle: vi.fn().mockResolvedValue(null),
            recordResponseTime: vi.fn(),
          },
        },
        { provide: TvBannerService, useValue: {} },
        { provide: ModelAutoDownload, useValue: {} },
        { provide: FaceDataNotices, useValue: { watch() {} } },
        { provide: FaceService, useValue: { hasFace } },
        {
          provide: RealtimeService,
          useValue: {
            connected: () => false,
            attendeesChanged$: attendeesChanged,
            verifyOnlyChanged$: NEVER,
            faceGalleryChanged$: NEVER,
          },
        },
        {
          provide: CheckInFaceMatcher,
          useValue: {
            release() {},
            selectEvent() {},
            localOnly,
            status: () => ({ usable: faceUsable() }),
            recognizeOnDevice,
          },
        },
      ],
    });
    tv = TestBed.runInInjectionContext(() => new FaceTvComponent());
    tv.scanMode.set('face');
    tv['frameCanvas'].width = 400;
    tv['frameCanvas'].height = 200;
  });

  it('draws mirrored boxes for all local detections and clears them on an empty frame', async () => {
    recognizeOnDevice
      .mockResolvedValueOnce([
        { bbox: [40, 20, 120, 100], hit: { personId: 'u1', name: 'Member' } },
        { bbox: [200, 20, 240, 60], hit: null },
      ])
      .mockResolvedValueOnce([]);
    await tv['recognizeLocally'](0);
    expect(tv.faceBoxes()[0]).toMatchObject({
      left: 70,
      top: 10,
      width: 20,
      height: 40,
      status: 'matched',
    });
    expect(tv.faceBoxes()[1].status).toBe('unknown');
    await tv['recognizeLocally'](0);
    expect(tv.faceBoxes()).toEqual([]);
  });

  it('shows the banner after three seconds with no face and reveals the view on click', () => {
    vi.useFakeTimers();
    try {
      TestBed.tick();
      vi.advanceTimersByTime(3000);
      expect(tv.bannerOnly()).toBe(false);

      tv.eventBanner.set('data:image/png;base64,banner');
      tv['setFaceBoxes']([], true);
      TestBed.tick();
      vi.advanceTimersByTime(3000);
      expect(tv.bannerOnly()).toBe(false);

      tv['setFaceBoxes']([]);
      TestBed.tick();
      vi.advanceTimersByTime(2999);
      expect(tv.bannerOnly()).toBe(false);
      vi.advanceTimersByTime(1);
      expect(tv.bannerOnly()).toBe(true);
      expect(tv.cameraOn()).toBe(true);

      tv.revealDisplay();
      TestBed.tick();
      expect(tv.bannerOnly()).toBe(false);
      expect(tv.operatorControlsVisible()).toBe(true);
      vi.advanceTimersByTime(3000);
      expect(tv.bannerOnly()).toBe(true);
      expect(tv.operatorControlsVisible()).toBe(false);

      tv['setFaceBoxes']([], true);
      expect(tv.bannerOnly()).toBe(false);
      TestBed.tick();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the camera window and attendees mounted across standby and check-in artwork', async () => {
    vi.useFakeTimers();
    const skipInit = vi.spyOn(FaceTvComponent.prototype, 'ngOnInit').mockImplementation(() => {});
    const fixture = TestBed.createComponent(FaceTvComponent);
    try {
      const display = fixture.componentInstance;
      display.scanMode.set('qr');
      display.eventBanner.set('data:image/png;base64,banner');
      display['liveAttendees'].set([
        {
          id: 'guest-pass',
          token: 'guest-pass',
          fullName: 'Guest',
          sessionTitle: null,
          checkedInAt: null,
          confirmed: true,
        },
      ]);
      fixture.detectChanges();
      const root: HTMLElement = fixture.nativeElement;
      const preview = root.querySelector('.camera-preview');
      const feed = preview?.querySelector('video');
      const attendees = root.querySelector('.attendees');
      expect(feed).toBeTruthy();
      expect(attendees?.textContent).toContain('Guest');

      display['fallbackFaceDetected'].set(false);
      fixture.detectChanges();
      vi.advanceTimersByTime(3000);
      fixture.detectChanges();
      expect(root.querySelector('.standby:not([hidden])')).toBeTruthy();
      expect(root.querySelector('.camera-preview video')).toBe(feed);
      expect(root.querySelector('.attendees')).toBe(attendees);
      expect(root.querySelector<HTMLElement>('.layout')?.inert).not.toBe(true);

      display.current.set({
        sequence: 1,
        name: 'Guest',
        photo: '',
        checkInImage: 'data:image/png;base64,award',
        result: { ...display['errorResult']('Guest', ''), status: 'valid', showOverlay: false },
      });
      fixture.detectChanges();
      expect(root.querySelector('.participant-artwork.artwork-only')).toBeTruthy();
      expect(root.querySelector('.camera-preview video')).toBe(feed);
      expect(root.querySelector('.attendees')).toBe(attendees);

      await display.setCamera(false);
      fixture.detectChanges();
      expect(root.querySelector('.camera-preview')).toBe(preview);
      expect(preview?.querySelector('.camera-off')?.textContent).toBe('Camera off');
      expect(root.querySelector('.attendees')).toBe(attendees);
    } finally {
      fixture.destroy();
      skipInit.mockRestore();
      vi.useRealTimers();
    }
  });

  it('reveals the TV view for a detected face without an event face bundle', async () => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    Object.defineProperties(video, {
      videoWidth: { value: 640 },
      readyState: { value: HTMLMediaElement.HAVE_CURRENT_DATA },
    });
    tv['cameraVideo'] = new ElementRef(video);
    tv.eventBanner.set('data:image/png;base64,banner');
    faceUsable.set(false);
    hasFace.mockResolvedValue(false);
    const run = tv['watchFacePresence'](0);
    try {
      TestBed.tick();
      expect(tv.bannerOnly()).toBe(false);
      await vi.advanceTimersByTimeAsync(400);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(3000);
      expect(tv.bannerOnly()).toBe(true);

      hasFace.mockResolvedValueOnce(true);
      await vi.advanceTimersByTimeAsync(400);
      expect(tv.bannerOnly()).toBe(false);
      expect(recognizeOnDevice).not.toHaveBeenCalled();
      expect(checkIn).not.toHaveBeenCalled();

      hasFace.mockRejectedValue(new Error('Detector unavailable'));
      await vi.advanceTimersByTimeAsync(400);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(3000);
      expect(tv.bannerOnly()).toBe(false);
    } finally {
      tv['cameraRun']++;
      await vi.advanceTimersByTimeAsync(3000);
      await run;
      vi.useRealTimers();
    }
  });

  it('uses the event background for every check-in result and leaves it out of standby', () => {
    const theme = 'data:image/png;base64,theme';
    tv['defaultCheckInImage'].set(theme);
    expect(tv.spotlightBackground()).toBeNull();

    const results = [
      [null, 'Checking…'],
      ['valid', '✓ Checked in'],
      ['already', 'Already checked in'],
      ['verified', '✓ Recognized — Verify only'],
      ['notregistered', 'Please see the registration desk'],
      ['invalid', 'Not checked in'],
      ['unconfirmed', 'Registration not yet confirmed'],
      ['notstarted', 'Check-in not open yet'],
      ['ended', 'Check-in closed'],
      ['error', 'Not checked in'],
    ] as const;
    for (const [status, badge] of results) {
      const result = status ? { ...tv['errorResult']('Participant', ''), status } : null;
      tv.current.set({ sequence: 1, name: 'Participant', photo: '', result });
      expect(tv.spotlightBackground()).toBe(theme);
      expect(tv.spotlight()?.badge).toBe(badge);
    }

    tv.current.set({
      sequence: 2,
      name: 'Participant',
      photo: '',
      result: { ...tv['errorResult']('Participant', ''), status: 'valid', queued: true },
    });
    expect(tv.spotlightBackground()).toBe(theme);
    expect(tv.spotlight()?.badge).toBe('✓ Checked in (will sync)');
    tv.current.set(null);
    expect(tv.spotlightBackground()).toBeNull();
  });

  it('uses a cached assignment only for an accepted check-in and falls back if it cannot decode', async () => {
    const image = 'data:image/png;base64,award';
    const result = {
      ...tv['errorResult']('Participant', ''),
      status: 'valid',
      checkInImageFile: 'award.png',
      showOverlay: false,
    } as const;
    tv['bundle'].set({ checkInImages: { 'award.png': image } } as unknown as OfflineBundle);
    const decode = vi
      .spyOn(tv as unknown as { prepareSlide(source: string): Promise<boolean> }, 'prepareSlide')
      .mockResolvedValue(true);

    expect(await tv['resolveCheckInImage'](result)).toBe(image);
    expect(await tv['resolveCheckInImage']({ ...result, status: 'invalid' })).toBeUndefined();
    decode.mockResolvedValue(false);
    expect(await tv['resolveCheckInImage'](result)).toBeUndefined();
  });

  it('highlights the checked-in registration by token while the artwork shows for three seconds', () => {
    vi.useFakeTimers();
    try {
      tv.displaySeconds.set(8);
      tv['liveAttendees'].set(
        ['first', 'second'].map((token) => ({
          id: token,
          token,
          fullName: 'Same Name',
          sessionTitle: null,
          checkedInAt: null,
          confirmed: true,
        })),
      );
      tv.current.set({
        sequence: 1,
        name: 'Same Name',
        photo: '',
        checkInImage: 'data:image/png;base64,award',
        result: {
          ...tv['errorResult']('Same Name', ''),
          status: 'valid',
          checkedInAt: '2026-12-05T01:00:00Z',
          registrationToken: 'second',
        },
      });
      tv['startDisplayTimer']();

      expect(tv.attendeeRows().map(({ id, highlighted }) => [id, highlighted])).toEqual([
        ['second', true],
        ['first', false],
      ]);
      expect(tv.checkedInCount()).toBe(1);
      vi.advanceTimersByTime(2999);
      expect(tv.activeArtwork()).toBeTruthy();
      vi.advanceTimersByTime(1);
      expect(tv.activeArtwork()).toBeNull();
      expect(tv.attendeeRows().some((row) => row.highlighted)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps artwork-only mode and uses the regular spotlight if the artwork is missing', () => {
    const result = {
      ...tv['errorResult']('Guest', ''),
      status: 'valid',
      registrationToken: 'guest-pass',
      showOverlay: false,
    } as const;
    const theme = 'data:image/png;base64,theme';
    tv['defaultCheckInImage'].set(theme);
    tv.current.set({
      sequence: 1,
      name: 'Guest',
      photo: '',
      checkInImage: 'data:image/png;base64,award',
      result,
    });
    expect(tv.artworkOnly()).toBe(true);

    tv.current.update((item) => ({ ...item!, checkInImage: undefined }));
    expect(tv.artworkOnly()).toBe(false);
    expect(tv.spotlightBackground()).toBe(theme);
    expect(tv.spotlight()?.badge).toBe('✓ Checked in');
    expect(tv.attendanceOverlay()).toBeNull();

    tv.current.update((item) => ({ ...item!, result: { ...result, showOverlay: true } }));
    expect(tv.activeArtwork()).toBeNull();
    expect(tv.attendeeRows()[0]).toMatchObject({ name: 'Guest', highlighted: true });
  });

  it('uses the pushed check-in timestamp to distinguish attendees with the same name', () => {
    vi.useFakeTimers();
    try {
      const checkedInAt = '2026-12-05T01:00:00Z';
      const attendee = (registrationId: number, at: string | null): AttendeeDto =>
        ({
          registrationId,
          fullName: 'Same Name',
          sessionTitle: null,
          checkedInAt: at,
          confirmedAt: checkedInAt,
        }) as AttendeeDto;
      const loading = new Subject<AttendeeDto[]>();
      attendance.mockReturnValue(loading);
      tv.loadAttendees();
      tv.current.set({
        sequence: 1,
        name: 'Same Name',
        photo: '',
        result: { ...tv['errorResult']('Same Name', ''), status: 'valid', checkedInAt },
      });

      attendeesChanged.next({ eventId: 1, attendees: [attendee(2, checkedInAt)], removedIds: [] });
      expect(tv.attendeeRows()[0]).toMatchObject({ id: 2, highlighted: true });
      loading.next([attendee(1, null), attendee(2, null)]);
      expect(tv.attendeeRows().map(({ id, highlighted }) => [id, highlighted])).toEqual([
        [2, true],
        [1, false],
      ]);
      expect(tv.checkedInCount()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the result colour available when the event has no check-in background', () => {
    const result = { ...tv['errorResult']('Participant', ''), status: 'notregistered' } as const;
    tv.current.set({ sequence: 1, name: 'Participant', photo: '', result });
    expect(tv.spotlightBackground()).toBeNull();
    expect(tv.spotlight()?.tone).toBe('notice');
  });

  it('plays the MP4 between check-in results and keeps the slideshow as its fallback', async () => {
    vi.useFakeTimers();
    try {
      tv['presentationImages'].set(['data:slide']);
      tv.customBanner.set({ eventId: 1, image: 'data:custom', name: 'Custom' });
      tv.mp4ShowUrl.set('blob:local-event-video');
      TestBed.tick();
      expect(tv.standbyVisible()).toBe(true);
      expect(tv.standbyFrames()).toEqual([]);

      tv['setFaceBoxes']([], true);
      const pending = { sequence: 1, name: 'Participant', photo: '', result: null };
      tv.current.set(pending);
      expect(tv.standbyVisible()).toBe(true);

      const result = { ...tv['errorResult']('Participant', ''), status: 'valid' } as const;
      tv.current.set({ ...pending, result });
      tv['startDisplayTimer']();
      expect(tv.standbyVisible()).toBe(false);
      await vi.advanceTimersByTimeAsync(tv.displaySeconds() * 1000);
      expect(tv.standbyVisible()).toBe(true);

      tv.revealDisplay();
      TestBed.tick();
      expect(tv.standbyVisible()).toBe(false);
      await vi.advanceTimersByTimeAsync(3000);
      expect(tv.standbyVisible()).toBe(true);

      tv.dismissMp4Show();
      expect(tv.standbyFrames().map((frame) => frame.image)).toEqual(['data:slide']);
      expect(tv.standbyVisible()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the standby banner only when there are no presentation slides', async () => {
    vi.useFakeTimers();
    try {
      const load = vi.spyOn(
        tv as unknown as { prepareSlide(source: string): Promise<boolean> },
        'prepareSlide',
      );
      load.mockResolvedValue(true);
      tv.eventBanner.set('data:cover');
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(5000);
      expect(tv.standbyFrames().map((frame) => frame.image)).toEqual(['data:cover']);
      expect(load).not.toHaveBeenCalled();

      tv['applyBundle']({
        event: {
          title: 'Event',
          bannerImage: 'data:cover',
          presentationImages: ['data:first', 'data:second'],
          tvBannerTransition: 'Slide',
        },
      } as OfflineBundle);
      tv.cameraOn.set(false);
      TestBed.tick();
      expect(tv.standbyFrames()[0].image).toBe('data:first');
      expect(tv.eventBanner()).toBe('data:cover');
      await vi.advanceTimersByTimeAsync(4999);
      expect(load).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(tv.standbyFrames().map(({ image, phase }) => [image, phase])).toEqual([
        ['data:first', 'outgoing'],
        ['data:second', 'incoming'],
      ]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(tv.standbyFrames().at(-1)?.image).toBe('data:first');

      tv.customBanner.set({ eventId: 1, image: 'data:custom', name: 'Custom' });
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(5000);
      expect(tv.standbyFrames().at(-1)?.image).toBe('data:second');
      tv['presentationImages'].set([]);
      expect(tv.standbyFrames().map((frame) => frame.image)).toEqual(['data:custom']);
      tv.customBanner.set(null);
      expect(tv.standbyFrames().map((frame) => frame.image)).toEqual(['data:cover']);
      tv['presentationImages'].set(['data:first', 'data:second']);
      tv.cameraOn.set(true);
      tv['setFaceBoxes']([], true);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(5000);
      expect(tv.standbyFrames().map((frame) => frame.image)).toEqual(['data:first']);

      tv['setFaceBoxes']([]);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(3000);
      expect(tv.bannerOnly()).toBe(true);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(5000);
      expect(tv.standbyFrames().at(-1)).toEqual({
        index: 1,
        image: 'data:second',
        phase: 'incoming',
      });
      tv.revealDisplay();
      TestBed.tick();
      expect(tv.standbyFrames()[0].image).toBe('data:first');
      expect(tv.eventBanner()).toBe('data:cover');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows detection before identity is ready without confirming a check-in', async () => {
    const bbox = [40, 20, 120, 100];
    let finish!: () => void;
    const confirm = vi.spyOn(tv['confirmer'], 'push');
    recognizeOnDevice.mockImplementationOnce((_id, _frame, preview) => {
      preview([bbox]);
      return new Promise((resolve) => {
        finish = () => resolve([{ bbox, hit: { personId: 'u1', name: 'Member' } }]);
      });
    });
    const pending = tv['recognizeLocally'](0);
    expect(tv.faceBoxes()[0]).toMatchObject({ left: 70, status: 'identifying' });
    expect(confirm).not.toHaveBeenCalled();
    finish();
    await pending;
    expect(tv.faceBoxes()[0].status).toBe('matched');
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('checks in through the bundle while slow and returns to the API when fast', async () => {
    const scan = (token: string): EngineCheckIn => ({
      sequence: 1,
      person: { person_id: 'q' + token, name: 'Guest', photo_url: '' },
      similarity: 0,
      checked_in_at: 0,
    });
    localOnly.set(false);
    preferBundle.set(true);
    const saved = { registrations: [] } as unknown as OfflineBundle;
    tv['bundle'].set(saved);
    expect(tv.faceMatcher()).toBe('device');
    await tv['record'](scan('offline-pass'));
    expect(localCheckIn).toHaveBeenCalledWith(1, 'offline-pass', expect.anything());
    expect(checkIn).not.toHaveBeenCalled();

    tv['bundle'].set(null);
    await tv['record'](scan('no-bundle-pass'));
    expect(checkIn).toHaveBeenCalledWith('no-bundle-pass', { eventId: 1 });

    tv['bundle'].set(saved);
    preferBundle.set(false);
    expect(tv.faceMatcher()).toBe('server');
    await tv['record'](scan('fast-pass'));
    expect(checkIn).toHaveBeenCalledWith('fast-pass', { eventId: 1 });
    expect(localCheckIn).toHaveBeenCalledTimes(1);
  });

  it.each(['face', 'QR'])(
    'shows the same visible %s again after three seconds on the bundle',
    async (mode) => {
      vi.useFakeTimers();
      try {
        preferBundle.set(true);
        tv['bundle'].set({ registrations: [] } as unknown as OfflineBundle);
        vi.spyOn(
          tv as unknown as { loadAttendees(): Promise<void> },
          'loadAttendees',
        ).mockResolvedValue();
        const checkedInAt = '2026-12-02T09:00:00Z';
        localCheckIn
          .mockResolvedValueOnce({ status: 'valid', checkedInAt })
          .mockResolvedValueOnce({ status: 'already', checkedInAt });
        recognizeOnDevice.mockResolvedValue([
          { bbox: [40, 20, 120, 100], hit: { personId: 'gpass', name: 'Guest' } },
        ]);
        const readPass = async () => {
          if (mode === 'QR') {
            tv['addLocal']('qpass', 'QR pass');
            return;
          }
          for (let frame = 0; frame < 3; frame++) await tv['recognizeLocally'](0);
        };
        await readPass();
        await vi.advanceTimersByTimeAsync(0);
        expect(localCheckIn).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(2999);
        await readPass();
        expect(localCheckIn).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(1);
        await readPass();
        await vi.advanceTimersByTimeAsync(0);
        expect(localCheckIn).toHaveBeenCalledTimes(2);
        expect(tv.current()?.result).toMatchObject({ status: 'already', checkedInAt });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each(['u', 'q'])('keeps one waiting result per %s identifier', (prefix) => {
    const sighting = (sequence: number, personId: string): EngineCheckIn => ({
      sequence,
      person: { person_id: personId, name: 'Guest', photo_url: '' },
      similarity: 1,
      checked_in_at: 0,
    });
    const first = sighting(1, prefix + '1');
    const repeat = sighting(2, prefix + '1');
    const next = sighting(3, prefix + '2');
    expect(tv['enqueueCheckIns']([first, repeat, next])).toEqual([first, next]);
    expect(tv.waiting().map((item) => item.sequence)).toEqual([1, 3]);
  });

  it('ignores a local result arriving after switching to QR mode', async () => {
    recognizeOnDevice.mockResolvedValue([{ bbox: [40, 20, 120, 100], hit: null }]);
    const result = tv['recognizeLocally'](0);
    tv.scanMode.set('qr');
    await result;
    expect(tv.faceBoxes()).toEqual([]);
  });
});
