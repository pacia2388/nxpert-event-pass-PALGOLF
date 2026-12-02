# Preserve animated GIFs in Mail Planner email

Status: Done.  
**Created** 2026-12-02  
**Completed** 2026-12-02

## Outcome

An admin can choose an original `.gif` with **Insert image** under **Days & messages**. The GIF stays at the chosen position in that day's email body, retains its frames, timing, and loop behavior, and plays in supported recipient mail clients. Each day can use its own countdown GIF.

The editor previously converted GIFs to static PNGs, and the server serialized inline images as `image/png`. The implementation preserves GIFs through upload, preview, draft editing, and delivery.

## Implementation

### Compose and preview (done 2026-12-02)

- [x] Enable GIF preservation in Mail Planner's use of the shared rich-text editor. When **Insert image** receives a GIF, read the original bytes, check the configured image limits, and create a GIF data URL for the editor. Keep the PNG conversion for existing still-image formats.
- [x] Update the shared rich-text helpers, including the image allowlist, serialization, byte counting, and read-only rendering, so GIFs survive editing and review. Preserve a pasted GIF when the clipboard supplies GIF bytes. Keep support for the existing PNG content in saved plans and previews.

### Save and deliver (done 2026-12-02)

- [x] Update `InvitationMessageBuilder.RenderBody` and `EditableBody` to round-trip both inline PNGs and GIFs. Carry the verified MIME type with each image alongside its bytes and content ID. Validate the GIF signature, structure, and dimensions on the server using a bounded check. Apply the current image count, per-image, total image, and email size limits. Keep the inline source allowlist limited to supported image data URLs.
- [x] Update `EmailService` to add GIFs as `image/gif` linked MIME resources, with inline disposition and the content ID referenced by the body HTML. Use the existing saved `.eml` for scheduled and immediate sends. Check message rebuilding for reminders and retries so those paths keep the same GIF bytes and MIME type. Exercise ordinary attachments, PNGs, QR images, and the invitation composer through the shared code.
- [x] Retain the current draft HTML and stored email fields.

## Verification

- [x] Add focused frontend coverage for inserting a GIF, keeping its original bytes through serialization and review, enforcing limits, and continuing to display saved PNG content. Run `npm test -- --watch=false` from `frontend/web`.
- [x] Add backend coverage for GIF and PNG round-trips, malformed and oversized GIF rejection, and a stored email reopened for delivery. Inspect the decoded GIF bytes, `image/gif` MIME type, inline disposition, and matching HTML content ID. Run `dotnet test --project EventRegistration.Api.Tests` from `backend/` to use its configured test runner.
- [x] Update the admin guidance for inserting animated GIFs and the behavior when recipient mail clients disable animation.

## Deployment and manual verification

The plan was closed at the user's direction. Deployment and playback in management's mail client were unverified at closure.

- Deploy the API and frontend together. For drafts containing a flattened countdown image, reinsert the original GIF after deployment.
- In a test environment, extract `countdown-1-day.gif` from the supplied ZIP. In **Mail Planner**, create an email plan, choose **Days & messages**, and use **Insert image** to place the GIF between two text lines. Use **Save draft**, reopen the plan, and confirm the GIF animates in the editor and a review preview. Add a second send day with a different GIF.
- Schedule both sends to a test mailbox and open them in the mail client management uses. Each received message should play the matching GIF in the body at the intended position and loop with the original timing. Also exercise **Send immediately** with a single-day test plan.

## Change log

| Date | Change |
| --- | --- |
| 2026-12-02 | Created the implementation plan. |
| 2026-12-02 | Started implementation. |
| 2026-12-02 | Implemented inline GIFs and verified the full frontend suite, focused backend suites, and all six source GIFs. The backend integration test verified byte-for-byte preservation in the generated message and in a retried reminder. |
| 2026-12-02 | Extended inline GIF support to event invitations. Tests verified the preview and the original GIF bytes in a scheduled invitation after editing. |
| 2026-12-02 | Closed the plan at the user's direction. |
