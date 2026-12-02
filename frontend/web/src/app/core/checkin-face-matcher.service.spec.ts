import { TestBed } from '@angular/core/testing';
import { BrowserArcFaceService } from './arcface/browser-arcface.service';
import { CheckInFaceMatcher } from './checkin-face-matcher.service';
import { FaceEngineService } from './face-engine.service';
import { OfflineFaceService } from './offline-face.service';
import { OfflineService } from './offline.service';

describe('Use local bundle', () => {
  const recognize = vi.fn();
  const analyze = vi.fn();
  const offline = { online: () => true, serverReachable: () => true, speed: () => 'fast' };
  let matcher: CheckInFaceMatcher;
  beforeEach(async () => {
    vi.resetAllMocks();
    localStorage.clear();
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({}));
    TestBed.configureTestingModule({
      providers: [
        { provide: FaceEngineService, useValue: { recognize } },
        {
          provide: BrowserArcFaceService,
          useValue: { init: async () => {}, setGallery: vi.fn(), analyze },
        },
        { provide: OfflineService, useValue: offline },
        {
          provide: OfflineFaceService,
          useValue: {
            status: async () => ({ usable: true }),
            savedTemplates: async () => ({ downloadedAt: 'now', people: [] }),
          },
        },
      ],
    });
    matcher = TestBed.inject(CheckInFaceMatcher);
    matcher.selectEvent(7);
    await matcher.refresh(7);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('recognizes locally on a fast connection, even when device inference fails', async () => {
    matcher.setLocalOnly(true);
    const frame = document.createElement('canvas');
    analyze.mockResolvedValueOnce([]);
    expect((await matcher.recognize(7, frame)).path).toBe('device');
    analyze.mockRejectedValueOnce(new Error('device unavailable'));
    expect((await matcher.recognize(7, frame)).path).toBe('off');
    expect(recognize).not.toHaveBeenCalled();
    expect(offline.online()).toBe(true);
  });

  it('defaults to 400 ms, bounds local waits, and restores the wait for each event', () => {
    expect(matcher.localWaitMs()).toBe(400);
    matcher.setLocalWaitMs(50);
    expect(matcher.localWaitMs()).toBe(100);
    matcher.setLocalWaitMs(225);
    matcher.selectEvent(8);
    expect(matcher.localWaitMs()).toBe(400);
    matcher.setLocalWaitMs(999);
    expect(matcher.localWaitMs()).toBe(400);
    matcher.selectEvent(7);
    expect(matcher.localWaitMs()).toBe(225);
    localStorage.setItem('scanner-local-wait-ms:7', '175');
    window.dispatchEvent(new StorageEvent('storage', { key: 'scanner-local-wait-ms:7' }));
    expect(matcher.localWaitMs()).toBe(175);
  });

  it('remembers the choice for this event and restores automatic routing when switched off', () => {
    matcher.setLocalOnly(true);
    matcher.selectEvent(8);
    expect(matcher.localOnly()).toBe(false);
    matcher.selectEvent(7);
    expect(matcher.localOnly()).toBe(true);
    matcher.setLocalOnly(false);
    expect(matcher.state()).toBe('server');
  });
});
