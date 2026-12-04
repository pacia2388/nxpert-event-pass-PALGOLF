import { OfflineBundle, OfflineFaceData, OfflineReg } from './models';

export function checkInImageFiles(registrations: Iterable<OfflineReg>): Set<string> {
  const files = new Set<string>();
  for (const reg of registrations) if (reg.checkInImageFile) files.add(reg.checkInImageFile);
  return files;
}

export function missingCheckInImageFiles(bundle: OfflineBundle): string[] {
  return [...checkInImageFiles(bundle.registrations)].filter(
    (file) => !bundle.checkInImages?.[file],
  );
}

export function cachedPresentationImages(bundle: OfflineBundle | null): Map<string, string> {
  const images = new Map<string, string>();
  bundle?.presentationFiles?.forEach((file, i) => {
    const image = bundle.event.presentationImages?.[i];
    if (image) images.set(file, image);
  });
  return images;
}

/**
 * Saved bundle + a bundle answer → the bundle to keep. A changes-only answer (`since` set) lists
 * only changed registrations / members plus every current token: changed rows replace theirs,
 * rows whose token is gone drop out. A full answer replaces the rows. Either way a photo whose
 * version didn't change is kept from the saved copy, so it isn't fetched again.
 */
export function mergeBundle(saved: OfflineBundle | null, answer: OfflineBundle): OfflineBundle {
  const partial = !!answer.since && !!saved;
  const tokens = new Set(
    (answer.tokens ?? answer.registrations.map((r) => r.token)).map((t) => t.toLowerCase()),
  );
  const savedRegs = new Map((saved?.registrations ?? []).map((r) => [r.token.toLowerCase(), r]));
  const regs = new Map(partial ? savedRegs : []);
  for (const r of answer.registrations) {
    const old = savedRegs.get(r.token.toLowerCase());
    const keep = !r.displayPicture && old?.photoVersion === r.photoVersion;
    regs.set(
      r.token.toLowerCase(),
      keep ? { ...r, displayPicture: old?.displayPicture ?? null } : r,
    );
  }
  for (const t of [...regs.keys()]) if (!tokens.has(t)) regs.delete(t);

  const savedMembers = new Map((saved?.members ?? []).map((m) => [m.userId, m]));
  const members = new Map(partial ? savedMembers : []);
  for (const m of answer.members) {
    const old = savedMembers.get(m.userId);
    const keep = !m.photoUrl && old?.photoVersion === m.photoVersion;
    members.set(m.userId, keep ? { ...m, photoUrl: old?.photoUrl ?? null } : m);
  }
  const registered = new Set([...regs.values()].map((r) => r.userId));
  for (const id of [...members.keys()]) if (!registered.has(id)) members.delete(id);

  const savedSlides = cachedPresentationImages(saved);
  const presentationFiles = answer.presentationFiles ?? [];
  const keepCover = !!answer.bannerVersion && saved?.bannerVersion === answer.bannerVersion;
  const checkInImages: Record<string, string> = {};
  for (const file of checkInImageFiles(regs.values())) {
    const image = saved?.checkInImages?.[file] ?? savedSlides.get(file);
    if (image) checkInImages[file] = image;
  }

  return {
    event: {
      ...answer.event,
      bannerImage:
        answer.event.bannerImage ?? (keepCover ? (saved?.event.bannerImage ?? null) : null),
      presentationImages: presentationFiles.map((file) => savedSlides.get(file) ?? null),
      defaultCheckInImage:
        answer.event.defaultCheckInImageFile &&
        answer.event.defaultCheckInImageFile === saved?.event.defaultCheckInImageFile
          ? (saved.event.defaultCheckInImage ?? null)
          : null,
    },
    sessions: answer.sessions,
    members: [...members.values()],
    registrations: [...regs.values()],
    formFields: answer.formFields,
    generatedAt: answer.generatedAt,
    bannerVersion: answer.bannerVersion ?? null,
    presentationFiles,
    checkInImages,
  };
}

/** Photo keys still missing from a bundle, including the event banner. */
export function missingPhotoKeys(b: OfflineBundle): string[] {
  const keys = b.members.filter((m) => m.photoVersion && !m.photoUrl).map((m) => `u${m.userId}`);
  for (const r of b.registrations)
    if (r.userId == null && r.photoVersion && !r.displayPicture) keys.push(`g${r.token}`);
  if (b.bannerVersion && !b.event.bannerImage) keys.push('banner');
  return keys;
}

/** Put fetched photos into the bundle (in place). */
export function applyPhotos(b: OfflineBundle, photos: Record<string, string>): void {
  for (const m of b.members) if (photos[`u${m.userId}`]) m.photoUrl = photos[`u${m.userId}`];
  for (const r of b.registrations)
    if (r.userId == null && photos[`g${r.token}`]) r.displayPicture = photos[`g${r.token}`];
  if (photos['banner']) b.event.bannerImage = photos['banner'];
}

/** The event data file (.nxdata): the full bundle with photos inline, and its face data. */
export interface EventDataFile {
  format: 'nxdata';
  version: 1;
  bundle: OfflineBundle & { faceData: OfflineFaceData | null };
}

/**
 * Read an event data file: a .nxdata file, or a local bundle .json exported before it (same
 * shape, without the wrapper). Throws an Error whose message can be shown as is.
 */
export function parseEventDataFile(text: string, eventId: number): OfflineBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('That file is not a valid local bundle.');
  }
  const file = parsed as Partial<EventDataFile> & Partial<OfflineBundle>;
  const bundle = (file.format === 'nxdata' ? file.bundle : file) as OfflineBundle | undefined;
  if (!bundle?.event?.id || !Array.isArray(bundle.registrations) || !Array.isArray(bundle.members))
    throw new Error('That file is not a valid local bundle.');
  if (bundle.event.id !== eventId)
    throw new Error(`That bundle is for a different event ("${bundle.event.title}").`);
  return bundle;
}

/** yyyyMMdd-HHmm in local time, for file names. */
export function fileStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/** Save a Blob as a download. */
export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface FaceChanges {
  added: number;
  updated: number;
}

export function compareFaces(previous: OfflineFaceData | null, next: OfflineFaceData): FaceChanges {
  const old = new Map(previous?.people.map((p) => [p.personId, p]));
  let added = 0,
    updated = 0;
  for (const person of next.people) {
    const before = old.get(person.personId);
    if (!before) added++;
    else if (
      previous?.embeddingModel !== next.embeddingModel ||
      (before !== person && JSON.stringify(before.templates) !== JSON.stringify(person.templates))
    )
      updated++;
  }
  return { added, updated };
}
