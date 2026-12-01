# Face duplicate check: second opinion from the face engine

## Why
The browser face model (face-api, 128 numbers) sometimes puts two different people within the
duplicate limit, so a real member is told "This face is already registered to another member".
The face engine (facerog-engine, ArcFace) is far more accurate and already has a 1:1 compare
endpoint: `POST /api/v1/verify` (multipart `first_image`, `second_image`) →
`{ similarity, match_threshold, is_match }`; 422 when no face is found.

## Behaviour
1. face-api check runs as before, back on the original limit (distance ≤ 0.5).
2. Nobody that close → save (engine not called).
3. Someone that close → for the closest few (max 3), ask the engine whether the new face photo and
   that person's face photo (`FacePhoto`, else the display photo) are the same person.
   - Engine says same → block (same message as today).
   - Engine says different → try the next candidate; all different → allow.
   - No engine configured, engine down/error, no face found, or a photo missing → block, exactly as
     today. A broken engine never lets a duplicate through.

## Steps
- [x] `FaceEngine:BaseUrl` setting (empty = second opinion off), documented in appsettings.json.
- [x] `IFaceVerifier` + `FaceEngineVerifier` (HttpClient, short timeout, null on any failure).
- [x] `FaceMatcher`: limit back to 0.5; candidates ranked by distance; engine check per candidate;
      photos loaded only for the few candidates.
- [x] Wire into the four callers: my account, admin create, admin update, guest registration.
- [x] Unit tests with a fake verifier.
- [x] Docs: deployment.md / display-photo-and-face-enrollment.md.

## Not in scope
- The check-in scanner still matches with face-api in the browser.
- The engine's own endpoints have no API key; keep it on the internal network.
