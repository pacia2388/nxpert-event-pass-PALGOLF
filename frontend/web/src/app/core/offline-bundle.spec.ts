import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { throwError } from 'rxjs';
import { ApiService } from './api.service';
import { OfflineService } from './offline.service';
import { OfflineFaceService } from './offline-face.service';
import { FaceDataNotices } from './face-data-notices';
import { applyPhotos, mergeBundle, missingPhotoKeys, parseEventDataFile } from './offline-bundle';
import { mergeFaceData } from './offline-face.service';
import { OfflineBundle, OfflineFaceData, OfflineReg } from './models';

const reg = (token: string, extra: Partial<OfflineReg> = {}): OfflineReg => ({
  token,
  userId: null,
  guestName: token,
  sessionId: null,
  confirmed: true,
  checkedInAt: null,
  ...extra,
});

const bundle = (over: Partial<OfflineBundle> = {}): OfflineBundle => ({
  event: {
    id: 1,
    title: 'Open',
    publicSlug: 'open',
    welcomeMessage: null,
    startsAt: '2026-12-01T08:00:00',
    endsAt: '2026-12-01T17:00:00',
    venue: 'Club',
    status: 'Published',
    isPublicLinkEnabled: true,
    bannerImage: null,
  },
  sessions: [],
  members: [],
  registrations: [],
  formFields: [],
  generatedAt: '2026-12-01T01:00:00Z',
  ...over,
});

describe('local bundle refresh', () => {
  it('replaces changed rows, keeps the rest, and drops removed tokens', () => {
    const saved = bundle({
      registrations: [
        reg('a'),
        reg('b'),
        reg('c', { photoVersion: '1', displayPicture: 'data:a' }),
      ],
    });
    const answer = bundle({
      since: saved.generatedAt,
      generatedAt: '2026-12-01T02:00:00Z',
      registrations: [reg('b', { checkedInAt: '2026-12-01T09:00:00' })],
      tokens: ['b', 'c', 'd'],
    });
    answer.registrations.push(reg('d'));

    const merged = mergeBundle(saved, answer);

    expect(merged.registrations.map((r) => r.token).sort()).toEqual(['b', 'c', 'd']);
    expect(merged.registrations.find((r) => r.token === 'b')!.checkedInAt).toBe(
      '2026-12-01T09:00:00',
    );
    expect(merged.registrations.find((r) => r.token === 'c')!.displayPicture).toBe('data:a');
    expect(merged.generatedAt).toBe('2026-12-01T02:00:00Z');
  });

  it('keeps an unchanged photo and asks only for a changed one', () => {
    const saved = bundle({
      members: [
        {
          userId: 1,
          fullName: 'Ana',
          level: null,
          senateNo: null,
          organization: null,
          photoUrl: 'data:1',
          photoVersion: 'v1',
        },
        {
          userId: 2,
          fullName: 'Ben',
          level: null,
          senateNo: null,
          organization: null,
          photoUrl: 'data:2',
          photoVersion: 'v1',
        },
      ],
      registrations: [reg('a', { userId: 1 }), reg('b', { userId: 2 })],
      bannerVersion: 'b1',
    });
    saved.event.bannerImage = 'data:banner';
    const answer = bundle({
      since: saved.generatedAt,
      members: [
        {
          userId: 1,
          fullName: 'Ana',
          level: null,
          senateNo: null,
          organization: null,
          photoUrl: null,
          photoVersion: 'v1',
        },
        {
          userId: 2,
          fullName: 'Ben',
          level: null,
          senateNo: null,
          organization: null,
          photoUrl: null,
          photoVersion: 'v2',
        },
      ],
      registrations: [reg('a', { userId: 1 }), reg('b', { userId: 2 })],
      tokens: ['a', 'b'],
      bannerVersion: 'b1',
    });

    const merged = mergeBundle(saved, answer);

    expect(merged.members.find((m) => m.userId === 1)!.photoUrl).toBe('data:1');
    expect(merged.event.bannerImage).toBe('data:banner');
    expect(missingPhotoKeys(merged)).toEqual(['u2']);
    applyPhotos(merged, { u2: 'data:new' });
    expect(merged.members.find((m) => m.userId === 2)!.photoUrl).toBe('data:new');
    expect(missingPhotoKeys(merged)).toEqual([]);
  });

  it('drops a member whose last registration is gone', () => {
    const saved = bundle({
      members: [
        {
          userId: 1,
          fullName: 'Ana',
          level: null,
          senateNo: null,
          organization: null,
          photoUrl: null,
        },
      ],
      registrations: [reg('a', { userId: 1 })],
    });
    const merged = mergeBundle(saved, bundle({ since: saved.generatedAt, tokens: [] }));
    expect(merged.members).toEqual([]);
    expect(merged.registrations).toEqual([]);
  });

  it('a full answer gives the same result as a merge', () => {
    const full = bundle({ registrations: [reg('a'), reg('b')] });
    expect(mergeBundle(null, full).registrations.length).toBe(2);
    expect(
      mergeBundle(bundle({ registrations: [reg('x')] }), full).registrations.map((r) => r.token),
    ).toEqual(['a', 'b']);
  });
});

describe('event data file', () => {
  it('reads a .nxdata file and an old local bundle .json', () => {
    const b = bundle();
    expect(
      parseEventDataFile(JSON.stringify({ format: 'nxdata', version: 1, bundle: b }), 1).event.id,
    ).toBe(1);
    expect(parseEventDataFile(JSON.stringify(b), 1).event.id).toBe(1);
  });

  it('refuses another event and anything else', () => {
    expect(() => parseEventDataFile(JSON.stringify(bundle()), 2)).toThrowError(
      /different event \("Open"\)/,
    );
    expect(() => parseEventDataFile('{"hello":1}', 1)).toThrowError(
      'That file is not a valid local bundle.',
    );
    expect(() => parseEventDataFile('not json', 1)).toThrowError(
      'That file is not a valid local bundle.',
    );
  });
});

describe('face data refresh', () => {
  const person = (personId: string) => ({ personId, name: personId, templates: [[1, 0]] });
  const saved: OfflineFaceData = {
    embeddingModel: 'w600k_r50',
    matchThreshold: 0.4,
    topK: 3,
    people: [person('u1'), person('g2'), person('u3')],
  };

  it('replaces changed people and drops those no longer current or not ready', () => {
    const merged = mergeFaceData(saved, {
      embeddingModel: null,
      matchThreshold: 0,
      topK: 0,
      people: [person('u4')],
      notReady: ['u3'],
      current: ['u1', 'u3', 'u4'],
    });
    expect(merged.people.map((p) => p.personId).sort()).toEqual(['u1', 'u4']);
    expect(merged.embeddingModel).toBe('w600k_r50'); // nothing new: keep the saved rules
    expect(merged.matchThreshold).toBe(0.4);
  });
});

describe('explicit event downloads', () => {
  const saved = bundle({ etag: '"version"' });
  const getOfflineBundle = vi.fn();
  const hasTemplatesFor = vi.fn();
  let service: OfflineService;

  beforeEach(() => {
    vi.resetAllMocks();
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiService, useValue: { getOfflineBundle } },
        { provide: FaceDataNotices, useValue: {} },
        { provide: OfflineFaceService, useValue: { hasTemplatesFor } },
      ],
    });
    service = TestBed.inject(OfflineService);
    vi.spyOn(service, 'getBundle').mockResolvedValue(saved);
    hasTemplatesFor.mockResolvedValue(true);
  });

  it('syncs from the saved version and accepts an unchanged server response', async () => {
    getOfflineBundle.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 304 })));
    expect(await service.refreshBundle(1, 'sync')).toBe(saved);
    expect(getOfflineBundle).toHaveBeenCalledWith(1, {
      since: saved.generatedAt,
      etag: saved.etag,
      photos: false,
    });
  });

  it('requests every row and inline photos for export even with a current local copy', async () => {
    getOfflineBundle.mockReturnValue(throwError(() => new Error('Disconnected')));
    await expect(service.refreshBundle(1, 'full')).rejects.toThrow('Disconnected');
    expect(getOfflineBundle).toHaveBeenCalledWith(1, {
      since: undefined,
      etag: undefined,
      photos: true,
    });
  });
});
