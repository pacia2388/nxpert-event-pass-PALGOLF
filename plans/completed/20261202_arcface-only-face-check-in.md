# Face: small capture on the phone, ArcFace everywhere else (online and offline)

Status: Done.

**Completed** 2026-12-02

**In short (2026-12-01):**
- **face-api is dropped for recognition.** Only ArcFace recognizes faces: the face engine on the
  server while it answers quickly, ArcFace in the browser on the saved bundle when the connection
  is down or slow (offline fallback). face-api stays only for **finding faces and checking pose**
  in the phone's capture dialog. Scanner Auto / Face and Face TV now pass camera frames directly
  to the engine or browser detector. The existing bundle still includes the face-api files.
- **Slow venue internet:** the bundle (event data + face engine model, which includes the face-api
  detector + landmark models) is exported to files at the
  office (**Download event bundle ▾**, event page) and carried by **USB** to the venue PC, where
  **Import bundle ▾** (event page or scanner) loads it.
- **Today (checked 2026-12-01):** offline face check-in already does nothing: the bundle carries
  no face-api descriptors any more (`enrolledFromBundle()` / `guestFacesFromBundle()` return `[]`,
  `scanner.ts:810-818`), so staff use QR while offline until browser ArcFace (Step 5) lands.
  Online the scanner still matches with face-api (`api.faceDescriptors()`), removed in Step 6.

## Start here (handoff, 2026-12-02)

- **Built and verified:** Steps 4c, 4d, 5, and 4 were completed in that order. Automated checks
  cover the bundle round trip, slow-connection switching and queue recovery, real-model browser
  and engine parity, and authorization for offline model downloads.
- **Dry run:** The operator reported that most face matches used the server and a few used
  the offline bundle. The exact deployed build and full rollout coverage were unverified.
- **Rollout verification:** Check download and USB import on a venue PC, Scanner and Face TV
  check-in online, slow, and offline, and offline reload on a production build.
- Apply `OfflineChangeTracking` by restarting the API during deployment. Deploy the engine, API,
  and web app together for authenticated model downloads.
- **Blocked for production:** licence of the InsightFace weights; session length; event-file
  protection (open questions).
- **How it fits together (code map):** `core/offline-face.service.ts` (model + face data in the
  Cache API, `.nxface`), `core/offline.service.ts` + `core/offline-bundle.ts` (bundle refresh /
  merge / `.nxdata`), `core/checkin-face-matcher.service.ts` (server vs device, labels),
  `core/arcface/` (browser ArcFace), `shared/bundle-buttons.ts` + `shared/bundle-progress-dialog.ts`
  (split buttons + dialog), `core/qr-frame-reader.ts` (TV QR without the engine); API
  `Services/FaceTemplates.cs`, `FaceEmbeddingData` in `Services/FaceMatcher.cs`,
  `EventsController.OfflineBundle` / `OfflinePhotos`, `FaceEngineController.Templates` / `PersonPhoto`.
- **Deviations from the plan:** photo "hash" = a version from `FaceChangedAt` (no hashing of
  blobs); face data comes inside the bundle (no separate `face-templates` endpoint); the scanner
  still calls `getEvent` when no bundle could be saved; face-api detector / landmark files are
  re-downloaded only when missing (no server version for them).

## Goal
1. **Face capture on a phone downloads only small data.** The phone just finds the face and checks
   that it is clear, close and front-facing, then sends the photo. No face descriptor is worked out
   on the phone.
2. **On submission the server extracts the ArcFace embedding** from the photo (face engine
   `/embed`) and runs the duplicate-face check with it.
3. **Two split buttons.** **"Download event bundle ▾"** (event page only): its click saves
   everything a check-in page needs offline into this browser — the event data the old local
   bundle carried (event, sessions, members, registrations, form fields), the event's face data and
   the ArcFace engine (model files); its ▾ menu downloads either one on its own (event data, face
   engine model). **"Import bundle ▾"** (event page **and** scanner): its click imports event data
   from a file; its ▾ imports the face engine model from a file. **The download (or import) is
   mandatory**: neither the scanner nor the Face TV page starts any face detection until it is
   done.
4. **Use the bundle when offline or when the connection to the server is slow.** While the server
   and face engine answer quickly, both pages use them (API check-in, face engine recognition).
   When they are offline **or slow**, both pages use the saved bundle (browser ArcFace + local
   bundle, check-ins queued and synced in the background).

## Decisions (2026-12-01)
- **Not an offline app — it rides out internet interruptions** (same as the app today, checked
  2026-12-01). Signing in needs the server (`ActiveUserMiddleware` checks each API request), so a
  PC always starts online: the admin signs in, opens the event page / scanner / TV and gets the
  bundle while the server answers. After that the internet may drop or slow down and the check-in
  pages keep checking people in from the saved bundle until it comes back. A PC that was never
  online, or a sign-in during an outage, is out of scope.
- **Reloading during an outage keeps working, as today** (production build only): the service
  worker (`ngsw-config.json`) serves the app shell offline, and the route guards only read the
  saved session (`AuthService`, token + expiry in `localStorage`), so the scanner can be reopened
  or reloaded offline and loads its saved bundle. Don't add anything that makes opening the
  scanner / TV call the server first. Pages that load server data (event page, admin lists) still
  need the server. `ng serve` has no service worker, so test offline reloads on a production build.
- **Session limit (8 h):** `Jwt:ExpiryHours` is 8 and an expired session counts as signed out even
  offline (`auth.service.ts:173-178`). A scanner signed in at 07:00 is signed out around 15:00 and
  can't sign in again until the server answers; queued check-ins stay in IndexedDB and sync after
  the next sign-in. See open question on the session length.
- Face check-in must be correct rather than quick: both check-in pages recognize faces **only with
  ArcFace**. face-api no longer checks anyone in.
- Both check-in pages are admin-only (`adminGuard` on `scanner/:eventId` and `scanner/:eventId/tv`)
  and run on a PC / TV, never a phone, so only they run the ArcFace model. The model is downloaded
  (or imported) on the event page, on that same PC, never on a phone.
- face-api stays only for **live detection and pose checks** (`tiny_face_detector` +
  `face_landmark_68`, about 0.5 MB) at capture on the phone. Check-in uses the ArcFace pipeline directly. The 6.1 MB `face_recognition` model and the 128-d
  descriptor go.
- **The detector + landmark models ship in the bundle** (decided 2026-12-01) so the check-in pages
  can find faces with no network: today they come from `public/face-models/` and are cached only
  by the production service worker (lazy, after first use), so a PC that never ran face mode
  online has no copy, and `ng serve` none at all. The phone capture dialog keeps loading them from
  `face-models/` (no bundle on phones).
- The downloaded data is saved per browser (same origin), so the scanner and the TV share one
  download when they run in the same browser on the same PC: model files and face data in the
  Cache API (`OfflineFaceService`), the local bundle and check-in queue in IndexedDB
  (`OfflineService`).

## Behaviour on both check-in pages
Online first, downloaded data as the fallback. The download is mandatory before face detection
starts, so the fallback is always there. A **slow** connection is treated like offline.

| Situation | Face recognition | Check-in | Label (bottom right / next to status) |
|---|---|---|---|
| Not downloaded (or face data from another model) | Off: face / auto mode can't start; "Download the event bundle on the event page to start face check-in. QR scanning works meanwhile." (link to the event page) | QR online as today | "Face check-in off — download event bundle" |
| Downloaded; server + engine reachable and **fast** | Face engine on the server (`/recognize?event_id=`) | API (as today) | "Face match: server" |
| Downloaded; connection **slow** | ArcFace in the browser on the downloaded face data | Local bundle; queued, synced in the background | "Face match: this device (slow connection)" |
| Downloaded; engine or network not reachable | ArcFace in the browser on the downloaded face data | Local bundle; queued, synced later | "Face match: this device" |
| Downloaded, offline, and the browser can't run the model | Off; "Face check-in isn't available on this PC. Please scan the QR pass." | Local bundle (QR) | "Face check-in off — use QR" |

- **What the main click fetches:** the event data (local bundle + face data, a few KB–MB) and
  the face engine (model files, ~180 MB). When the engine version saved in this browser is the same
  as the server's, the model download is skipped and **only the event data is updated**.
- "Reachable" = the server / engine answered within its timeout, not the browser's online flag.
- **Fast / slow** = the server's measured response time (Step 4d): median of the last 3 answers;
  fast below 800 ms, slow from 1500 ms or no answer within 5 s (10 s on the Face TV, its poll's
  timeout); in between the state stays.
- Switching is automatic both ways; a recognition or check-in in progress finishes on the path it
  started on. Back online or fast again → queued check-ins sync, then the page returns to the
  server path.
- **While slow, queued check-ins still sync in the background** (one at a time), so the server
  catches up without the admin waiting on each scan. The server stays the final say: a check-in
  it refuses on sync (e.g. already checked in at another door) is shown in the sync result.
- **Without a download, slow changes nothing:** check-ins keep going to the server (just slower),
  because there is no bundle to fall back to.
- **Keep the downloaded data fresh:** while online, re-download the event data in the background
  so the fallback knows late registrants and late confirmations (the model files stay cached):
  - **on every registration / attendance change pushed by the server** (SignalR: the scanner's
    `attendeesChanged$`, the TV's gallery change push), debounced ~2 s so a bulk confirm or CSV
    import is one download; one refresh at a time, a change during a refresh gets one more pass;
  - on page open and after a hub reconnect (missed pushes);
  - every 15 min as a safety net.
  Show the data's age. A refresh that fails keeps the saved copy (never clears it). Refreshes
  fetch **only what changed** (Step 4e: version check, `since`, photos by hash), never the whole
  bundle again.
- **Late registrants while on the bundle** (registered or confirmed after the last download): the
  bundle can't vouch for them. Offline QR today says "Not registered" or, worse, "This
  registration hasn't been confirmed yet." (`offline.service.ts:258`) for someone the server has
  confirmed. While on the bundle, these answers say the data may be old instead: "Not in this
  PC's data (downloaded 09:30) — check at the desk" (unconfirmed and not-found alike); nothing is
  queued. Face: an unknown face while on the bundle shows the same hint, not "Face not
  registered".
- **Face not ready:** a new face's ArcFace templates are made when the face is saved (Step 4a); if
  the engine was down then, the person is "not ready" in the bundle and uses QR until the backfill
  fills them in and the next refresh brings them.
- QR scanning never waits for the download.
- **Download event bundle ▾** sits on the **event page** only; **Import bundle ▾** on the event
  page and the scanner. The scanner and the TV read what was saved (same browser storage above),
  so the admin downloads or imports once, then opens either check-in page in the same browser.
  The check-in pages show the saved data's status and, when nothing usable is saved, a link back
  to the event page.
- The backend records every check-in and has the final say; offline check-ins are queued and synced.
- On-screen wording stays plain (no model names); the label states are mapped in code comments.

## Step 1 — Server-side embedding on submission ✅ Done (2026-12-01)
- [x] Engine `POST /api/v1/embed`: ArcFace embedding of the largest face in a photo.
- [x] API `FaceEngineClient` + `FaceMatcher`: duplicate-face check with ArcFace on My Account,
      admin user edit and guest registration; `FaceEmbedding` column caches each vector.
- [x] `AppDbContext` clears a cached vector when its photo or face changes.

## Step 2 — Small face capture on the phone ✅ Done (2026-12-01)
- [x] `FaceService`: stop loading `faceRecognitionNet`; `detect` drops `.withFaceDescriptor()`;
      remove `describe` and `distance` once the scanner no longer uses them (Step 6).
- [x] Capture dialog returns the photo only; its callers (`account.ts`, `user-form-panel.ts`,
      `public-event.ts`) send `FacePhoto` without `Face`.
- [x] Backend: the ArcFace check runs when `FacePhoto` is sent, not `Face` (`AuthController`,
      `UsersController`, `RegistrationsController` incl. CSV/bulk); "has face" reads `FacePhoto`.
      Keep the `FaceDescriptor` column for old rows (FaceMatcher / backfill still accept it).
- [x] Delete `public/face-models/face_recognition_model.*` (6.1 MB).
- [x] Tests: capture without descriptor saves the face and runs the duplicate check; removing a
      face clears `FaceEmbedding`.
- Depends on Step 6 (the scanner must stop matching with face-api first), or ship both together.

## Step 3 — Engine keeps faces per event ✅ Done (2026-12-01)
Today the engine holds one event at a time (`EnrollmentService._event_id`, one
`InMemoryVectorIndex`); `POST /faces/reload?event_id=` swaps the whole gallery, so two pages on
different events would replace each other's faces.
- [x] One in-memory index per loaded event (the disk store is already per event).
- [x] Load an event's faces from the API's saved templates (Step 4a `face-templates`, with
      `since` from Step 4e) instead of pulling every photo (`sync_gallery`); a reload fetches only
      changed people.
- [x] `POST /api/v1/recognize` and the TV frame/track path take `event_id` and match only that
      event; unloaded event → load it from the backend first.
- [x] `remove_finished_events` also drops finished events from memory.
- [x] Engine tests: two events loaded, each recognizes only its own people; TV stream/check-in
      queue still works per session.

## Step 4 — Engine endpoints for the offline download ✅ Done (2026-12-02)
- [x] `GET /api/v1/models` (manifest with sizes) and `GET /api/v1/models/{file}`: serve only
      `det_10g.onnx` / `w600k_r50.onnx` (`offline.py`).
- [x] The authenticated event bundle provides the person IDs, names, templates, match threshold,
      top-k, and model name. Engine gallery sync uses the keyed API route
      `GET /api/face-engine/events/{id}/templates`.
- [x] Face engine version in the `/models` manifest: a SHA-256 per model file (worked out once at
      engine start), so the browser compares versions, not just file name + size.
- [x] Long cache headers on the model files.
- [x] The engine requires `X-Face-Engine-Key` for the manifest and weight files. The app API
      streams these files through `/api/face-models` for users with the event confirmation
      permission. The app API supplies the server key. Browser requests use their existing session.

## Step 4a — Event face data saved once, never rebuilt on download ✅ Done (2026-12-01)
Today `GET /events/{id}/templates` calls `sync_gallery`: the engine fetches **every** registrant's
photo from the API and compares the bytes. It re-embeds only changed photos (`templates.npy` per
person on disk), but every press of the button still moves all photos API → engine.
The API already keeps an ArcFace vector per face (`FaceEmbedding`, computed when the face is saved,
cleared by `AppDbContext` when the photo changes, filled in by `FaceEmbeddingBackfill`). Use it as
the saved face data:
- [x] `FaceEmbedding` holds the **enrollment templates** (4 vectors: as taken, mirrored, darkened,
      low-res; `embed_enrollment_templates`) plus the model name, not one vector. Engine `/embed`
      returns them; the duplicate check uses the first (as taken). Existing single-vector rows are
      re-filled by the backfill (model name missing = stale).
- [x] New API endpoint `GET /api/events/{id}/face-templates` (admin): reads `FaceEmbedding` of the
      event's confirmed registrants (members + guests) straight from the database, with person_id
      `u{id}` / `g{token}`, name, model name, match threshold / top-k. No engine call, no photos.
- [x] Rows still without templates (engine was down when the face was saved) are listed in the
      response as "not ready" and fall back to QR until the backfill fills them in.
- [x] Browser downloads event data from this endpoint, not the engine's `/events/{id}/templates`.
      Once nothing calls the engine's `/events/{id}/templates` (callers today: API
      `FaceEngineTemplates` and the browser's `OfflineFaceService.downloadTemplates`,
      `offline-face.service.ts:45`), remove it with its `sync_gallery` call; the engine's own gallery
      keeps loading through `POST /faces/reload`. Today the local bundle's
      `faceData` comes from the engine through `Services/FaceEngineTemplates.cs`
      (`IFaceTemplateSource`): replace that source with the database read, or fold the endpoint
      into the bundle (`GET /api/events/{id}/offline-bundle`) so one request carries both.
- [x] Tests: adding / changing / removing a face updates the templates once; the endpoint returns
      them without calling the engine; a model change marks rows stale.

## Step 4b — Download progress dialog ✅ Done (2026-12-01)
- [x] "Download event bundle" (main click and every ▾ item) opens a dialog on the event page showing live progress per phase:
      "Event data: 2 registrations, 1 with face data", then "Face detector: up to date" or
      "Downloading face detector 63 % (113 / 180 MB)", then "Ready". Cancel button; closes itself on success.
- [x] Progress comes from the browser's own byte count while reading the download stream
      (`downloadModels` already reports `loaded / total`).
- No SignalR (decided 2026-12-01): every phase is measured in the browser; no server-side step
  is left to report once Step 4a lands.

## Step 4c — Two split buttons: "Download event bundle ▾" and "Import bundle ▾" ✅ Done (2026-12-02)
Venue internet may be too weak for a ~180 MB download. Admins prepare files where the internet is
good (office) and import them on the venue PC from a USB stick. The venue PC is still signed in
online (slow internet is enough for that); only the big download goes by USB.

**1. Download event bundle ▾** — event page only (where **Local bundle** is today,
`event-detail.html:94-102`):
- **Main click — both at once, straight into this browser:** downloads the event data (local
  bundle + face data) and the face engine model from the server and saves both in this browser,
  ready for offline / slow use. After the first download it fetches only event changes and missing or outdated model files.
- **▾ menu:**
  1. **Download event data** → saved in this browser and as a file
     `event-<id>-data-<yyyyMMdd-HHmm>.nxdata`
  2. **Download face engine model** → saved in this browser and as a file
     `face-engine-<model>-<sha8>.nxface`

**2. Import bundle ▾** — event page **and** scanner (the scanner's existing **Import bundle**
button, `scanner.html:186-199`, kept and given the ▾):
- **Main click:** **Import event data** (from a `.nxdata` file, or an old local bundle `.json`).
- **▾ menu:** **Import face engine model** (from a `.nxface` file).
- One shared import (in `core/`, used by both pages) so both pages refuse and report the same way.

The Face TV has neither button: it reads what was saved in this browser and links to the event
page when nothing usable is saved.

Rules:
- [x] Download items 1–2 download from the server (same progress dialog), save into this browser like the
      main click, then save the full file for another PC. A failed server download reports an error.
      Item 1 needs this event's data, item 2 the model only.
- [x] **Face engine model = ArcFace + face-api detector / landmarks:** `det_10g.onnx`,
      `w600k_r50.onnx` (from the engine's `/models`) and `tiny_face_detector_model` +
      `face_landmark_68_model` (`-weights_manifest.json` + `.bin`, ~0.55 MB, from the App's
      `face-models/`). The main click and ▾ item 2 download all of them into the Cache API
      (`OfflineFaceService`). The main click skips unchanged files. Menu item 2 fetches every file.
- [x] `FaceService` on the scanner / TV loads the detector + landmarks from the saved copy when
      there is one (face-api `loadFromWeightMap` from the cached manifest + `.bin`), else from
      `face-models/` as today. Face / auto mode needs them saved, like the ArcFace files
      (mandatory gate).
- [x] Engine file: one file, no new dependency — a small JSON header (format version, model name,
      file names, sizes, SHA-256 each) followed by the two `.onnx` files and the four face-api
      files. Import checks each SHA-256
      before saving; a bad or cut-off file is refused and nothing saved is replaced.
- [x] **Event data = today's local bundle** (`OfflineBundle`: event, sessions, members,
      registrations, form fields, `generatedAt`) **plus its `faceData`** (model name, threshold /
      top-k, people + templates from Step 4a). It must keep the registrations: offline **QR**
      check-in during an interruption depends on them, not only face check-in. The main click
      saves it too (`OfflineService.saveBundle` + `OfflineFaceService.saveTemplates`).
- [x] Import refuses: another event's file ("This file is for event X"), an unknown format. Face
      data made with a model other than the saved engine is kept but unused until the matching
      engine is imported ("Import the matching face engine model to use face check-in"); the
      rest of the bundle (QR check-in) works right away.
- [x] Import also accepts old local bundle `.json` files (same shape), so files already exported
      keep working.
- [x] Import order doesn't matter: event data imported before the engine is kept and becomes usable
      once the matching engine is imported.
- [x] Imported data counts as downloaded for the mandatory gate. Its age shows as usual ("Face data
      from 1 Dec 09:30"); the background refresh replaces it only after a successful online
      download.
- [x] Import reads the file as a stream with progress in the Step 4b dialog (`File.stream()`);
      download uses a Blob + object URL.
- [x] Event data files hold **biometric data**: the menu item warns ("Contains attendees' face
      data. Keep the file safe and delete it after the event."). See open question on encryption.
- [x] **Replace the old buttons** and move what they do into the two split buttons (checked 2026-12-01):

      | Old button | What it does today | Goes to |
      |---|---|---|
      | Event page **Local bundle** (`event-detail.html:94-102`, `downloadOfflineBundle()` `event-detail.ts:1280`, `downloadingBundle` signal) | `GET /api/events/{id}/offline-bundle` (policy `ConfirmRegistrations`); saves `offline-bundle-<slug or id>.json` (bundle **with** `faceData` from the engine, or without it when the engine can't be reached); toast "Local bundle: N members, N registrations, face data for N people (~N KB)" or "…, no face data (face recognition could not be reached)". Does **not** save into the browser. | Replaced in place by the split button; its job is menu item 1 |
      | Scanner **Import bundle** (`scanner.html:186-199`, hidden `<input type=file accept=.json>`, `importBundle()` `scanner.ts:1129`) | Reads the file; refuses a file without `event.id` / `registrations[]` ("That file is not a valid local bundle."), refuses another event ("That bundle is for a different event (\"<title>\")."); `OfflineService.saveBundle` (rest → IndexedDB, `faceData` → `OfflineFaceService.saveTemplates`); sets `this.bundle`, clears face-api `enrolled` / `guestFaces`; `refreshFaceDataStatus()`; message "Bundle loaded: N members, N registrations, face data for N people." Clears the input so the same file can be imported again. | **Kept** as **Import bundle ▾** (main click) on the scanner, and added on the event page |
      | Scanner **Download face data** (`scanner.html:172-184`, `downloadFaceData()` `scanner.ts:400`) | Online only; `downloadModels` (progress %) + engine `/events/{id}/templates`; "Face data saved on this PC: N people." | Removed from the scanner; event page **Download event bundle** main click (model + event data) / ▾ item 2 (model) |

      Keep in the new menu:
      - Item 1 keeps the summary toast, including the "no face data" case, and also saves into
        this browser (`saveBundle`). File name becomes `.nxdata`.
      - **Import bundle ▾** keeps both refusals and their messages and still accepts the old
        `.json`; the same import runs on both pages. On the scanner it still resets the page's
        in-memory bundle and re-checks the face data status (as `importBundle()` does today). An
        import on the event page reaches an open scanner / TV the next time it reads the saved
        bundle (on page open, and when face mode starts — `refreshFaceDataStatus()` / `getBundle`).
        Its ▾ **Import face engine model** re-checks the face data status the same way.
      - The scanner keeps refreshing the bundle into the browser **on page open**
        (`loadBundle` → `OfflineService.refreshBundle`, `scanner.ts:338`); the main click and the
        15-min refresh reuse `refreshBundle`, not a second download path. Only the face engine
        model is downloaded from the event page alone.
      - Scanner keeps its face data status line (`scanner.html:161-170`: "Face data: N people,
        <date>" / "No face data on this PC") and adds a link to the event page when nothing
        usable is saved. Same status + link on the TV.
      - No offline start for the event page: it is opened (signed in) while the server answers,
        like every page. If the connection drops while it is open, the downloads say "Connect to
        the server to download"; **Import bundle ▾** still works (it only reads a file).
      - The scanner and TV must **keep working through an interruption** once open: no reload
        needed, nothing that needs the server blocks QR or face check-in (today's scanner already
        ignores a failed `getEvent` and uses the saved bundle). A reload during an outage keeps
        working as today (service worker + saved session; see Decisions), as long as the session
        hasn't expired.
      - Who sees it: the event page is open to Admins and **Can confirm registrations** users
        (`confirmerGuard`), same as the bundle endpoint, so confirmers keep the export they have
        today. The scanner / TV that use the saved data stay admin-only.
      Keep the API `GET /api/events/{id}/offline-bundle`; the main click and item 1 use it.
- [x] Docs in the same change: `.claude/skills/admin-guide/reference.md`,
      `documentation/events.md`, `documentation/roles.md`,
      `documentation/display-photo-and-face-enrollment.md` (they describe both old buttons).
- [x] Tests: round trip (export → clear saved files and event data → import → same matches with fixture embeddings, QR check-in works offline);
      wrong event, corrupted engine file and truncated file are refused without touching saved
      data; an old `.json` bundle still imports.

## Step 4d — Connection speed ✅ Done (2026-12-02)
- [x] Scanner status pill shows **Online** / **Slow connection** / **Offline** from the server's
      response time: median of the last 3 attendance polls (every 5 s, no extra requests); fast
      below 800 ms, slow from 1500 ms or no answer within 5 s, unchanged in between
      (`core/connection-speed.ts`, `OfflineService.speed`).
- [x] Admin guide describes the **Slow connection** pill.
- [x] QR / barcode check-in: when slow and the bundle is saved, resolve and record the check-in
      from the bundle and queue it (`OfflineService`, same as offline today, `scanner.ts:996`);
      without a bundle keep calling the API.
- [x] Background sync while slow: keep `syncAll` running one item at a time; don't block scanning.
- [x] Face check-in: slow → browser ArcFace (Step 5) + bundle, label "Face match: this device
      (slow connection)"; fast again → engine.
- [x] Measure on more than the attendance poll: also time check-in / recognize requests (no extra
      requests), so a busy scanner notices a slow server quickly.
- [x] Face TV page: wifi icon at the left of the top toolbar (before QR / Face / Auto), on both the
      camera-on and the standby toolbar: green **Online**, amber **Slow connection**, red
      **Offline** (icon only; the state is in its tooltip / aria-label). Measured on the TV's
      existing engine check-in poll (`poll()`, no extra requests); no answer within its 10 s
      timeout counts as slow. Shares `OfflineService.speed`. Hidden in fullscreen with the toolbar.
- [x] Same switching rules on the Face TV page.
- [x] Tests: slow + bundle → check-in saved locally and queued for background sync. Slow
      without a bundle uses the API. A fast response resumes queued sync and API check-in.
      Both Scanner and Face TV routes are covered.

## Step 4e — Changes-only bundle refresh ✅ Done (2026-12-01)
Today every refresh is the **whole** bundle (`EventsController.OfflineBundle`, checked
2026-12-01): event, sessions, every registration and member, form, and face data. Photos are
inline `data:image/...;base64` strings and each is sent **twice** (`OfflineMemberDto.PhotoUrl` and
`OfflineRegDto.DisplayPhoto`), plus the banner. The face data comes from the engine, which first
pulls **every** registrant's photo from the API (`sync_gallery`). One new confirmation therefore
moves everyone's photos again, and the plan now refreshes on every change push. Fix, smallest first:
- [x] **Version check:** the bundle response carries an `ETag` (version of the event's data: max
      change time + row count); the browser sends `If-None-Match`; unchanged → `304`, nothing
      downloaded. Covers most 15-min / reconnect refreshes.
- [x] **Changes only:** `GET /api/events/{id}/offline-bundle?since=<generatedAt>` returns only the
      event / sessions / registrations / members / face templates changed since then, plus the
      list of current registration tokens so removed or cancelled registrations drop out. The
      browser merges it into the saved copy (`OfflineService.saveBundle` gets a merge path; face
      data merged in `OfflineFaceService`). Needs an `UpdatedAt` on `Registration` and `User`
      (set in `AppDbContext.SaveChanges` like the `FaceEmbedding` clearing) and on the event;
      migration. `since` older than the server can answer, or the saved copy missing → full bundle.
- [x] **Photos out of the bundle:** registrations / members carry a short photo hash instead of the
      image (drops the duplicate copy too); the browser keeps photos by hash in the Cache API and
      fetches only new or changed ones (`GET /api/events/{id}/photos/{hash}` or similar, admin /
      confirmer only). Offline: a missing photo shows the initials, check-in still works.
      The banner the same way.
- [x] **Face data from the database** (Step 4a): no engine call, no photo transfer; with `since`,
      only changed people's templates come down.
- [x] **Opening a check-in page loads only what changed** (checked 2026-12-01: today the scanner
      loads the whole bundle + `getEvent` with the inline banner on every open, and face-api data
      for every user when face mode starts; the TV loads `getEvent` and `engine.loadGallery`,
      which pulls every registrant's photo API → engine):
      - Scanner and TV read the event (title, welcome, banner, sessions, verify-only) from the
        saved bundle, which already carries it (`OfflineEventDto`, sessions), and refresh it with
        the version check / `since`; no separate `getEvent` on open (`scanner.ts:325`,
        `face-tv.ts:839`). A change pushed by the server (e.g. `verifyOnlyChanged$`) still applies
        at once.
      - The banner gets a hash like the photos and is fetched once.
      - face-api data (`faceDescriptors` / `eventGuestFaceDescriptors`) goes with Step 6.
      - The engine's face list loads from the database's saved templates (Step 4a, via Step 3's
        per-event load) and reloads only changed people, no photo pulls; `loadGallery` on TV open
        is then cheap.
      - Unchanged data → one small `304` request on open. `attendanceSummary` (counts, every 5 s)
        stays.
- [x] The full bundle stays for the first download, gallery repair and the `.nxdata` export (file
      = full bundle with photos inline, so a USB import is complete on its own).
- [x] Tests: unchanged → 304; one confirmation → `since` returns only that registration (+ its
      member / template / photo hash); a cancelled registration disappears after the merge; a
      changed photo is fetched once, an unchanged one never; old `since` → full bundle; merge
      result equals a fresh full bundle; reopening the scanner / TV with nothing changed makes one
      `304` request and no `getEvent`, banner or photo download.

## Step 5 — Shared browser ArcFace (`core/`, used by both check-in pages) ✅ Done (2026-12-02)
Port of `facerog-engine/app/ml/`, lazy-loaded only by the two check-in pages:
- [x] New dependency `onnxruntime-web` (WebGPU, WASM fallback), run in a Web Worker.
- [x] SCRFD detection: letterbox → `det_10g` → decode boxes + 5 landmarks → NMS (`detector.py`).
- [x] 5-point similarity-transform alignment to 112×112 (`aligner.py`).
- [x] ArcFace embedding, L2-normalised (`embedder.py`); cosine vs the event's templates with the
      engine's threshold and top-k (`matcher.py`).
- [x] Same steady / angled / "same person on N frames" rules as the engine's tracker.
- [x] Real ONNX models and the browser worker passed five variants of one local portrait:
      original, mirrored, dim, tilted, and smaller. Cosine 0.99987–0.99990 with matching
      identity and score within 0.01. Commands are in `frontend/web/scripts/arcface-parity.md`.

## Step 6 — Scanner page ✅ Done (2026-12-01)
- [x] Download button (`downloadFaceData`): saves the model files (first time only) and the
      event's templates in the Cache API (`OfflineFaceService`), with progress. *Superseded:* the
      logic moves to the event page's **Download event bundle ▾** (Step 4c); the button goes.
- [x] Model files already saved are skipped (`OfflineFaceService.downloadModels` compares file
      name + size with the saved manifest; only the small manifest is fetched).
- [x] Compare the face engine version (SHA-256 from Step 4) instead of name + size; same version →
      skip the model, download the event data only. Message: "Event data updated: N
      registrations; face detector up to date." vs "Event data and face detector saved on this PC."
- [x] Remove the scanner's **Download face data** button (`downloadFaceData()`; downloading moves
      to the event page). Keep **Import bundle** and make it the **Import bundle ▾** split button
      (click = import event data, ▾ = import face engine model; shared import from Step 4c). Keep
      the face data status line and add the link to the event page.
- [x] Mandatory: face and auto mode stay disabled until the download is saved and usable; QR
      mode works as before.
- [x] Shows whether the model is saved, how many people, and when the data was downloaded; refuses
      data made with a different model.
- [x] Face / auto mode, online first: the engine when reachable (`POST /api/v1/recognize?event_id=`
      with a camera frame up to 960 pixels wide); otherwise the shared browser ArcFace (Step 5)
      on the downloaded face data. Map `person_id` `u{id}` / `g{token}` to today's check-in calls.
- [x] Check-in, online first: API when reachable, else the local bundle and the existing
      `OfflineService` queue (today's QR path already does this, `scanner.ts:996`; face uses the
      same path).
- [x] Background event data refresh while online: on each `attendeesChanged$` push for this event
      (debounced ~2 s, one at a time), page open, hub reconnect, every 15 min
      (`OfflineService.refreshBundle`; failure keeps the saved copy).
- [x] Bundle answers for late registrants: `localCheckIn` "unconfirmed" / not found → "Not in this
      PC's data (downloaded <time>) — check at the desk", not queued.
- [x] Remove face-api matching (`bestFaceMatch`, `faceDescriptors` / `eventGuestFaceDescriptors`
      loading, the empty `enrolledFromBundle` / `guestFacesFromBundle` stubs) and the API
      endpoints `FaceDescriptors` / `GuestFaceDescriptors`.
- [x] `faceMatcher`: `'server'` when the engine answers, `'device'` when it doesn't and the data is
      downloaded, else off (today fixed `'device'` with face-api).
- [x] At most one engine request in flight (server is CPU only, ~80 ms/face).

## Step 7 — Face TV page ✅ Done (2026-12-01)
- [x] No download / import button: reads what the event page saved (shared `OfflineFaceService` /
      `OfflineService`); face detection doesn't start until it is saved and usable. Show the data's
      age ("Event data downloaded 2 h ago") and, when nothing usable is saved, the link to the
      event page.
- [x] Face recognition, online first: the engine when reachable (as today, frames streamed);
      otherwise the shared browser ArcFace (Step 5) on the webcam frames.
      Today the TV uploads a stream of still JPEGs to the engine (`grabFrame` → `POST
      /stream/frame`: 960 px, quality 0.92, up to 10/s, 2 in flight; `face-tv.ts:48-57, 627-671`),
      roughly 1–2 MB/s (not measured). It is the first thing to turn slow on weak venue internet,
      so the slow → browser switch matters most here: on the browser path **no frames are
      uploaded**, only check-ins.
- [x] Background event data refresh while online, same as the scanner, triggered by the TV's
      existing gallery change push (`GALLERY_CHANGE_DEBOUNCE_MS`, `loadGallery()`) and its 5-min
      gallery sync, so engine gallery and bundle refresh together.
- [x] Offline check-in queue (reuse / share `OfflineService`); TV shows "Checked in (will sync)",
      no double queueing.
- [x] QR check-in on the TV must work without the download and without the engine (today it goes
      through the engine's camera path).
- [x] `faceMatcher` (`face-tv.ts:252`, today fixed at `'server'`): driven like the scanner's
      (Labels).

## Labels
The `faceMatcher` signal already on both pages (`'server' | 'device'`) gets a third state `'off'`
and is driven by reachability and the download state above (today it starts at `'device'` on
the scanner, `scanner.ts:293`, and at `'server'` on the TV, `face-tv.ts:252`). Scanner: label next to the face status. TV: pill at the
bottom right of the camera feed.

## Testing
- Unit: bundle refresh on a change push (debounced, one at a time, failure keeps the copy); bundle
  answer for unconfirmed / unknown token = "check at the desk", not queued; capture without
  descriptor (Step 2); per-event galleries (engine); template endpoint;
  browser pipeline parity; gating (no download → face / auto mode disabled, QR works); switching
  (fast → server; slow + data → device; timeout + data → device; offline + no runnable model →
  off); offline
  queue + sync.
- Manual on a phone: capture a face on My Account and guest registration; check the network tab
  loads only the detector + landmark models (~0.5 MB).
- Manual gating: fresh browser → face mode disabled on both check-in pages (with the link) until
  "Download event bundle" on the event page; QR check-in works before the download.
- Manual USB flow: at the office save both files from the event page; on a venue PC with slow
  internet, sign in, open the event page or scanner, import the engine then the event data →
  face check-in starts on the scanner and the TV; import in the other order works too. Then pull
  the network: both pages keep checking people in.
- Manual re-download: press the button again with the same engine → network tab shows only the
  manifest + event data, no `.onnx`; replace a weight file on the engine → the model downloads again.
- Manual on a venue PC: download on the event page, open the scanner and the TV in the same browser, stop the engine,
  then pull the network, then restore both — check the label changes, people are still recognized
  on both pages, no check-in is lost or doubled, and people registered after the download get
  "Not in this PC's data — check at the desk".
- Manual late registrant: scanner and TV open online; register and confirm someone on another
  device → within a few seconds the saved data's time changes on both pages; pull the network →
  that person checks in by QR and face. Confirm someone else with the scanner offline → they get
  the "check at the desk" hint, not "not confirmed".
- Manual offline reload (production build): with the network pulled, reload the scanner and the
  TV → both open from the service worker and keep checking people in from the saved data.

## Before building / open questions
- **Session length on check-in PCs:** 8 h (`Jwt:ExpiryHours`) can end mid-event while offline,
  and the admin can't sign in again until the server answers. Options: longer sessions for the
  check-in pages only, a warning ("Signed out in 30 min — reconnect to stay signed in") with a
  silent renewal while online, or leave it and tell admins to sign in fresh before doors open.
  Also: a 401 on sync today signs the admin out (`auth.interceptor.ts`); the queue survives, but
  the scanner stops until the next sign-in.
- **Licence**: InsightFace weights are non-commercial research only (`facerog-engine/README.md`).
  Serving them to browsers is distribution, and the server use is commercial too. Confirm a
  commercial licence or switch weights first — blocks Steps 4–7.
- Venue PC power: can it run `w600k_r50` in the browser fast enough (WebGPU, RAM)? If not, use
  `buffalo_s` (`w600k_mbf`) — then the engine must produce templates with that model too.
- Online engine access: decide whether `/stream/*` and `/recognize` need authentication.
- Memory: how many events can the engine keep loaded at once on the server?
- **Event data file protection:** it holds attendees' biometric templates and can travel on a USB
  stick. Options: (a) plain file + warning (simplest); (b) passphrase-encrypted (WebCrypto
  AES-GCM + PBKDF2, no dependency; admin types it on export and import). A tampered file could add a
  face to someone's pass; a server signature (ECDSA, public key in the app) would stop that offline.
  Recommend (b) + signature before go-live; check with the Data Privacy officer.

## Change log
| Date | Change |
|---|---|
| 2026-12-01 | Plan created: ArcFace-only check-in on scanner and TV, server + offline paths. |
| 2026-12-01 | Goal widened: phone capture downloads only detector + landmarks (no descriptor); server extracts the ArcFace embedding on submission (Step 1, done); scanner's download button feeds offline ArcFace on both pages. Marked done: engine `/models` + `/templates`, scanner download button. Steps renumbered. |
| 2026-12-01 | Offline first on scanner and TV: downloaded data is used whenever present to cut network traffic; engine only when nothing is downloaded, plus one engine call per unmatched face; background template refresh. |
| 2026-12-01 | Button renamed "Download face detector" and made mandatory: no face detection on scanner or TV until downloaded (QR unaffected). Engine is no longer a main path, only for unmatched faces. Button added to the TV too. |
| 2026-12-01 | "Download face detector" = face engine + event data; same engine version in the browser → model skipped, event data only. Version = SHA-256 per model file in the manifest (today: name + size, already skipping). |
| 2026-12-01 | Step 4a: event face data comes from the saved `FaceEmbedding` (enrollment templates) in the database, updated only when a face is added or changed; no engine sync on download. Step 4b: download progress dialog; SignalR left as an open question. |
| 2026-12-01 | Progress dialog decided: browser-measured progress only, no SignalR. |
| 2026-12-01 | Step 4c: split button — main click saves engine + event data in the browser; menu downloads each as a file and imports each from a file, for venues with weak internet. Open question on protecting the event data file. |
| 2026-12-01 | Event data file = the local bundle + face data (keeps offline QR check-in). The menu replaces the event page's **Local bundle** and the scanner's **Import bundle** / **Download face data** buttons; old `.json` bundles still import. |
| 2026-12-01 | Button renamed **Download event data ▾** (local bundle + face data + engine). Flow changed to **online first, offline fallback**: server + engine while reachable, downloaded data when not; replaces the offline-first / "one engine call per miss" rules. Download stays mandatory before face detection. |
| 2026-12-01 | Step 4d: scanner status pill shows Online / Slow connection / Offline from measured server response times (done); slow will switch to the downloaded data like offline. |
| 2026-12-01 | Slow-connection rules written out: slow + downloaded data → bundle and browser ArcFace with background sync; slow without a download → API as before; Step 4d tasks and tests listed. |
| 2026-12-01 | Connection pill added to the Face TV page (done). "Start here" handoff section added for a fresh session: what's done but uncommitted, what's not started, suggested order, staged `face-engine.zip` warning; Step 4a notes today's `FaceEngineTemplates` source. |
| 2026-12-01 | Face TV connection indicator moved from the camera feed to an icon at the left of the top toolbar (camera-on and standby). |
| 2026-12-01 | Plan checked against the branch: handoff staging facts and scanner line refs corrected; storage split stated (Cache API: models + face data; IndexedDB: bundle + queue); TV's 10 s timeout noted; engine endpoints need a key (engine is cross-origin); engine `/templates` removed once 4a lands; TV `faceMatcher` task added. |
| 2026-12-01 | Goal restated: use the saved bundle when offline **or slow**. Button renamed **Download event bundle ▾**, the only import / export button: click = download event data + face engine model into this browser; ▾ = any one of download event data, download face engine model (each saved in the browser and as a file), import event data, import face engine model. |
| 2026-12-01 | Old **Local bundle** (event page), **Import bundle** and **Download face data** (scanner) checked: what each does today, its messages and checks, and where each goes in the menu written into Step 4c; scanner's existing bundle refresh on page open reused; open question on the event page. |
| 2026-12-01 | **Download event bundle ▾** moved to the **event page** (replaces **Local bundle** in place); the scanner loses **Download face data** and **Import bundle**, the TV gets no button. Both check-in pages read the saved data, show its status and link to the event page when nothing usable is saved. Event page must open offline (title from the saved bundle) so import works on a venue PC; confirmers keep the export (`confirmerGuard`). Open question on the event page removed. |
| 2026-12-01 | **Import bundle ▾** kept on the scanner and added to the event page: click = import event data, ▾ = import face engine model (one shared import). **Download event bundle ▾** (event page) now only downloads: click = both into this browser, ▾ = event data / face engine model as files. Scanner loses only **Download face data**; TV still has no button. |
| 2026-12-01 | Scope: not an offline app — sign-in and page loads need the server; pages opened online keep working through internet interruptions and slow spells. Dropped "event page must open offline" and "PC that was never online"; USB import happens on a signed-in venue PC with slow internet. |
| 2026-12-01 | Checked the app today: after one online sign-in the production build reopens / reloads the scanner offline (service worker + saved session), QR check-in uses the saved bundle (face check-in does not, see the next row), queue syncs later. Plan keeps that (reload during an outage works); 8 h session limit noted with an open question; offline-reload test added. |
| 2026-12-01 | "In short" summary added at the top: face-api dropped for recognition (ArcFace only: engine online, browser ArcFace offline / slow), face-api kept only for the capture pose check; USB export / import for slow venue internet. Noted that offline face check-in already returns nothing today (bundle has no face-api descriptors), so QR covers offline until Step 5. |
| 2026-12-01 | face-api detector + landmark models (~0.55 MB) added to the bundle as part of the face engine model (download, `.nxface` file, import); scanner / TV load them from the saved copy so face detection works with no network; capture on phones keeps loading them from `face-models/`. face-api still never matches. |
| 2026-12-01 | Late registrants: bundle refreshes on every registration / attendance push (debounced ~2 s), page open, hub reconnect and every 15 min; while on the bundle, unconfirmed / unknown passes and unknown faces get "Not in this PC's data (downloaded <time>) — check at the desk" instead of a refusal; faces not ready wait for the backfill. Tests added. |
| 2026-12-01 | Step 4e added: bundle refresh fetches only changes — `ETag` / 304 when unchanged, `?since=` delta with current-token list for removals (needs `UpdatedAt` on registrations / users / event), photos out of the bundle by hash (cached, fetched only when new), face data from the database (4a). Full bundle kept for first download, main click and `.nxdata` export. |
| 2026-12-01 | Step 4e widened to page open: scanner / TV read the event from the saved bundle (no `getEvent` on open), banner by hash, engine face list from saved templates with `since` (Step 3 item added, no photo pulls). Reopening with nothing changed = one `304`. |
| 2026-12-01 | Plan finalized for handoff: "Start here" rewritten (done / not started / watch out / order / per-step routine); Step 6 download button marked superseded by Step 4c; TV frame upload (still JPEGs, ~1–2 MB/s) noted in Step 7; engine key open question made concrete. |
| 2026-12-01 | Build pass: Steps 2, 3, 4a, 4b, 4e, 6, 7 done; 4, 4c, 4d, 5 left with an open test / check each (see "Start here"). `FaceEmbedding` holds `FaceEmbeddingData` (model, rules, vector, 4 templates); `UpdatedAt` / `FaceChangedAt` columns; bundle `ETag` / `since` / photo versions; engine per-event galleries from saved templates; `.nxdata` / `.nxface` files; scanner + TV switch server ↔ device; face-api only finds faces. |
| 2026-12-02 | Step 4c bundle tests passed. They cover model and event export/re-import, offline QR check-in, identical matches with fixture embeddings, legacy JSON, and rejection of invalid files. Started Step 4d. |
| 2026-12-02 | Step 4d completed. Scanner and Face TV switching tests passed. Queued check-ins retry when the API recovers, including recovery without a browser reconnect event. |
| 2026-12-02 | Step 5 completed. Five variants of one local portrait passed with the real browser worker and engine. Cosine similarity was 0.99987–0.99990. |
| 2026-12-02 | Step 4 completed. Model downloads require the face engine key behind the app API, with frontend, engine, and API authorization tests passing. |
| 2026-12-02 | Closed the plan at the user's direction. Recorded the dry run and retained the rollout verification and open production decisions. |
