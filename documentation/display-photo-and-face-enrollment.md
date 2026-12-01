# Display photo and face-recognition photo

Two pictures, stored and used separately:

| Picture | Stored in | Used by |
|---------|-----------|---------|
| Uploaded display photo | `User.PhotoUrl` (account) / `Registration.GuestPhoto` (guest) | Welcome screen, check-in result, pass, TV — or the initials avatar when there is none |
| Face-recognition capture | `User.FacePhoto` / `Registration.FacePhoto` (+ its ArcFace data in `FaceEmbedding`) | Recognition only (engine and offline browser matching) — never shown to anyone |

## Behaviour

- Uploading or changing the profile / display picture writes only `PhotoUrl` / `GuestPhoto`.
- Capturing a face sends only the photo (`facePhoto`): the phone finds the face and checks it is
  clear, close and front-facing with face-api's detector + landmarks (~0.5 MB), and works out no
  descriptor. The server works out the ArcFace data from the photo. It never replaces the uploaded
  picture; removing the face (`facePhoto: ""`) clears `FacePhoto` and `FaceEmbedding` while keeping the picture. "Has face" requires a stored `FacePhoto`.
- The engine's photos (`GET api/face-engine/events/{id}/people/{personId}/photo`, and the older
  `.../gallery`) use only the stored camera capture. Older accounts and guests with only an uploaded
  picture or a legacy descriptor need a new camera capture for face check-in.
- QR, barcode, Auto and Face check-in / verify-only results use the API's display photo
  (`Registration.DisplayPhoto` → `CheckInResult.PhotoUrl`). The TV waits for that result and
  never uses the engine's recognition image as the fallback; with no display photo it shows the
  avatar/initials state.
- Offline registration queues the display picture and the face capture separately
  (`displayPicture`, `facePhoto`), and a refreshed local bundle carries each guest's display
  photo (`OfflineRegDto.DisplayPicture`, fetched by `PhotoVersion`) so offline check-in shows the
  right picture.
- A face already registered to another person is rejected (account, admin and guest flows). The check uses
  the face engine only (`FaceEngine:BaseUrl`, `POST /api/v1/embed`, ArcFace): the new face photo is compared
  with every stored face photo. `FaceEmbedding` holds the face's ArcFace data as JSON
  (`FaceEmbeddingData`: engine model, match threshold, top-k, the duplicate-check vector and the 4
  enrollment templates check-in matches against — as taken, mirrored, darkened, low-res): saved
  with the face (profile page, admin user form, guest registration, offline registration sync) and
  cleared when the face capture changes (`AppDbContext`, which also stamps `FaceChangedAt` / `UpdatedAt`).
  Missing rows, rows from before the templates (a bare JSON array) and rows from another engine
  model are filled in from the stored photo by `FaceEmbeddingBackfill` (at start-up, then every
  10 minutes; it waits and retries while the engine is down). A photo with no detectable face is
  stored as `[]` and skipped. While the engine can't be reached, a face can't be
  registered (HTTP 503, "The face check is unavailable right now").

## Deploying this change

The migration `SeparateRecognitionAndDisplayPhotos` adds two nullable columns
(`Users.FacePhoto`, `Registrations.FacePhoto`); it does not rewrite existing photos. Deploy the
API and web app together, restart the API, then refresh open TVs and download a fresh local
bundle. An upload that an older build already overwrote with the face still cannot be recovered —
the person needs to upload their display photo again.
