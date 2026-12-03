# Delay raffle photos and handle raffle switching

## Goal

Show a loader from the moment a raffle is selected until its initial data has been fetched and the editor has finished preparing it for display. Keep the saved-raffle list available for switching. Show the loaded raffle with initials first, then fetch participant photos in the background using the current API. The local storage and sync queue plan stays deferred.

## Current behavior

- `ActivityBrowserComponent.pick()` sets the selected raffle when its details request completes. If the user picks another raffle before that response arrives, an older response can still replace the latest selection.
- The raffle editor loads the roster and history separately. The roster contains a `hasPhoto` flag. `ActivityParticipantsComponent` starts `GET /api/activities/{id}/photos` as soon as it receives the roster. The endpoint returns all available photos in one response, and avatars can show initials while those photos are unavailable.

## Implementation

- [x] **Show an initial loader in the editor panel.** In the raffle path of `activity-browser.ts` and `activity-browser.html`, highlight the requested raffle and show a spinner with an accessible loading status as soon as it is selected. Keep the saved-raffle list interactive and replace the previous editor while loading. Use the existing details, roster, and draw-history endpoints, fetching them in parallel where practical and sharing the results with the editor to avoid duplicate requests. Keep the loader visible after the responses arrive while the editor applies the selected raffle's details and prizes, prepares the participant rows and entry totals, builds the wheel preview, and prepares the winner history. Clear it when the current editor is ready to display and use, including valid empty results. Photos are excluded from this readiness check. If an initial request fails, replace the spinner with an error and a retry for the selected raffle.
- [x] **Let the latest selection control the panel.** Track each new selection or retry separately, including a switch from A to B and back to A. Cancel the previous selection's outstanding reads, scheduled photo work, and in-flight photo request when the user switches, clears the selection, or leaves the tab. Check that every response still belongs to the current selection before applying it or changing the loader. Repeated clicks on the same pending raffle can share its load. Keep already-submitted edits associated with the raffle they targeted so late responses cannot switch the editor.
- [x] **Load photos after the roster is usable.** Clear previous avatars on a switch. Render the current roster with initials and enable its controls once the initial loader ends. Schedule the existing photo request after the roster has rendered and the browser has had an opportunity to paint. Skip the request when no participant has a photo. Apply the same scheduling after imports or external participant additions, with a request identity for each roster load so an older response cannot overwrite newer avatars. A photo error leaves the available avatars or initials and the editor stays usable. Photo requests do not control the initial loader.
- [x] **Keep the existing API and verify the scope.** Limit the new selection handling and photo scheduling to the Raffle tab. Verify the shared components' nomination paths and the raffle winner reveal. Measure time to a usable roster separately from time to photos loaded, before and after, with about 200 participants and 500 entries on the same browser and network profile. The existing photo endpoint still transfers the full photo map.

## Acceptance checks

- Click A, B, then A again with responses deliberately arriving out of order. The loader follows the last A request and only its details, participants, history, and photos appear. Earlier responses cannot hide the loader or restore an old selection.
- Hold the details, roster, and winner-history responses in turn, then simulate a delay in preparing the editor after the responses arrive. The spinner stays visible through both fetching and preparation and clears once the selected raffle's editor is usable. The saved-raffle list remains clickable throughout. An empty raffle opens normally after loading, and a failed initial request offers a retry.
- Hold or fail the photo response. The loader clears when initial data preparation finishes, even with the photo response pending. The roster opens with initials and usable entry controls. A successful photo response fills the matching avatars. A photo-free roster sends no photo request.
- Switch raffles or leave the Raffle tab during a scheduled or in-flight photo request. Verify that the old photo work is canceled or any late response is discarded. Repeat after reloading the same raffle's roster following an import.
- Compare the browser waterfall and timings with the 200-person raffle and report when the roster becomes usable and when photos appear.

## Verification on 2026-12-03

- Production Angular build, ESLint on the edited files, and all 419 frontend tests passed.
- Browser checks with fixture responses covered rapid A → B → A switching, cancellation during a pending photo request, leaving the Raffle tab, opening the nomination roster with photos, and revealing a raffle winner with a photo. The editor history refreshed after Play closed.
- Five headless Chrome runs per build used the same synthetic 200-person roster, 500 entries, and mocked API response delays. Times are medians measured from the raffle click.

| Measurement | Before | After |
| --- | ---: | ---: |
| Roster usable | 371 ms | 319 ms |
| All photos displayed | 630 ms | 683 ms |
| Photo request start relative to roster readiness | 119 ms before | 15 ms after |
| Photo response size | 2,227,693 bytes | 2,227,693 bytes |

