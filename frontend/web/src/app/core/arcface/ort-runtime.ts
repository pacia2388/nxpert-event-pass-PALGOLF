// This binary must match the ORT JavaScript bundled into the ArcFace worker.
export const ORT_FILE = 'ort-wasm-simd-threaded.jsep.wasm';
export const ORT_SHA256 = 'b45970d0632383a057c27ca5b660b216f8e00c17cf8db9f6207b5e4abc839368';
const runtimeKey = () => new URL('/__offline-ort/' + ORT_SHA256, location.origin).href;
const runtimeCache = () => caches.open('eventpass-ort-runtime');

export async function savedRuntime(): Promise<Response | undefined> {
  return (await runtimeCache()).match(runtimeKey());
}

export async function storeRuntime(bytes: ArrayBuffer): Promise<void> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') !== ORT_SHA256)
    throw new Error('The face runtime does not match this app version.');
  await (await runtimeCache()).put(runtimeKey(), new Response(bytes));
}

export async function ensureRuntime(signal?: AbortSignal, full = false): Promise<void> {
  if (!full && (await savedRuntime())) return;
  const url = new URL('face-models/ort/' + ORT_FILE, document.baseURI);
  if (full) url.searchParams.set('ngsw-bypass', '1');
  const response = await fetch(url, { signal, cache: full ? 'reload' : 'default' });
  if (!response.ok) throw new Error('Could not download the offline face runtime.');
  await storeRuntime(await response.arrayBuffer());
}
