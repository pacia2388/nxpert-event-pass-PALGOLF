import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { NEVER } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { BeepService } from '../../core/beep.service';
import { CheckInFaceMatcher } from '../../core/checkin-face-matcher.service';
import { FaceDataNotices } from '../../core/face-data-notices';
import { OfflineService } from '../../core/offline.service';
import { RealtimeService } from '../../core/realtime.service';
import { ScannerComponent } from './scanner';

describe('scanner face input', () => {
  const recognize = vi.fn();
  const matched = {
    face: true,
    hit: { personId: 'u7', name: 'Guest', similarity: 0.9 },
    path: 'server',
  };
  let scanner: ScannerComponent;
  let video: HTMLVideoElement;

  beforeEach(() => {
    recognize.mockReset();
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiService, useValue: {} },
        { provide: ActivatedRoute, useValue: {} },
        { provide: FaceDataNotices, useValue: { watch() {} } },
        { provide: MatDialog, useValue: {} },
        { provide: BeepService, useValue: { beep() {} } },
        { provide: CheckInFaceMatcher, useValue: { recognize } },
        { provide: OfflineService, useValue: { online: () => false, pending: () => 0 } },
        {
          provide: RealtimeService,
          useValue: {
            connected: () => false,
            attendeesChanged$: NEVER,
            verifyOnlyChanged$: NEVER,
            faceGalleryChanged$: NEVER,
          },
        },
      ],
    });
    scanner = TestBed.runInInjectionContext(() => new ScannerComponent());
    scanner.eventId = 5;
    scanner.faceReady.set(true);
    video = document.createElement('video');
    Object.defineProperty(video, 'readyState', { value: 4 });
    vi.spyOn(
      scanner as unknown as { faceSourceVideo(): HTMLVideoElement },
      'faceSourceVideo',
    ).mockReturnValue(video);
  });

  for (const mode of ['auto', 'face'] as const) {
    it(`shows the first detection in ${mode} and waits for repeat matches before check-in`, async () => {
      scanner.mode.set(mode);
      const checkIn = vi
        .spyOn(scanner as unknown as { checkInFace(): Promise<void> }, 'checkInFace')
        .mockResolvedValue();
      recognize.mockResolvedValue(matched);
      await scanner['detectFace']();
      expect(recognize).toHaveBeenCalledWith(5, video);
      expect(scanner.faceHint()).toContain('Face detected');
      recognize.mockResolvedValueOnce({ face: false, hit: null, path: 'server' });
      await scanner['detectFace']();
      await scanner['detectFace']();
      if (mode === 'auto') await scanner['detectFace']();
      expect(checkIn).not.toHaveBeenCalled();
      await scanner['detectFace']();
      expect(checkIn).toHaveBeenCalledTimes(1);
    });
  }

  it('ignores a recognition result that arrives after a QR scan wins', async () => {
    scanner.mode.set('auto');
    let finish!: (r: typeof matched) => void;
    recognize.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const pending = scanner['detectFace']();
    scanner['accept'](['q:pass']);
    finish(matched);
    await pending;
    expect(scanner.faceHint()).toBe('Watching for faces…');
    expect(scanner['faceCandidate']).toBeNull();
  });
});
