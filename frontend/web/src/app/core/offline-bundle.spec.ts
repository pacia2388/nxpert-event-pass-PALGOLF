import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { of, Subject, throwError } from 'rxjs';
import { ApiService } from './api.service';
import { AuthService } from './auth.service';
import { OfflineService } from './offline.service';
import { OfflineFaceService, mergeFaceData } from './offline-face.service';
import { BrowserArcFaceService } from './arcface/browser-arcface.service';
import { ORT_FILE, storeRuntime } from './arcface/ort-runtime';
import { FaceDataNotices } from './face-data-notices';
import { applyPhotos, mergeBundle, missingPhotoKeys, parseEventDataFile } from './offline-bundle';
import { OfflineBundle, OfflineFaceData, OfflineReg, SyncCheckInResult } from './models';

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

  it('keeps presentation files cached across reorder, removal, export, and transition edits', () => {
    const saved = bundle({
      bannerVersion: 'cover',
      presentationFiles: ['old.gif', 'b.png', 'c.jpg'],
    });
    saved.event.bannerImage = 'data:cover';
    saved.event.presentationImages = ['data:old', 'data:b', 'data:c'];
    saved.event.tvBannerTransition = 'Fade';
    const answer = bundle({
      bannerVersion: 'cover',
      presentationFiles: ['c.jpg', 'b.png', 'new.gif'],
    });
    answer.event.tvBannerTransition = 'Slide';

    const merged = mergeBundle(saved, answer);
    expect(merged.event.bannerImage).toBe('data:cover');
    expect(merged.event.tvBannerTransition).toBe('Slide');
    expect(missingPhotoKeys(merged)).toEqual([]);
    expect(merged.event.presentationImages).toEqual(['data:c', 'data:b', null]);

    merged.event.presentationImages![2] = 'data:image/gif;base64,animated';
    const file = JSON.stringify({ format: 'nxdata', version: 1, bundle: merged });
    expect(parseEventDataFile(file, 1).event).toEqual(merged.event);
    const transitionOnly = bundle({
      bannerVersion: 'cover',
      presentationFiles: ['c.jpg', 'b.png', 'new.gif'],
    });
    transitionOnly.event.tvBannerTransition = 'None';
    const refreshed = mergeBundle(merged, transitionOnly);
    expect(refreshed.event.tvBannerTransition).toBe('None');
    expect(refreshed.event.presentationImages).toEqual(merged.event.presentationImages);
    expect(missingPhotoKeys(refreshed)).toEqual([]);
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

describe('offline bundle transfer and check-in', () => {
  const model = 'w600k_r50';
  const eventId = 1;
  const modelFiles = [
    { role: 'detector', file: 'det_10g.onnx' },
    { role: 'embedder', file: 'w600k_r50.onnx' },
    { role: 'face-finder', file: 'tiny_face_detector_model-weights_manifest.json' },
    { role: 'face-finder', file: 'tiny_face_detector_model.bin' },
    { role: 'face-finder', file: 'face_landmark_68_model-weights_manifest.json' },
    { role: 'face-finder', file: 'face_landmark_68_model.bin' },
  ];
  const api = { syncCheckIns: vi.fn() };
  const cachesByName = new Map<string, Map<string, Response>>();
  const rowsByStore = new Map<string, Map<number, unknown>>();
  let nextQueueId = 0;
  let runtimeBytes: ArrayBuffer;
  let offline: OfflineService;
  let faces: OfflineFaceService;

  const file = (blob: Blob, name: string): File => new File([blob], name);

  async function seedModel() {
    await storeRuntime(runtimeBytes);
    const weights = modelFiles.map(({ file }) => new TextEncoder().encode(file));
    const files = await Promise.all(
      modelFiles.map(async (entry, i) => {
        const hash = await crypto.subtle.digest('SHA-256', weights[i]);
        const sha256 = Array.from(new Uint8Array(hash), (byte) =>
          byte.toString(16).padStart(2, '0'),
        ).join('');
        return { ...entry, size: weights[i].byteLength, sha256 };
      }),
    );
    const header = JSON.stringify({ format: 1, embeddingModel: model, files });
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, new TextEncoder().encode(header).length, true);
    const weightsOnly = new Blob(['NXFACE1\n', length, header, ...weights]);
    return faces.importModelFile(file(weightsOnly, 'weights.nxface'), vi.fn());
  }

  const checkInBundle = () => {
    const saved = bundle({
      registrations: [reg('pass-ana')],
      faceData: {
        embeddingModel: model,
        matchThreshold: 0.4,
        topK: 2,
        people: [
          { personId: 'gpass-ana', name: 'Ana', templates: [[1, 0]] },
          { personId: 'gpass-ben', name: 'Ben', templates: [[0, 1]] },
        ],
      },
    });
    saved.event.startsAt = new Date(Date.now() - 86_400_000).toISOString();
    saved.event.endsAt = new Date(Date.now() + 86_400_000).toISOString();
    return saved;
  };

  beforeAll(async () => {
    const { readFileSync } = await vi.importActual<typeof import('node:fs')>('node:fs');
    const runtime = readFileSync(`node_modules/onnxruntime-web/dist/${ORT_FILE}`);
    runtimeBytes = Uint8Array.from(runtime).buffer;
  });

  beforeEach(async () => {
    const { webcrypto } = await vi.importActual<typeof import('node:crypto')>('node:crypto');
    const { Blob, File } = await vi.importActual<typeof import('node:buffer')>('node:buffer');
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('Blob', Blob);
    vi.stubGlobal('File', File);
    vi.stubGlobal('caches', {
      open: async (name: string) => {
        const entries = cachesByName.get(name) ?? new Map<string, Response>();
        cachesByName.set(name, entries);
        return {
          match: async (key: string) => entries.get(key)?.clone(),
          put: async (key: string, response: Response) => entries.set(key, response.clone()),
          delete: async (key: string) => entries.delete(key),
        };
      },
    });

    type StorageAccess = {
      tx: (
        name: string,
        mode: IDBTransactionMode,
        action: (store: IDBObjectStore) => IDBRequest,
      ) => Promise<unknown>;
    };
    vi.spyOn(OfflineService.prototype as unknown as StorageAccess, 'tx').mockImplementation(
      async (name, _mode, action) => {
        const rows = rowsByStore.get(name) ?? new Map<number, unknown>();
        rowsByStore.set(name, rows);
        const store = {
          get: (id: number) => ({ result: structuredClone(rows.get(id)) }),
          getAll: () => ({ result: structuredClone([...rows.values()]) }),
          delete: (id: number) => rows.delete(id),
          put: (row: { eventId: number }) => rows.set(row.eventId, structuredClone(row)),
          add: (row: object) => {
            const id = ++nextQueueId;
            rows.set(id, { ...structuredClone(row), id });
          },
        };
        return action(store as unknown as IDBObjectStore)?.result;
      },
    );
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiService, useValue: api },
        { provide: AuthService, useValue: { token: 'session-token' } },
        { provide: FaceDataNotices, useValue: { committed: vi.fn() } },
      ],
    });
    offline = TestBed.inject(OfflineService);
    faces = TestBed.inject(OfflineFaceService);
    offline.online.set(false);
  });

  afterEach(() => {
    cachesByName.clear();
    rowsByStore.clear();
    nextQueueId = 0;
    api.syncCheckIns.mockReset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('downloads weights through the app API using the session and keeps public files separate', async () => {
    await storeRuntime(runtimeBytes);
    const fetchModel = vi.fn<(input: string | URL, options?: RequestInit) => Promise<Response>>(
      async (input) => {
        const url = new URL(input, location.origin);
        if (url.pathname === '/api/face-models') {
          return Response.json({
            embedding_model: model,
            files: modelFiles
              .slice(0, 2)
              .map((entry) => ({ ...entry, size: 7, sha256: 'version' })),
          });
        }
        expect(url.pathname).not.toContain('/api/v1/models');
        return new Response('weights');
      },
    );
    vi.stubGlobal('fetch', fetchModel);

    expect((await faces.downloadModels(vi.fn())).model).toBe(model);
    expect(await faces.savedModel()).toBe(model);
    const paths = fetchModel.mock.calls.map(([input, options]) => ({
      path: new URL(input, location.origin).pathname,
      authorization: new Headers(options?.headers).get('Authorization'),
    }));
    expect(paths.slice(0, 3)).toEqual([
      { path: '/api/face-models', authorization: 'Bearer session-token' },
      { path: '/api/face-models/det_10g.onnx', authorization: 'Bearer session-token' },
      { path: '/api/face-models/w600k_r50.onnx', authorization: 'Bearer session-token' },
    ]);
    expect(paths.slice(3)).toHaveLength(4);
    expect(paths.slice(3).every((request) => request.authorization === null)).toBe(true);
  });

  it('exports, clears storage, and restores face matches and offline QR check-in', async () => {
    expect(await seedModel()).toBe(model);
    await offline.saveBundle(checkInBundle());
    const gallery = (await faces.savedTemplates(eventId))!;
    const before = new BrowserArcFaceService();
    before.setGallery(gallery);
    const embedding = new Float32Array([1, 0]);
    expect(before.identify(embedding)).toMatchObject({ personId: 'gpass-ana', similarity: 1 });

    const modelExport = (await faces.exportModelFile())!;
    const dataExport = (await offline.exportEventData(eventId))!;
    cachesByName.clear();
    rowsByStore.clear();
    expect(await offline.getBundle(eventId)).toBeNull();
    expect(await faces.savedModel()).toBeNull();

    await offline.importEventData(file(dataExport.blob, dataExport.name), eventId);
    expect((await faces.status(eventId)).usable).toBe(false);
    const checkIn = await offline.localCheckIn(eventId, 'REG:PASS-ANA');
    expect(checkIn.status).toBe('valid');
    expect(offline.pending()).toBe(1);
    expect(api.syncCheckIns).not.toHaveBeenCalled();

    const reportProgress = vi.fn();
    await faces.importModelFile(file(modelExport.blob, modelExport.name), reportProgress);
    expect(reportProgress).toHaveBeenLastCalledWith(modelExport.blob.size, modelExport.blob.size);
    expect((await faces.status(eventId)).usable).toBe(true);
    const after = new BrowserArcFaceService();
    after.setGallery((await faces.savedTemplates(eventId))!);
    expect(after.identify(embedding)).toEqual(before.identify(embedding));
    expect((await offline.getBundle(eventId))?.registrations[0].checkedInAt).toBe(
      checkIn.checkedInAt,
    );
  });

  it('rejects a wrong event, damaged weights and a truncated model while keeping saved data', async () => {
    await seedModel();
    await offline.saveBundle(checkInBundle());
    const modelExport = (await faces.exportModelFile())!;
    const dataExport = (await offline.exportEventData(eventId))!;
    const originalModel = await modelExport.blob.arrayBuffer();
    const damaged = new Uint8Array(originalModel.slice(0));
    const headerLength = new DataView(originalModel).getUint32('NXFACE1\n'.length, true);
    const firstWeight = 'NXFACE1\n'.length + 4 + headerLength;
    damaged[firstWeight] ^= 1;
    const expectedHash = await crypto.subtle.digest('SHA-256', originalModel);

    await expect(
      offline.importEventData(file(dataExport.blob, dataExport.name), eventId + 1),
    ).rejects.toThrow(/different event/);
    for (const bad of [new Blob([damaged]), modelExport.blob.slice(0, -1)]) {
      await expect(faces.importModelFile(file(bad, modelExport.name), vi.fn())).rejects.toThrow(
        /damaged or incomplete/,
      );
      expect((await faces.status(eventId)).usable).toBe(true);
      const current = await (await faces.exportModelFile())!.blob.arrayBuffer();
      expect(await crypto.subtle.digest('SHA-256', current)).toEqual(expectedHash);
    }
    expect((await offline.getBundle(eventId))?.registrations).toEqual(
      checkInBundle().registrations,
    );
    expect(await offline.getBundle(eventId + 1)).toBeNull();
  });

  it('queues a slow-connection check-in first and syncs it when the server is fast again', async () => {
    await offline.saveBundle(checkInBundle());
    offline.online.set(true);
    for (const ms of [1800, 1700, 1900]) offline.recordResponseTime(ms);
    expect(offline.preferBundle()).toBe(true);

    const stalled = new Subject<SyncCheckInResult>();
    api.syncCheckIns.mockReturnValueOnce(stalled);
    const checkIn = await offline.localCheckIn(eventId, 'REG:PASS-ANA');
    expect(checkIn.status).toBe('valid');
    expect(offline.pending()).toBe(1);
    await vi.waitFor(() => expect(api.syncCheckIns).toHaveBeenCalledTimes(1));
    stalled.error(new Error('The slow request failed'));
    await vi.waitFor(() => expect(offline.syncing()).toBe(false));
    expect(offline.pending()).toBe(1);

    api.syncCheckIns.mockReturnValueOnce(of({ applied: 1, alreadyChecked: 0, notFound: 0 }));
    for (const ms of [200, 250, 300]) offline.recordResponseTime(ms);
    expect(offline.preferBundle()).toBe(false);
    await vi.waitFor(() => expect(offline.pending()).toBe(0));
    expect(api.syncCheckIns).toHaveBeenCalledTimes(2);
    expect(api.syncCheckIns).toHaveBeenLastCalledWith([
      { token: 'pass-ana', checkedInAt: checkIn.checkedInAt },
    ]);
  });

  it('imports an older JSON bundle and clears templates when it has no face data', async () => {
    const saved = checkInBundle();
    await offline.saveBundle(saved);
    const legacy = { ...saved, faceData: undefined };
    const json = file(new Blob([JSON.stringify(legacy)]), 'offline-bundle.json');
    await offline.importEventData(json, eventId);

    expect((await offline.getBundle(eventId))?.registrations).toEqual(saved.registrations);
    expect(await faces.savedTemplates(eventId)).toBeNull();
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
