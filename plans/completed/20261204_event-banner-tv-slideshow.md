# Event presentation in Face TV

Completed on 2026-12-04.

The event banner remains a single image. Registration pages, event cards, and invitations continue to use it. The separate Presentation section lets an admin add, reorder, and remove images and animated GIFs for Face TV.

## Behavior

- Presentation has no application image-count cap. The editor uploads one image per request, in selection order. The host's normal per-request limit still applies to each file.
- The API stores the original file bytes in a persistent directory and deduplicates identical uploads by content hash. The event database stores an ordered list of relative file paths and the chosen transition. Set `App:PresentationFilesDir` to a persistent location across deployments. The default is `presentation-files/` under the API content root.
- Face TV uses the presentation while the camera is off or the full-screen banner is showing after the no-face delay. One slide stays on screen. Multiple slides advance every five seconds. An event with no presentation falls back to its banner. A device-local custom TV banner takes priority.
- Each event can choose None, Fade, or Slide. Fade is the default. Reduced-motion settings skip slide transitions, while uploaded GIFs retain their own animation.
- Offline downloads cache the original images on the device and include them in exported event data. Reordering and transition changes reuse previously downloaded files. Presentation-only edits do not trigger invitation updates.

## Implementation and verification

- [x] Add independent event presentation storage, an EF migration, and authenticated file upload and download routes.
- [x] Add the Presentation editor without changing what a single event banner represents.
- [x] Add cached playback, per-event transitions, reduced-motion handling, and device-local banner precedence to Face TV.
- [x] Verify the frontend development build and 26 targeted frontend tests.
- [x] Run eight API tests against an isolated LocalDB fixture. The tests upload seven GIFs, read the original bytes back, verify the database paths and ordering, and check that presentation edits leave the invitation revision unchanged.
- [x] Verify in Chromium with a mock API that selecting 100 GIFs sends 100 separate requests with one in flight, event save sends their ordered paths, and the event banner stays the same. Verify GIF animation, reduced motion, and cached playback after reloading with the API unavailable.
