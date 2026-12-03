# Nomination loading and deferred participant photos

- [x] Reuse the activity browser’s initial loader, saved-list spinner, retry, and selection cancellation for nominations. Fetch details and the roster in parallel. Load the live or final board for open or closed nominations. A draft opens with its settings and roster.
- [x] Populate the nomination editor from the initial responses. Keep the loader through editor preparation, then show the roster with initials. Schedule participant photos after the editor is usable and cancel stale work on switching or roster refresh. Keep the existing voting and winner reveal behavior.
- [x] Verify fast switches, board and photo timing, initial error retry, and the existing raffle and nomination flows. Use the 1,000 synthetic guests in the dedicated local nomination for a browser roster check.

## Verification on 2026-12-03

- The production build, ESLint for the changed files, and all 423 frontend tests passed.
- Chrome checks confirmed the nomination loader stays visible while the initial board response is pending and clears with the photo response held. Raffle checks covered a fast switch and a scrolled mobile viewport.
- The local API confirmed 1,000 synthetic guests in **Nomination Performance Test — 1,000 Guests (2026-12-03)**, nomination **#17**. This roster has zero participant photos.
- In five headless Chrome runs per production build, replaying the same 1,000-person roster with fixed response delays, median time from selection to a usable roster was 353 ms before and 361 ms after. One updated run took about 2.3 seconds. A separate fixture verified the photo request came after the usable roster.

