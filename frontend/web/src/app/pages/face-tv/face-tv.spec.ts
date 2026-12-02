import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { NEVER, of } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { CheckInFaceMatcher } from '../../core/checkin-face-matcher.service';
import { FaceDataNotices } from '../../core/face-data-notices';
import { EngineCheckIn, FaceEngineService } from '../../core/face-engine.service';
import { OfflineBundle } from '../../core/models';
import { OfflineService } from '../../core/offline.service';
import { RealtimeService } from '../../core/realtime.service';
import { TvBannerService } from '../../core/tv-banner.service';
import { ModelAutoDownload } from '../../shared/model-download';
import { FaceTvComponent } from './face-tv';

describe('Face TV check-in', () => {
  const recognizeOnDevice = vi.fn();
  const checkIn = vi.fn();
  const localCheckIn = vi.fn();
  const preferBundle = signal(false);
  const localOnly = signal(true);
  let tv: FaceTvComponent;
  beforeEach(() => {
    recognizeOnDevice.mockReset();
    checkIn.mockReset().mockReturnValue(of({ status: 'valid' }));
    localCheckIn.mockReset().mockResolvedValue({ status: 'valid' });
    preferBundle.set(false);
    localOnly.set(true);
    TestBed.configureTestingModule({
      providers: [
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => '1' } } } },
        { provide: Router, useValue: {} },
        { provide: ApiService, useValue: { checkIn } },
        { provide: FaceEngineService, useValue: {} },
        {
          provide: OfflineService,
          useValue: {
            preferBundle,
            localCheckIn,
            getBundle: vi.fn().mockResolvedValue(null),
            recordResponseTime: vi.fn(),
          },
        },
        { provide: TvBannerService, useValue: {} },
        { provide: ModelAutoDownload, useValue: {} },
        { provide: FaceDataNotices, useValue: { watch() {} } },
        {
          provide: RealtimeService,
          useValue: {
            connected: () => false,
            attendeesChanged$: NEVER,
            verifyOnlyChanged$: NEVER,
            faceGalleryChanged$: NEVER,
          },
        },
        {
          provide: CheckInFaceMatcher,
          useValue: {
            selectEvent() {},
            localOnly,
            status: () => ({ usable: true }),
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
    tv['bundle'] = saved;
    expect(tv.faceMatcher()).toBe('device');
    await tv['record'](scan('offline-pass'));
    expect(localCheckIn).toHaveBeenCalledWith(1, 'offline-pass', expect.anything());
    expect(checkIn).not.toHaveBeenCalled();

    tv['bundle'] = null;
    await tv['record'](scan('no-bundle-pass'));
    expect(checkIn).toHaveBeenCalledWith('no-bundle-pass');

    tv['bundle'] = saved;
    preferBundle.set(false);
    expect(tv.faceMatcher()).toBe('server');
    await tv['record'](scan('fast-pass'));
    expect(checkIn).toHaveBeenCalledWith('fast-pass');
    expect(localCheckIn).toHaveBeenCalledTimes(1);
  });

  it('shows the same visible face again after three seconds on the bundle', async () => {
    vi.useFakeTimers();
    try {
      preferBundle.set(true);
      tv['bundle'] = { registrations: [] } as unknown as OfflineBundle;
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
      for (let frame = 0; frame < 3; frame++) await tv['recognizeLocally'](0);
      await vi.advanceTimersByTimeAsync(0);
      expect(localCheckIn).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(2999);
      await tv['recognizeLocally'](0);
      expect(localCheckIn).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      await tv['recognizeLocally'](0);
      await vi.advanceTimersByTimeAsync(0);
      expect(localCheckIn).toHaveBeenCalledTimes(2);
      expect(tv.current()?.result).toMatchObject({ status: 'already', checkedInAt });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps one waiting face result per person and still admits the next person', () => {
    const sighting = (sequence: number, personId: string): EngineCheckIn => ({
      sequence,
      person: { person_id: personId, name: 'Guest', photo_url: '' },
      similarity: 1,
      checked_in_at: 0,
    });
    const first = sighting(1, 'u1');
    const repeat = sighting(2, 'u1');
    const next = sighting(3, 'u2');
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
