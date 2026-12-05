# Item #2 · Event participant check-in images

Completed on 2026-12-04.

## Scope

An organizer can assign one check-in image to a participant in a specific event and decide whether Face TV displays check-in details with it. The same person can have different artwork in different events. A participant's main-event and sub-event registrations use the same assignment within that event.

`Registrations` already backs Attendance and holds one row per event or sub-event registration. Every row has an `EventId`. System user registrations set `UserId`, while guest registrations leave it empty and store their identity in the guest fields. The same person can have separate rows in several events. Store the image reference and overlay preference on `Registrations`.

## Implementation

- [x] Add a nullable `CheckInImageFile` column and a non-nullable `ShowOverlay` boolean column to `Registrations`. Default `ShowOverlay` to `true` for existing and new registrations. When an admin sets or clears an image or changes the overlay preference, update the participant’s active registration rows in that event together. Reuse the existing same-event grouping by `UserId` for accounts and by guest ID No. for guests. For a guest without a usable ID No., update the selected registration only. A new sub-event registration inherits both settings from an active sibling in the same event.
- [x] Add an admin-only **Check-in image** button to the **Event details → Attendance** action bar. Enable it when one or more attendees are selected. Open the Check-in image dialog for the open event and reuse the existing validated image storage. Authorize each upload and assignment against the selected attendee’s active registration in that event.
- [x] Scope Face TV's QR request to the open event. Read the image reference from the active registration that the QR or face check-in flow validates for the open event. Return the image reference and `showOverlay` for successful, already-recorded, and verified results.
- [x] Show the participant's complete, uncropped image on Face TV. With `showOverlay: true`, place the attendee name and check-in status outside the artwork so its embedded text stays visible. With `showOverlay: false`, show only the assigned artwork for the check-in display duration. Hide the extra portrait, attendee details, status, countdown, queue, camera preview, and operator controls during that display. Continue scanning and queuing check-ins in the background, then return to the normal TV view.
- [x] Use the event's default check-in image with the usual result details when a participant has no assigned artwork, the artwork is unavailable, or the scan does not resolve to a confirmed attendee. Use the existing result color when the event has no default image.
- [x] Include the image reference and `showOverlay` with each applicable registration in the existing Face TV offline bundle and export. Treat an omitted flag in older bundles as `true`. Use the registration update timestamp to refresh image assignments and overlay preference changes. Reuse cached image bytes by file ID and resolve the image from the checked registration in the open event’s bundle.

## Check-in image dialog

Show one row per selected participant. If the selection includes multiple sub-event rows for the same participant, show them once using the event’s existing attendee grouping.

| Column | Contents |
| --- | --- |
| Current photo | The participant’s existing profile or guest display photo. Show initials if there is no photo. |
| Full name | The participant’s displayed full name. |
| Check-in image | A single-file control with a drop zone and an **Upload image** button. Show the assigned image with a preview, controls to replace or remove it, and a **Show overlay** toggle that defaults to on. |

Selecting or dropping an image uploads a single file and automatically saves the assignment for that row after validation. Each row runs its own request and shows its own upload, saved, or error status. Preserve the previous assignment if an upload or save fails so the admin can retry that row. Save changes to **Show overlay** independently for that row. Preserve the chosen preference when an image is uploaded or replaced. Apply successful changes as they finish.

## Artwork

The dialog accepts ready-to-display artwork. For individual award images prepared from group slides, the intended artwork is the event backdrop with one centered portrait, the award title, the recipient’s printed name and role, and the applicable citation. A citation shared on the source slide can appear on each recipient’s image.

## Verification

- [x] Select one or several attendees, including a guest and an account holder, and verify the modal shows their current photos, full names, and individual upload controls. Verify selection of the same attendee in multiple sub-events produces one row.
- [x] Upload to one row and drop an image onto another. Verify each request carries one file, each successful assignment saves automatically to the intended attendee, and a failed row keeps its previous image.
- [x] Give the same account and guest different images in two events. Verify replacing or clearing an image in one event leaves the other event’s assignment intact, and that a QR pass for a different event is refused.
- [x] Check that face and QR check-in select the same artwork, that existing and newly added sub-event registrations share their event’s assignment, and that participants with similar names or shared contact details retain separate assignments.
- [x] Verify existing registrations and imported bundles without `showOverlay` display check-in details by default. Toggle **Show overlay** off and confirm Face TV shows only the award artwork for that attendee. Toggle it back on and verify the check-in details sit outside the image.
- [x] Check both overlay states online and offline. Verify another event’s preferences stay independent and that a missing or unreadable participant image still shows the normal fallback and check-in result.
- [x] Preview a widescreen award image with a long citation and verify that Face TV shows its edges and embedded text without cropping or covering them with the check-in result.
- [x] Verify the event default appears for missing, removed, or unavailable artwork and for unresolved check-ins. Verify the standby Presentation slideshow still follows its existing event configuration.
- [x] Verify offline playback and bundle export and import, including assignments that change after the first download.

## Verification run

- Development builds completed for the API and Angular app.
- The 21 check-in, participant artwork, and offline API tests passed against temporary SQL Server LocalDB databases.
- The 34 targeted Angular tests passed. Chrome checks exercised row uploads, per-row settings, error recovery, and Face TV with both overlay settings and an older bundle without the flag.
