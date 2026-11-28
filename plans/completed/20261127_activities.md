# Activities menu — Raffle & Nomination (admin only)

**Status:** ✅ Done (2026-11-27)

## Context

Organizers want event-side activities that use the people already in the system: a **raffle
wheel** (like wheelofnames.com / funraise raffle generator) and a **nomination vote**. The point of
building it in-house is pulling participants straight from user accounts and event attendees,
reaching them through the existing email/Viber/SMS channels, and keeping winners on record.
New admin-only menu **Activities** (optional, `menu.json` switch, **off by default**) opens one
page with Material tabs **Raffle | Nomination** (more tabs later).

## Decisions (from user)

- Identity of a participant = email. Sources: user by email, confirmed attendees of an event,
  external person (name + email, optional photo, optional gender).
- New optional **Gender** field (Male / Female / blank) on users and external participants. It is a
  third **optional user field** in `user-fields.json` (`"Gender": { "Enabled": false }` — off by
  default), handled exactly like Department / Job role: ignored on input and hidden when off.
  When on it appears on every user entry point: admin user master, My Account, public sign-up /
  registration pages, and CSV import/export. Raffle/nomination gender (alias + silhouette) uses it
  only when present, else neutral.
- Nomination: admin sets **max picks per ballot** (1..N) and **number of places** (1st, 2nd, …).
  Winner order = vote count; ties share a place.
- Live dashboard while open: one row per place, nominee hidden behind an anonymous gendered
  avatar + random **alias**, vote count shown live. Alias is stable while the same nominee holds
  the place and changes when another nominee takes it; aliases never match a name in the pool;
  male/female alias list by nominee gender, mixed list when blank.
- `menu.json` `"activities": false` by default.

## Defaults I chose (say if wrong)

- Spin is drawn **on the server** (crypto RNG, weighted by entries) so the record is trustworthy;
  the wheel animation lands on the returned entry. Multiple wheels = N distinct winners per spin
  from the one shared pool (a person can't win twice in the same spin).
- Prize picked in a dialog before each spin; prize has a quantity, decremented per winner; result
  reads "**X has won Y**". Prize optional.
- A raffle is saved as soon as it is created (default title `Raffle – 27 Nov 2026`); the Save/title
  dialog just renames it. Delete = confirm dialog (Cancel pre-selected).
- Nomination statuses: **Draft → Open → Closed** (reopen allowed). Public link works only when Open;
  Draft/Closed show "This nomination is no longer available."
- Voters = the nomination's participants (each gets a unique link). Self-vote refused.
- Invite channel (user decision): each user's own `NotificationChannel` via `MessageDispatcher` —
  Viber (or SMS) first, **falls back to email** on failure (also on a later Sinch failure report,
  via the saved email file); Both = mobile + email; Email = email only. External participants have
  no channel choice: email only.

## Data model (`backend/EventRegistration.Api/Models/Entities.cs`, `Data/AppDbContext.cs`) ✅ Done (2026-11-27)

One table family shared by both kinds so the participants table/component is the same and a
nomination can **copy participants from a raffle**.

- `User.Gender` `string?` `[MaxLength(10)]` (`Male` | `Female` | null). Constants class `Genders`.
- `Activity`: Id, `Kind` (`Raffle` | `Nomination`), Title (3–300), `Status`
  (`Draft|Open|Closed`; raffles stay `Draft`), `WheelCount` (raffle, 1–10), `MaxPicks`,
  `Places` (nomination, 1–10), CreatedAt, CreatedByUserId.
- `ActivityParticipant`: Id, ActivityId (cascade), UserId? (NoAction), Email (lower, unique per
  activity), Name, Phone?, Gender?, `PhotoUrl?` (external only; users read `User.PhotoUrl`),
  `Entries` int ≥ 1 (raffle weight), `Token Guid` (unique index, like
  `EventFeedbackRecipient.Token`), `InviteStatus` (Pending/Sending/Sent/Failed), SentAt,
  SubmittedAt.
- `RafflePrize`: Id, ActivityId, Name (≤200), Quantity (≥1), Awarded, SortOrder.
- `RaffleDraw` (winner record): Id, ActivityId, ParticipantId? (SetNull), WinnerName/WinnerEmail
  snapshot, PrizeId? + PrizeName snapshot, `SpinId Guid` (groups wheels of one spin), WheelIndex,
  DrawnAt, DrawnByUserId.
- `NominationVote`: Id, ActivityId, VoterParticipantId, NomineeParticipantId, CreatedAt; unique
  (Voter, Nominee). Submitting replaces the voter's set.
- Migration `dotnet ef migrations add Activities`.

## Backend ✅ Done (2026-11-27)

### Admin API — `Controllers/ActivitiesController.cs`
`[Authorize(Roles = Roles.Admin + "," + Roles.SuperAdmin)]`, `api/activities`.

- `GET ?kind=` list · `POST` create · `PUT {id:int}` title/settings · `DELETE {id:int}`.
- Participants: `GET {id}/participants`; `POST {id}/participants` `{ emails[] }` (users by email,
  unknown → error list); `POST {id}/participants/from-event` `{ eventId }` (confirmed
  registrations, skip deactivated, de-dupe by email as `EventFeedbackService.PrepareAsync`);
  `POST {id}/participants/external` `{ name, email, gender?, photo? }` (data URL check copied from
  `UsersController.cs:93-98`); `POST {id}/participants/from-activity/{sourceId}` (copy pool);
  `PATCH {id}/participants/{pid}` `{ entries }` (+/-); `DELETE {id}/participants/{pid}`.
- Raffle: prizes CRUD `{id}/prizes`; `POST {id}/spin` `{ prizeId? }` → server picks
  `WheelCount` distinct winners (weighted by Entries, `RandomNumberGenerator`), writes
  `RaffleDraw`s, bumps prize `Awarded`, returns winners (name, photo, prize, participantId);
  `GET {id}/draws` history. Remove-after-win uses the participant PATCH/DELETE above.
- Nomination: `POST {id}/open|close`; `POST {id}/invites/send` (all Pending) and
  `POST {id}/invites/{pid}/send` (resend); `GET {id}/live` → `{ submitted, total, places:[{ place,
  alias, gender, votes }] }` — **no ids/names while Open**; `GET {id}/results` (Closed only) →
  places with real name/photo, ties grouped.

### Services
- `Services/NominationService.cs`: send invites — copy the claim/send loop of
  `EventFeedbackService.SendPendingAsync` (`EventFeedbackService.cs:94-149`): link
  `{App:FrontendBaseUrl}/nomination/{token}`, `EmailTemplates.NominationInvite` +
  `MessageTemplates.NominationInvite` (HTML-encode title/name), `EmailRetryKinds.Message` (the retry sends the saved .eml; no new kind needed),
  `dispatcher.SendAsync(new Recipient(phone, channel), message, fallbackToEmail: true)` with the
  channel taken from `User.NotificationChannel` (Email when no phone / external); save `emailFile`
  for mobile-preferred so a later Viber failure also falls back to email. Test: Viber failure →
  email lands in `test/sent`. Ranking + alias logic here.
- Alias: built-in male/female/neutral name lists (`Models/NominationAliases.cs`); pick by hash of
  (activityId, place, nomineeId) skipping any alias whose first word equals a pool first/last name.
- Live push: after each submit, `IHubContext<NotificationHub>` →
  `Clients.Group(NotificationHub.AdminGroup).SendAsync("nominationChanged", activityId)` (pattern
  `NotificationService.cs:15-60`, try/catch + warn).

### Public API — `Controllers/PublicNominationController.cs`
`[Route("api/nominations")][AllowAnonymous][EnableRateLimiting("nomination")]` (copy
`PublicFeedbackController`). Add `/api/nominations` to the global per-IP limiter in `Program.cs`.
- `GET {token:guid}` → `{ title, status, maxPicks, nominees:[{ id, name, hasPhoto }], myPicks[] }`;
  non-Open → `{ status }` only (no pool).
- `GET {token:guid}/photos?ids=1,2` → `{ id: dataUrl }` (lazy, for Show all / per-row toggle).
- `POST {token:guid}` `{ nomineeIds[] }`: Open only (else 409 "no longer available"), 1..MaxPicks,
  distinct, in pool, not self; replaces votes, sets SubmittedAt; email/phone never returned.

### Gender (optional user field, follow the Department / Job role path end to end) ✅ Done (2026-11-27)
- `user-fields.json`: add `"Gender": { "Enabled": false }`; `Models/UserFieldOptions.cs` +
  `Services/UserFieldCatalog.cs` (`CleanGender`: `Male|Female` matched ignoring case, else null;
  dropped when disabled).
- `Dtos.cs` user create/update/account/sign-up/guest DTOs and user DTO outputs; `UsersController`
  (create, update, CSV import + export column), `AuthController` (sign-up, My Account).
- Frontend: `core/user-fields.service.ts`, `core/models.ts`, `users/user-form-panel`,
  `users/user-import-dialog.ts` + export in `users.ts`, `account`, sign-up / public registration
  pages (grep every Department usage and mirror it — including any page that currently lacks it).
- Tests: extend `UserFieldCatalogTests` (disabled ignored, enabled saved, bad value refused, CSV
  round-trip). Docs: `validation.md` row, `configuration-and-publishing.md`, `deployment.md` /
  `demo-and-config.md` user-fields lines, admin/participant guides.

## Frontend (`frontend/web/src/app`) ✅ Done (2026-11-27)

Layout (user decision): like the Mail Planner — pill tabs **Raffle | Nomination**; the saved list
is a side card on the right, the wide panel on the left is the picked entry, or a blank
"New raffle / New nomination" entry when nothing is picked (stacks below 1100 px).

- Menu: `'activities'` in `MENU_IDS` (`core/config.ts:43`), `"activities": false` in
  `public/menu.json`, row in `documentation/menu-config.md`, `core/menus.spec.ts`.
- Route `activities` → `canActivate: [menuGuard('activities'), adminGuard]` (`app.routes.ts`);
  admin card in `pages/home/home.ts` `byRole()` with `menu: 'activities'`.
- `pages/admin/activities/activities.{ts,html,scss}`: `mat-tab-group` like
  `event-detail.html:186` (Raffle | Nomination, lazy via `selectedTabChange`).
- `shared/avatar/` small component: photo → img, else initials, `anonymous` input → gendered
  silhouette (`public/avatars/anon-male.svg|anon-female.svg|anon.svg`). Replaces nothing existing.
- `shared/activity-participants/`: table (avatar, name, email, gender, entries +/- for raffle,
  invite status for nomination, remove); toolbar: add by email (`mat-autocomplete` copy of
  `team.html:138-152` over `api.contacts()`), add event attendees (event `mat-select` as
  `dashboard.html:73-93`), add external (dialog: name, email, gender, photo picker copied from
  `account.ts:140-185`), copy from another activity.
- `pages/admin/activities/raffle/`: saved raffle list + editor (title/Save dialog, wheel count
  +/-, prizes list with quantity, participants, winners history). `raffle-wheel` component: SVG
  wheel, one slice per entry (weighted), N wheels side by side, spin animation to the server's
  winner. Spin → prize select dialog → spin → winner dialog: avatar, "X has won Y", buttons
  **Remove 1 entry**, **Remove all entries**, **Close** (no-op).
- `pages/admin/activities/nomination/`: list + editor (title, max picks, places, status
  Open/Close with confirm, participants, Send links / per-row resend, live dashboard while Open,
  **Show winners** button when Closed → podium with names/photos).
- Live: `nominationChanged$` Subject + `conn.on` in `core/realtime.service.ts:116-131`, notice
  type in `core/models.ts`; dashboard refetches `/live`.
- Public `pages/nomination/nomination.{ts,html,scss}`, route `nomination/:token` (no guard, like
  `feedback/:token`): names only by default; top toggle **Show all** loads all photos; per-row
  avatar toggle loads one; pick up to MaxPicks; Submit / Update; closed → "This nomination is no
  longer available."; invalid → like `event-feedback.html`.
- API methods + DTOs in `core/api.service.ts` / `core/models.ts`.

## Docs (same change) ✅ Done (2026-11-27)
`.claude/skills/admin-guide/reference.md` (Activities), `.claude/skills/participant-guide/reference.md`
(nomination link), `.claude/rules/validation.md` (Gender, activity title, picks, places, entries,
prize), `documentation/menu-config.md`, `.claude/rules/deployment.md`/`demo-and-config.md` menu
note if needed.

## Steps
- [x] 1. Gender optional user field (`user-fields.json`, off): entity, catalog, DTOs, controllers,
  every user entry form, CSV import/export, docs, tests
- [x] 2. Activity entities + migration
- [x] 3. ActivitiesController participants + raffle (spin, prizes, draws) + tests
- [x] 4. Nomination: open/close, invites via MessageDispatcher, live/results, aliases + tests
- [x] 5. PublicNominationController + rate limits + tests
- [x] 6. Frontend menu/route/home card, avatar + participants shared components
- [x] 7. Raffle tab + wheel
- [x] 8. Nomination tab + live dashboard + public page
- [x] 9. Docs + Playwright spec for public nomination page layout

## Verification
- `dotnet test backend/EventRegistration.Api.Tests` — new `RaffleTests` (weighted distinct
  winners, prize decrement, draw recorded, remove 1/all), `NominationTests` (Draft/Closed refuse,
  edit replaces votes, max picks, self-vote 400, live hides identity, results only when Closed,
  invite goes through dispatcher → `test/sent`), `UserGenderTests`.
- `npm test` (menus.spec) and `ng build`.
- `verify` skill: run API + web, turn `activities` on in `menu.json`, create raffle with event
  attendees + external, 2 wheels, spin with prize, remove entry; nomination: open, send links
  (outbox), open link, vote, see live dashboard update, close, reveal winners; check closed link
  message and Show all / per-row avatar toggles.

## Change log

| Date | Change |
|------|--------|
| 2026-11-27 | Plan created and approved |
| 2026-11-27 | Step 1 done: Gender user field (off by default) on user master, My Account, sign-up / team-registration page, CSV import/export; migration `UserGender`. Users list table has no Gender column (not asked). |
| 2026-11-27 | Step 2 done: `Activity`, `ActivityParticipant`, `RafflePrize`, `RaffleDraw`, `NominationVote` + migration `Activities`. Only Activity cascades; vote→participant FKs NoAction; draws keep plain ParticipantId/PrizeId (record survives removal). |
| 2026-11-27 | Step 3 done: `ActivitiesController` (CRUD, participants by email / event / external / copy, entries +/- where 0 removes, `GET {id}/photos`, prizes, spin, draws) + `RaffleTests`. Event import skips registrants without email; an external email that belongs to a user is refused (409). |
| 2026-11-27 | Step 4 done: `NominationService` (send links by each user's channel with `fallbackToEmail: true`, externals by email; live board with stable aliases; dense ranking, ties share a place), `NominationAliases`, open/close/invites/live/results endpoints, `NominationTests`. Open needs ≥ 2 people, picks ≤ people − 1, places ≤ people; picks can't change while open. Hub event `nominationChanged` (activity id) goes out on open/close; ballots will push it in step 5. |
| 2026-11-27 | Bug fix found while building step 4: `EmailRetryDispatcher` now sends a saved `.eml` whatever the retry kind. A late Viber failure of a feedback link (kind `FeedbackRequest`, no registration) was dropped as "registration cancelled" and the email never went out. Test in `SinchWebhookTests`. |
| 2026-11-27 | Step 5 done: `PublicNominationController` (GET ballot without the voter and without contact details; GET photos on request; POST replaces picks in a transaction and pushes `nominationChanged`), own `nomination` rate policy (60/min per IP+path) and a 600/min per-IP cap (a venue may vote from one Wi-Fi address), `PublicNominationTests`. Deactivated users can't vote and aren't on the ballot. |
| 2026-11-27 | Step 6 done: `activities` menu id (off in `menu.json`), route `admin/activities` (menuGuard + adminGuard), Home card (Admin), models + `ApiService` methods, `RealtimeService.nominationChanged$`, `shared/avatar` (+ `public/avatars/anon*.svg`), `shared/activity-participants` (+ outside-person dialog), page `pages/admin/activities` with tabs and `activity-browser` (pick / new / rename / delete). Outside-person gender shows only while the Gender user field is on. Steps 7–8 put the raffle / nomination editors under the browser. |
| 2026-11-27 | Step 7 done: `raffle-editor` (wheels +/- up to 10, prizes with quantity, people, winners history), `raffle-wheel` (SVG, one slice per entry dealt round-robin, names hidden over 60 slices, CSS spin to the server's winner), `wheel-math` + spec, prize picker (prize needs one left per wheel; No prize), winner dialog (avatar, "X has won Y", Remove 1 entry / Remove all, Close does nothing). Not yet checked in a browser. |
| 2026-11-27 | Step 8–9 done: page redone like the Mail Planner (pill tabs; saved list on the right with delete per row; wide panel = picked entry or blank New entry with optional title). `nomination-editor` (picks 1–50 / places 1–10, Open voting / Close voting with confirm / Open again, Send links (count not sent), live board with hidden avatars + aliases refreshed by `nominationChanged`, Show winners podium when closed). Public page `nomination/:token` (names only, per-row photo or Show all photos, one pick swaps, Submit / Update my vote, closed and invalid states). Docs: admin guide §7a, participant guide §10, validation rows. `e2e/anonymous/nomination.spec.ts` + `nominationTokenFor` outbox helper. |
| 2026-11-27 | Raffle Play (user request): the editor wheel is a preview only (no Spin). Each saved raffle has a Play button beside Delete that opens `raffle-play` full screen (dialog filling the window + browser full screen where allowed): wheel(s), prizes to pick (first with enough left pre-picked, No prize), Spin, winner card. Prize picker dialog removed. Editor and list reload after Play closes. |
| 2026-11-27 | Play fixes (user report: wheel stopped, no winner): the wheel waited a fixed 5.2 s timer while the "reduce motion" CSS cut the spin to 0.6 s. `spinTo(id, ms)` now resolves on `transitionend` (timer as backup) and the reduced-motion overrides are gone from the stage. Added (-) Spin (+) duration (5 s default, 2–30), Prizes / Winners tabs, and an in-stage winner reveal with canvas fireworks + confetti, pop-in cards and a glowing avatar; `winner-dialog` removed. |
| 2026-11-27 | Winner card enlarged (congratulations line + claim note, no name overlap) and stage buttons kept gold/white over the theme's `!important` button colours. Records protected (user request): deleting a prize anyone won and removing a person who won both return 409; a winner set to 0 entries stays on the list off the wheel. Participant DTO `HasWon` (Won tag, remove/delete disabled with a tooltip). Tests in `RaffleTests`. |
| 2026-11-27 | Nomination Play (user request): play icon on every saved entry; for a nomination it opens voting (`POST open`) and shows `nomination-play` full screen (live board, voted progress, refreshed by `nominationChanged`); closing only hides it. Add-by-email accepts `*@company.com` (every active user at that domain; bad domain 400, none found listed in `notFound`); test in `RaffleTests`. |
