import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { NEVER } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { CheckInFaceMatcher } from '../../core/checkin-face-matcher.service';
import { FaceDataNotices } from '../../core/face-data-notices';
import { FaceEngineService } from '../../core/face-engine.service';
import { OfflineService } from '../../core/offline.service';
import { RealtimeService } from '../../core/realtime.service';
import { TvBannerService } from '../../core/tv-banner.service';
import { ModelAutoDownload } from '../../shared/model-download';
import { FaceTvComponent } from './face-tv';

describe('local TV face boxes', () => {
  const recognizeOnDevice = vi.fn();
  let tv: FaceTvComponent;
  beforeEach(() => {
    recognizeOnDevice.mockReset();
    TestBed.configureTestingModule({
      providers: [
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => '1' } } } },
        { provide: Router, useValue: {} },
        { provide: ApiService, useValue: {} },
        { provide: FaceEngineService, useValue: {} },
        { provide: OfflineService, useValue: {} },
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
            localOnly: () => true,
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

  it('ignores a local result arriving after switching to QR mode', async () => {
    recognizeOnDevice.mockResolvedValue([{ bbox: [40, 20, 120, 100], hit: null }]);
    const result = tv['recognizeLocally'](0);
    tv.scanMode.set('qr');
    await result;
    expect(tv.faceBoxes()).toEqual([]);
  });
});
