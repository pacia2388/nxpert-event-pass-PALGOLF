import { compareFaces, FaceChanges } from './offline-bundle';
import {
  ensureRuntime,
  ORT_FILE,
  ORT_SHA256,
  savedRuntime,
  storeRuntime,
} from './arcface/ort-runtime';
import { Injectable, inject } from '@angular/core';
import { AuthService } from './auth.service';
import { API_BASE } from './config';
import { OfflineFaceData, OfflineFaceTemplates } from './models';

// Model files are the same for every event (kept once per PC); face data is per event.
const MODEL_CACHE = 'eventpass-face-models';
const MANIFEST = 'manifest';
const ENGINE_TIMEOUT_MS = 15 * 1000;
// Fixed keys (not resolved against the page that saved them), so every page finds the same files.
const key = (name: string) => `${location.origin}/__offline-face/${name}`;
const templatesKey = (eventId: number) => key(`templates/event_${eventId}`);

// face-api's detector + landmarks (finding faces and checking pose, never recognizing anyone).
// Saved with the ArcFace files so the check-in pages find faces with no network.
const FACE_API_FILES = [
  'tiny_face_detector_model-weights_manifest.json',
  'tiny_face_detector_model.bin',
  'face_landmark_68_model-weights_manifest.json',
  'face_landmark_68_model.bin',
];
const FACE_API_ROLE = 'face-finder';

// The face engine file (.nxface): magic, a 4-byte little-endian header length, the JSON header,
// then each file's bytes in header order.
const NXFACE_MAGIC = 'NXFACE1\n';

export interface ModelFile {
  role: string; // "detector" | "embedder" (ArcFace) | "face-finder" (face-api)
  file: string;
  size: number;
  sha256: string;
}

interface ModelManifest {
  embedding_model: string;
  files: ModelFile[];
}

/** Bytes done / total, for a progress bar. */
export type DownloadProgress = (loaded: number, total: number) => void;

/** What is saved in this browser for an event's face check-in. */
export interface FaceDataStatus {
  model: string | null; // the face engine model saved here (all files present), else null
  people: number | null; // people in the saved face data, null when none is saved
  downloadedAt: string | null;
  /** Face data saved for another model than the engine saved here. */
  mismatch: boolean;
  /** Engine + matching face data saved: face check-in can start. */
  usable: boolean;
}

/** A face-api model file saved on this PC, or null (then it comes from face-models/). */
export async function savedFaceApiFile(url: string): Promise<Response | null> {
  const file = FACE_API_FILES.find((f) => url.endsWith(`/${f}`) || url === f);
  if (!file || typeof caches === 'undefined') return null;
  try {
    const saved = await (await caches.open(MODEL_CACHE)).match(key(file));
    if (!saved) return null;
    // An earlier build could save the app's index.html here: ignore it and use the network.
    const isPage = (await saved.clone().text()).trimStart().startsWith('<');
    return isPage ? null : saved;
  } catch {
    return null;
  }
}

async function sha256(bytes: BufferSource): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function readAll(
  body: ReadableStream<Uint8Array>,
  onChunk: (n: number) => void,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = body.getReader();
  for (;;) {
    if (signal?.aborted) {
      await reader.cancel();
      throw new DOMException('Cancelled', 'AbortError');
    }
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    length += value.length;
    onChunk(value.length);
  }
  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/**
 * Keeps in this browser what the check-in pages need to recognize faces with ArcFace when the
 * server is offline or slow: the face engine model (ArcFace files + face-api detector/landmarks,
 * once per PC) and each event's face data. Both live in the Cache API, apart from the event's
 * local bundle (people's details, IndexedDB), which OfflineService handles.
 */
@Injectable({ providedIn: 'root' })
export class OfflineFaceService {
  private auth = inject(AuthService);

  private modelUrl(path = ''): string {
    return `${API_BASE}/api/face-models${path}`;
  }

  private fetchModel(url: string | URL, options: RequestInit): Promise<Response> {
    const token = this.auth.token;
    if (!token) throw new Error('Sign in to download the face engine model.');
    return fetch(url, {
      ...options,
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
    });
  }

  // ---- Event face data ----

  /** Keep an event's face data (all of it), e.g. from a full bundle or an imported file. */
  async saveTemplates(
    eventId: number,
    data: OfflineFaceData,
    downloadedAt = new Date().toISOString(),
  ): Promise<OfflineFaceTemplates> {
    const saved: OfflineFaceTemplates = {
      embeddingModel: data.embeddingModel,
      matchThreshold: data.matchThreshold,
      topK: data.topK,
      people: data.people,
      downloadedAt,
    };
    const cache = await caches.open(MODEL_CACHE);
    await cache.put(
      templatesKey(eventId),
      new Response(JSON.stringify(saved), {
        headers: { 'X-Bundle-Generated-At': downloadedAt },
      }),
    );
    return saved;
  }

  /**
   * Apply a changes-only face data answer: changed people replace theirs, people no longer in
   * `current` (or not ready any more) drop out. A full answer (`full`) replaces everything.
   */
  async mergeTemplates(
    eventId: number,
    delta: OfflineFaceData,
    downloadedAt: string,
    full: boolean,
  ): Promise<FaceChanges> {
    const previous = await this.savedTemplates(eventId);
    const next = mergeFaceData(full ? null : previous, delta);
    const changes = compareFaces(previous, next);
    await this.saveTemplates(eventId, next, downloadedAt);
    return changes;
  }

  async hasTemplatesFor(eventId: number, generatedAt: string): Promise<boolean> {
    if (typeof caches === 'undefined') return false;
    const saved = await (await caches.open(MODEL_CACHE)).match(templatesKey(eventId));
    return saved?.headers.get('X-Bundle-Generated-At') === generatedAt;
  }

  async clearTemplates(eventId: number): Promise<void> {
    if (typeof caches !== 'undefined')
      await (await caches.open(MODEL_CACHE)).delete(templatesKey(eventId));
  }

  /** The event's face data saved on this PC, or null. */
  async savedTemplates(eventId: number): Promise<OfflineFaceTemplates | null> {
    try {
      const res = await (await caches.open(MODEL_CACHE)).match(templatesKey(eventId));
      return res ? ((await res.json()) as OfflineFaceTemplates) : null;
    } catch {
      return null;
    }
  }

  async status(eventId: number): Promise<FaceDataStatus> {
    const model = await this.savedModel();
    const t = await this.savedTemplates(eventId);
    const mismatch = !!t?.embeddingModel && !!model && t.embeddingModel !== model;
    return {
      model,
      people: t ? t.people.length : null,
      downloadedAt: t?.downloadedAt ?? null,
      mismatch,
      // No model on the face data = nobody's face is ready yet: the download is still done (the
      // next refresh brings faces as they're worked out on the server).
      usable: !!model && !!t && !mismatch,
    };
  }

  // ---- Face engine model ----

  private async manifest(cache?: Cache): Promise<ModelManifest | null> {
    try {
      const c = cache ?? (await caches.open(MODEL_CACHE));
      return ((await (await c.match(key(MANIFEST)))?.json()) as ModelManifest | undefined) ?? null;
    } catch {
      return null;
    }
  }

  /** The face engine model saved on this PC (its name), or null when the files aren't all there. */
  async savedModel(): Promise<string | null> {
    try {
      const cache = await caches.open(MODEL_CACHE);
      const manifest = await this.manifest(cache);
      if (!manifest?.files.length || !(await savedRuntime())) return null;
      for (const f of manifest.files) if (!(await cache.match(key(f.file)))) return null;
      return manifest.embedding_model;
    } catch {
      return null;
    }
  }

  /**
   * Download the face engine model files not saved yet or changed (by SHA-256 on the engine), plus
   * the face-api detector + landmarks. About 180 MB the first time; afterwards only the small
   * manifest is fetched. `downloaded` = false when everything was already up to date.
   */
  /**
   * True when this PC has no face engine model yet or an older version than the engine's (only
   * the small manifest is fetched). False when up to date or the engine can't be reached.
   */
  async modelOutdated(): Promise<boolean> {
    try {
      return (await this.plan()).todo.length > 0 || !(await savedRuntime());
    } catch {
      return false;
    }
  }

  // What downloadModels would fetch: files missing here or changed on the engine.
  private async plan(full = false) {
    const res = await this.fetchModel(this.modelUrl(), {
      signal: AbortSignal.timeout(ENGINE_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Face engine answered ${res.status}`);
    const engine = (await res.json()) as ModelManifest;
    if (engine.files.length < 2) throw new Error('The face engine has no model files');
    const cache = await caches.open(MODEL_CACHE);
    const old = await this.manifest(cache);

    const todo: { file: string; url: string; size: number; model: boolean }[] = [];
    for (const f of engine.files) {
      const same = old?.files.some((o) => o.file === f.file && o.sha256 === f.sha256);
      // A distinct version URL lets the browser cache each set of weights.
      if (full || !same || !(await cache.match(key(f.file))))
        todo.push({
          file: f.file,
          url: this.modelUrl(`/${encodeURIComponent(f.file)}?v=${f.sha256}`),
          size: f.size,
          model: true,
        });
    }
    const oldFinder = old?.files.filter((f) => f.role === FACE_API_ROLE) ?? [];
    for (const file of FACE_API_FILES) {
      const saved = await cache.match(key(file));
      // An earlier build could save the app's index.html here: fetch those again.
      const isPage =
        saved &&
        (await saved
          .clone()
          .text()
          .then((t) => t.trimStart().startsWith('<')));
      if (full || !oldFinder.some((f) => f.file === file) || !saved || isPage)
        // Against the app's base, not the page (/admin/events/5 would get index.html back).
        todo.push({
          file,
          url: new URL(`face-models/${file}`, document.baseURI).href,
          size: 0,
          model: false,
        });
    }
    return { engine, cache, oldFinder, todo };
  }

  async downloadModels(
    onProgress: DownloadProgress,
    signal?: AbortSignal,
    full = false,
  ): Promise<{ model: string; downloaded: boolean }> {
    const { engine, cache, oldFinder, todo } = await this.plan(full);
    // Ask the browser not to clear these when space runs low.
    await navigator.storage?.persist?.().catch(() => false);
    const hadRuntime = !!(await savedRuntime());
    if (full || !hadRuntime) await ensureRuntime(signal, full);
    if (!todo.length) {
      onProgress(1, 1);
      return { model: engine.embedding_model, downloaded: !hadRuntime };
    }

    // Keep the working model available while a replacement is in transit.
    const replacements = new Map<string, Blob>();
    const total = todo.reduce((sum, f) => sum + f.size, 0);
    let done = 0;
    onProgress(0, total);
    const finder: ModelFile[] = [...oldFinder];
    for (const f of todo) {
      const url = new URL(f.url, document.baseURI);
      if (full) url.searchParams.set('ngsw-bypass', '1');
      const options: RequestInit = { signal, cache: full ? 'reload' : 'default' };
      const r = await (f.model ? this.fetchModel(url, options) : fetch(url, options));
      if (!r.ok || !r.body || r.headers.get('content-type')?.includes('text/html'))
        throw new Error(`Could not download ${f.file}`);
      const bytes = await readAll(
        r.body,
        (n) => onProgress((done += n), Math.max(total, done)),
        signal,
      );
      replacements.set(f.file, new Blob([bytes]));
      if (FACE_API_FILES.includes(f.file)) {
        const entry = {
          role: FACE_API_ROLE,
          file: f.file,
          size: bytes.length,
          sha256: await sha256(bytes),
        };
        const i = finder.findIndex((x) => x.file === f.file);
        if (i >= 0) finder[i] = entry;
        else finder.push(entry);
      }
    }
    const manifest: ModelManifest = {
      embedding_model: engine.embedding_model,
      files: [
        ...engine.files.map((f) => ({ ...f })),
        ...FACE_API_FILES.map((file) => finder.find((x) => x.file === file)!),
      ],
    };
    signal?.throwIfAborted();
    await cache.delete(key(MANIFEST));
    for (const [file, blob] of replacements) await cache.put(key(file), new Response(blob));
    // Commit the manifest only after all replacement files are saved.
    await cache.put(key(MANIFEST), new Response(JSON.stringify(manifest)));
    return { model: engine.embedding_model, downloaded: true };
  }

  /** The saved face engine model as one file (.nxface) for another PC; null when none is saved. */
  async exportModelFile(): Promise<{ blob: Blob; name: string } | null> {
    if (!(await this.savedModel())) return null;
    const cache = await caches.open(MODEL_CACHE);
    const manifest = (await this.manifest(cache))!;
    const runtime = await (await savedRuntime())?.blob();
    if (!runtime) return null;
    const files = [
      ...manifest.files,
      { role: 'runtime', file: ORT_FILE, size: runtime.size, sha256: ORT_SHA256 },
    ];
    const header = new TextEncoder().encode(
      JSON.stringify({ format: 1, embeddingModel: manifest.embedding_model, files }),
    );
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, header.length, true);
    const parts: BlobPart[] = [NXFACE_MAGIC, length, header];
    for (const f of manifest.files) parts.push(await (await cache.match(key(f.file)))!.blob());
    parts.push(runtime);
    const embedder = manifest.files.find((f) => f.role === 'embedder');
    const sha8 = (embedder?.sha256 ?? '').slice(0, 8);
    return {
      blob: new Blob(parts),
      name: `face-engine-${manifest.embedding_model}-${sha8}.nxface`,
    };
  }

  /**
   * Import a face engine file (.nxface). Every file's SHA-256 is checked before anything is
   * saved: a damaged or cut-off file is refused and the saved model stays as it was.
   */
  async importModelFile(file: File, onProgress: DownloadProgress): Promise<string> {
    let read = 0;
    const bytes = await readAll(file.stream(), (n) => onProgress((read += n), file.size));
    const bad = () => new Error('That face engine file is damaged or incomplete.');
    const magic = new TextEncoder().encode(NXFACE_MAGIC);
    if (bytes.length < magic.length + 4 || magic.some((b, i) => bytes[i] !== b))
      throw new Error('That is not a face engine file (.nxface).');
    const headerLength = new DataView(bytes.buffer).getUint32(magic.length, true);
    let at = magic.length + 4;
    if (at + headerLength > bytes.length) throw bad();
    let header: { format: number; embeddingModel: string; files: ModelFile[] };
    try {
      header = JSON.parse(new TextDecoder().decode(bytes.subarray(at, at + headerLength)));
    } catch {
      throw bad();
    }
    if (header.format !== 1 || !header.embeddingModel || !Array.isArray(header.files)) throw bad();
    const roles = new Set(header.files.map((f) => f.role));
    const finder = header.files.filter((f) => f.role === FACE_API_ROLE).map((f) => f.file);
    if (
      !roles.has('detector') ||
      !roles.has('embedder') ||
      FACE_API_FILES.some((f) => !finder.includes(f))
    )
      throw bad();
    at += headerLength;
    const parts: { file: string; data: Uint8Array }[] = [];
    for (const f of header.files) {
      if (at + f.size > bytes.length) throw bad();
      const data = bytes.subarray(at, at + f.size);
      if ((await sha256(data)) !== f.sha256) throw bad();
      parts.push({ file: f.file, data });
      at += f.size;
    }
    if (at !== bytes.length) throw bad();

    const runtimeFiles = header.files.filter((f) => f.role === 'runtime');
    if (
      runtimeFiles.length > 1 ||
      new Set(header.files.map((f) => f.file)).size !== header.files.length
    )
      throw bad();
    const runtime = runtimeFiles[0];
    if (runtime?.file === ORT_FILE && runtime.sha256 === ORT_SHA256) {
      await storeRuntime(parts.find((p) => p.file === ORT_FILE)!.data.slice().buffer);
    } else {
      // Older exports carry only model weights. Use the runtime shipped with this app.
      await ensureRuntime();
    }

    const cache = await caches.open(MODEL_CACHE);
    await cache.delete(key(MANIFEST));
    for (const p of parts) {
      if (p.file !== runtime?.file) await cache.put(key(p.file), new Response(p.data.slice()));
    }
    const manifest: ModelManifest = {
      embedding_model: header.embeddingModel,
      files: header.files.filter((f) => f.role !== 'runtime'),
    };
    await cache.put(key(MANIFEST), new Response(JSON.stringify(manifest)));
    return header.embeddingModel;
  }
}

/**
 * Saved face data + a face data answer → the face data to keep. Changed people replace theirs;
 * people not in `current` or listed as not ready drop out; the model and matching rules come from
 * the answer when it has them (null = nothing changed, keep the saved ones).
 */
export function mergeFaceData(
  saved: OfflineFaceData | null,
  delta: OfflineFaceData,
): OfflineFaceData {
  const people = new Map((saved?.people ?? []).map((p) => [p.personId, p]));
  for (const id of delta.notReady ?? []) people.delete(id);
  for (const p of delta.people) people.set(p.personId, p);
  if (delta.current) {
    const current = new Set(delta.current);
    for (const id of [...people.keys()]) if (!current.has(id)) people.delete(id);
  }
  const rules = delta.embeddingModel ? delta : (saved ?? delta);
  return {
    embeddingModel: rules.embeddingModel,
    matchThreshold: rules.matchThreshold,
    topK: rules.topK,
    people: [...people.values()],
  };
}
