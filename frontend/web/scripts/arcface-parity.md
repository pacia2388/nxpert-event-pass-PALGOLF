# Browser ArcFace parity check

Checks that `BrowserArcFaceService` (`src/app/core/arcface/`) gives the same embeddings as the
face engine. Pass: cosine ≥ 0.99 for every photo, and the same person matched.

## Command-line check

From `frontend/web` with frontend dependencies, the face engine virtual environment, and both ONNX
weights installed, run the parity script with one or more local test portraits. Use a different
person for each input if you want to compare recognition across a gallery.

```powershell
node scripts/arcface-parity.mjs --browser "C:/Program Files/Google/Chrome/Application/chrome.exe" C:/test-data/portrait.jpg
```

Use `--python` to point to another engine Python environment. Omit `--browser` to use Playwright's
installed Chromium. The script uses the engine's embedding and matcher and the browser's production
worker with the same model files. It tests the original, mirrored, dim, tilted, and smaller view of
each portrait. It prints cosine and pass/fail for each case. Photos and embeddings stay in memory on
the local machine.

## Manual setup

1. Start the face engine, the API and the web app (`ng serve`).
2. Sign in as an admin, open an event's scanner and download the face models on this PC
   (cache `eventpass-face-models` must hold `det_10g.onnx` and `w600k_r50.onnx`; check in
   DevTools → Application → Cache storage).
3. Pick 5–10 photos with one clear face each: frontal, slightly turned, dim, small/far.

## Engine embeddings

For each photo:

```bash
curl -s -F "image=@photo1.jpg" http://localhost:8000/api/v1/embed > photo1.engine.json
```

(Port 8000 locally, see `facerog-engine/start_service.local.bat`. `embedding` in the response is
the largest face's mirror-averaged 512-d vector; ignore `templates`.)

## Browser embeddings

In DevTools on the same app tab (the service is `providedIn: 'root'`):

```js
const svc = ng.getInjector(document.querySelector('app-root')).get(
  (await import('/src/app/core/arcface/browser-arcface.service.ts')).BrowserArcFaceService);
await svc.init();
// Pick the photo with an <input type=file> or fetch it from the dev server:
const blob = await (await fetch('/photo1.jpg')).blob();
const faces = await svc.analyze(await createImageBitmap(blob));
// The engine embeds the largest face; analyze() lists faces by detection score.
const area = (f) => (f.bbox[2] - f.bbox[0]) * (f.bbox[3] - f.bbox[1]);
const face = faces.reduce((a, b) => (area(b) > area(a) ? b : a));
copy(JSON.stringify(Array.from(face.embedding)));
```

If the dynamic import path doesn't resolve in your dev build, call the service from a component
temporarily instead; don't commit that.

## Compare

Cosine = dot product (both are unit length):

```js
const cos = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
cos(engineEmbedding, browserEmbedding); // expect >= 0.99
```

Also compare the matches: give the service the event's templates
(`svc.setGallery(await offlineFaceService.savedTemplates(eventId))`) and check that
`svc.identify(face.embedding)` names the same person as the engine's `/api/v1/recognize` for
the same photo, with a similarity within 0.01.

Small differences come from resizing (browser canvas vs OpenCV) and float rounding; a cosine
below 0.99 means a preprocessing step differs (letterbox, mean/std, RGB order, alignment).
