# NXPass — Administrator Guide

For organizers who create events, manage users, confirm registrations, check attendees in,
and review results. (Participants have a separate guide: **PARTICIPANT-GUIDE.md**.)

> **Signing in:** open the app URL and sign in with your **username or email** and password.
> Admins land on the **Home** screen. The demo admin account is `admin@demo.com` / `Admin123!`.

> **How registration works:** registrations are **not** confirmed automatically. A new
> registration is **Pending** and **no entry pass is sent yet**. An admin (or a user granted the
> confirmation permission) **confirms** it — only then is the **confirmation with the QR entry
> pass** (and, for online events, the **meeting link + calendar invite**) sent. Only a confirmed
> pass can be checked in.

---

## 1. Getting around

### Home screen

After signing in you see **Home** — a set of module cards. Click a card to open it. The tabs
above the cards (**All**, **Events**, **Operations**, **Admin**, **Account**) filter them.

| Card | Opens |
|------|-------|
| **Dashboard** | Insights & KPIs |
| **Events** | Create and manage events |
| **Browse Events** / **My Events** | The participant view (your own registrations) |
| **Meal Scanner** | The meal-stub scanner |
| **Users** | The User Master (accounts) |
| **Settings** | System configuration |
| **My Account** | Your profile and password |

Some cards may be missing: an installation can switch menus off for everyone (Dashboard, Calendar,
Mail Planner, Meal Scanner, Users, Teams, My Team, Voucher). A switched-off page also sends you
back to Home if you open its link. Events, Browse Events, My Events, the check-in scanner, My
Account and Settings are always there. If no card is left, Home says "No modules are available."

The **Home** button (top-left of the green header) always brings you back here. On the right
of the header: the **notifications bell** and your **name badge** (click it for **Edit
account**, **Install app**, and **Sign out**).

### Notifications

The bell shows live notices — e.g. **New registration** / **New guest registration** for your
events. Click one to open the event; use **Mark all read** or **Clear** to tidy the list.

### Messages and confirmations

- Results of your actions appear as a small card in the top-right corner (green = success,
  red = error, amber = warning). Hover over it to keep it on screen; click **✕** to close it.
- Anything that can't be undone (deleting a user or event, cancelling registrations,
  discarding unsaved changes) asks first in a confirmation window. **Cancel** / **Keep** is
  pre-selected, so pressing Enter by accident never confirms a delete.

### Install as an app

On phones and tablets a banner offers to **Install NXPass** for quick access and offline
check-in (on iPhone/iPad: tap **Share → Add to Home Screen**). It's also in the name-badge menu
as **Install app**.

---

## 2. Dashboard

| Card | Meaning |
|------|---------|
| **Total events** | Every event you've created |
| **Upcoming** | Events whose start date is in the future |
| **Registrations** | Total people registered across all events |
| **Checked in** | Total checked in, plus the overall check-in rate (%) |

Below the cards, **Recent events** lists your latest events with an attendance bar, and
**Registrations by chapter** breaks registrations down by chapter.

---

## 3. Events list

**Events** shows every event as a card with a date tile, title, status tag (**Open**, **Full**,
**Closed**), an **Online** / **Hybrid** tag when applicable, the time and venue, and two
counters: **Registered** (with a capacity bar) and **Checked in**.

- Click a card to open the event.
- **Start check-in** opens the scanner for that event. It only opens between the event's start
  and end dates; otherwise you're told it isn't open yet / has ended.
- **New event** (top-right) creates an event.

---

## 4. Creating or editing an event

Go to **Events → New event**, or open an event and click **Edit**. On a desktop the form is
centred on the page. Fill in:

- **Event banner** (optional) — **Upload banner image**; shown on the registration page and
  the participant *Browse Events* cards. **Replace** or **Remove** later.
- **Title** and **Description** — the description is shown **exactly as you type it**: line
  breaks, blank lines, indentation and typed bullets (•) are kept on the registration page, the
  event details pop-up, and the invitation email.
- **Start date / time** and **End date / time** — for a multi-day event make the range cover all
  days (individual days are handled by *sub-events*).
- **Format** — **In person**, **Online**, or **Hybrid** (see *Online and hybrid events*):
  - **In person** — enter the **Venue**.
  - **Online** — no venue; paste the **Online meeting link**.
  - **Hybrid** — both the **Venue** and the **Online meeting link**.
- **Category** — **No category** or one of this installation's categories (here **Senior** or
  **Regular**; the list is set per installation and may be empty, which hides the choice). Shows
  as a pill next to the status pill on event cards. Players whose team is in the other category get a warning when they
  register, but can still register; players not on a team get no warning.
- **TV welcome message** (optional) — the greeting on the check-in TV screen (default
  "Welcome").
- **Registration fees** (optional) — free text shown on the registration page.
- **Status** — `Published` (visible/registerable), `Draft`, or `Closed`.
- **Max participants** — capacity; **blank = unlimited** (for sub-events, set it per sub-event).
- **Enable public registration link** — see below.
- **Notify registrants when their kit is claimed** — see *Kit Claiming*.
- **Sub-events**, **Meal stubs**, **Schedule of activities**, **Registration form** — below.

Click **Create event** (or **Save**). Editing keeps all existing registrations.

### Public link vs. invite-only

- **On (public):** anyone with the link can register; the event appears in *Browse Events*.
- **Off (invite-only):** only people you **invite by email** can register; the event is hidden
  from *Browse Events*.

> **Tip:** an event is visible in *Browse Events* only when it is **Published** or **Closed**
> *and* the public registration link is on. Closed events show under the **Closed** tab and
> can't be registered for.

### Sub-events (days / sessions)

For events with several days or sessions that people register for **separately**:

- **Add sub-event** and set its **Title**, **start/end date & time**, optional **Venue**
  (defaults to the event venue), optional **Max participants**, and an optional **Poster /
  image** (shown on participants' *My Events* cards).
- For online / hybrid events each sub-event can have its own **Meeting link** (otherwise the
  event's link is used).
- Participants get a **separate registration and pass per sub-event**, each confirmed and
  checked in independently. Check-in for a sub-event only opens on its own date(s).
- A sub-event that already has registrations can't be removed.

### Meal stubs

Meal stubs are individual QR coupons issued to each registrant when their registration is
**confirmed** (sent with the pass) and redeemed at meal counters.

- **With sub-events:** each sub-event has its own **Meal stubs** block → **Add stub**.
- **Without sub-events:** **Meal stubs (per day)** → **Add day** (Day 1, Day 2, …) → **Add stub**.
- For each stub: **Stub name**, **Denomination** (₱), **Qty** per member, **Valid from / Valid
  to** (within the event dates; defaults to that day / sub-event) and a **colour**.
- A stub can only be redeemed on its valid dates, and only once.

### Schedule of activities

**Add row** and fill **Day**, **Time**, **Activity** (free text). Shown as a table on the
registration page.

### Registration form (custom questions)

Under **Registration form**, **Add field** for each question:

- **Category** (optional — groups fields under a heading), **Field label**, **Type**, **Options**
  (comma-separated, for choice types), **Required**.
- **Types:** Text field, Text area, Number, Date, Time, Dropdown, Multi-select, Radio buttons,
  Checkbox, **Image upload** (participants upload a picture; max 8 MB).
- **Show only when** — make a field appear only when a **Radio buttons** question *above it* has
  a particular answer. Hidden fields are never required and their answers are discarded.

Answers appear as extra columns on the **Attendance** tab and in the CSV export. Participants can
edit their answers until they check in or the event ends.

---

## 5. Online and hybrid events

Set **Format** to **Online** or **Hybrid** and paste the meeting link (e.g. a Microsoft Teams
meeting created in Teams or Outlook — copy its *join* link). The link must start with
`https://`. You can save without a link and add it later; the form warns you in amber.

**What confirmed registrants receive:**

- A confirmation email with a **Join online meeting** button **and a calendar invite**
  (`invite.ics`) that adds the meeting to Outlook, Gmail or their phone calendar, with a 15-minute
  reminder (Teams links also get Outlook's own *Join* button).
- **Online** events: no QR pass and no meal stubs (there's no door check-in).
  **Hybrid** events: the QR pass **plus** the meeting link and invite.
- Viber / SMS users get the join link by text, in the same message as the pass.
- In *My Events* they get a **Join meeting** button.

**The link stays private:** it is never shown on the public registration page or in *Browse
Events* — only confirmed registrants get it.

**Keeping calendars up to date (automatic):**

| You… | Confirmed registrants get… |
|------|-----------------------------|
| change the time, title or link | an **updated invite** that replaces the calendar entry |
| switch the event to Online/Hybrid | the meeting invite |
| switch it back to **In person** | the meeting **removed** from their calendar (their registration stands) |
| delete the event | a cancellation that removes it from their calendar |
| (they) cancel a confirmed registration | a cancellation for their calendar |

> Invite times use the server's time zone (keep the server on Philippine time). The sender of
> the invite is the system's email address.

---

## 6. The event detail page

Open an event to see its summary (status **Registration open / closed / Full**, registered and
checked-in counts, venue and/or **Online meeting link**, and the public link with **Copy**).

**Header buttons:**

- **Viber blast** — send a typed message (up to 1,000 characters) to every registrant who chose
  Viber and has a phone number. The dialog shows how many numbers it will reach. With **Fallback
  to email** ticked, a number Viber refuses, or reports later as undeliverable, gets the email.
- **Edit**, **Close / Reopen** (stop or resume new registrations), **Delete** (permanent —
  removes the event and all its registrations).
- **Download event bundle ▾** (Admins and **Can confirm registrations**) — saves what the
  scanner and the TV need when the internet is down or slow into **this browser**: the event data
  (registrations, people, photos, face data) and the face engine (about 180 MB the first time;
  later only the event data is updated). A progress dialog shows each step. You rarely need to
  press it: opening the event page or the scanner refreshes the event data silently, and on a PC
  without the face engine (or with an older version) starts its download in the progress dialog
  — **Cancel** it to import a prepared `.nxface` file from a USB stick instead. Its **▾** menu
  downloads either part as a file for another PC: **Download event data** (`.nxdata` — contains
  attendees' face data: keep the file safe and delete it after the event) or **Download face
  engine model** (`.nxface`). Do this on the PC that will run the scanner / TV, in the same
  browser. See *Offline check-in*.
  The same **▾** menu also has **Import bundle** (event data from a `.nxdata` file, or an older
  local bundle `.json`) and **Import face engine model** (`.nxface`). For a venue PC whose
  internet is too slow for the download: save both files at the office, carry them by USB, and
  import them here or with the scanner's **Import bundle ▾** button, in either order.

### Tab: Invite

1. **Search contacts** and tick people (a counter shows how many are selected).
2. Add **Additional emails** (comma or space separated).
3. **Send invitations** (up to 200 at a time). Each person gets a personal link. A person who
   already has an account is asked to sign in (their email is filled in) — the link never signs
   anyone in by itself; a guest gets the form pre-filled.

The invitation email shows the full date/time range, the venue (or "Online meeting"), and the
description laid out exactly as you typed it.

### Composed emails, attachments and receivers

- **Compose** an invitation with To / CC, a subject and a message. Use **Insert image** to place
  the original GIF in the message body. Recipients see the animation in supported mail clients
  with animations enabled. The whole email, including images and files added under
  **Attachments**, must stay under **25 MB**. A refused attachment shows why.
- The **To** field also accepts **`*@company.com`**: it stands for every active user of that
  domain. The server expands it when you save; the pattern itself is never emailed.
- Recipients go out in batches of at most **100 per message**; a banner shows **Sending… X of Y**.
  If a batch fails, the message says **"Sent to X of Y — the rest will be retried"**, and a retry
  never sends the address twice.
- Editing a scheduled email keeps the attachments you leave ticked and adds the new files.

### Mail planner (reminders and announcements)

The **Mail Planner** builds mails for a saved list (all users, admins, a chapter, a designation,
event registrants) plus typed addresses:

- **`*@company.com`** in the address field expands to that domain's active users.
- No limit on typed or CC addresses. Email is delivered in messages of at most 100 people each
  (CC first, then receivers); everyone gets one copy.
- **Who sees whom:** everyone sees the whole CC list. Receivers are hidden from each other
  ("Undisclosed recipients") unless **Show receivers to each other** is ticked (top right of **Email
  addresses**, off by default; hover the **?** for details); then every receiver is listed in **To**, e.g. for a birthday greeting. Leave it off for
  saved lists and large audiences.
- Tick people off under **Remove members** to exclude them from the list; exclusions are kept on
  the plan.
- Each day has its own subject and message. Under **Days & messages**, use **Insert image**
  to place the original GIF in that day's email body. Recipients with animations enabled in a
  supported mail client see it play. Use **Add files** for attachments (25 MB per email).
- **Send immediately** queues the one day for the next scheduler tick (about 15 seconds) instead
  of waiting for its date; the same live **Sending… X of Y** progress appears.
- A Viber-only plan **cannot carry attachments** (they are sent by email).

### Tab: Attendance

The live roster: **Name, ID No., Mobile No., Email, Sub-event, Registered, Status** and one column
per custom question (image answers show as thumbnails).

- **Status:** 🟠 **Pending** · 🟢 **Confirmed** · 🟢 **Checked in · time** with a method tag —
  **Scan**, **Face** or **Manual**.
- **Filters:** **Search attendees**, **Sub-event**, **Status**, **Chapter**. A pill shows how many
  are **pending confirmation**.
- Tick rows (only rows not yet checked in can be ticked), then:

| Button | What it does |
|--------|--------------|
| **Confirm selected (n)** | Confirms the **pending** rows and sends each one's pass (and stubs, meeting link/invite) by their chosen channel. |
| **Check in selected (n)** | Marks them attended (**Manual**); pending ones are confirmed automatically. |
| **Cancel selected (n)** | Removes **pending** registrations only. Confirmed or checked-in rows in the selection are kept. Asks first; can't be undone. |
| **Export CSV** | Downloads the roster incl. sub-event, status, check-in method, kit and meal columns and custom answers. |

> Only **confirmed** passes can be checked in — an unconfirmed pass is refused at the scanner
> ("Not confirmed").

If the mobile message fails, the pass goes by email at once (unless email fallback is turned off
in the server config). Viber and SMS never stand in for each other. If the registrant's phone
country is not ticked for the mobile channel in **Settings → Phone countries**, mobile is skipped
and the pass goes by email (add a code by picking its country from the list; a country missing
from the list is added by a developer). The pass, the join link (hybrid) and the meal stubs are
one message: if any part is refused (for example a meal stub picture), the registrant gets the
full email instead, so nothing is missing. If Viber accepts the message but later reports that it
could not deliver it (for example, the number has no Viber), the email is sent then, by the same
rule. Viber only queues a message, so the Attendance message says "queued for Viber", and a
Viber broadcast says "queued for N Viber numbers". Viber/SMS are tried once and never retried. A failed email
is retried in the background 5 times, 5 minutes apart. The message tells you what happened, e.g.
"Pass queued for Viber.", "Viber failed; pass sent by email as a fallback.", "Email could not be sent; retrying in 5 minutes." or
"Pass could not be sent by any channel."

### Tab: Kit Claiming

Tracks who has collected their event kit.

- Filters: **Search**, **Kit status** (All / Not claimed / Claimed), **Chapter**.
- Tick rows → **Mark kit claimed (n)** → in the dialog either turn on **Self-claimed** (the
  registrant collected it) or enter **Claimed by** (the person collecting on their behalf) →
  **Mark claimed**.
- **Clear claim (n)** undoes a claim.
- If the event has **Notify registrants when their kit is claimed** on, each registrant is
  messaged (email or Viber) and account holders get an in-app notice.

### Tab: Meal Stubs

One row per issued stub (stubs are generated when registrations are confirmed): **Participant,
Stub, Denomination, Control #, Status, Redeemed at**.

- Filters: **Search**, **Status** (Not redeemed / Redeemed), **Redeemed at** (merchant). A pill
  shows the total ₱ redeemed.
- Tick rows → **Redeem (n)** → **Mark redeemed** to redeem manually; **Clear (n)** to undo.

### Tab: Feedback

- **Send a feedback form after the event** is a switch on the **event form** (create / edit), not
  here. When on, every person with a **confirmed** registration of this event gets a one-time link
  by their chosen channel once the event has ended. The audience is frozen the first time it is
  prepared; later registrations don't join it.
- Counts show **Pending / Sent / Failed / Answered**.
- **Send feedback link** sends the link again now to everyone in the audience who has not
  answered yet (up to 50 per click; the event must have ended). If the audience was never frozen
  it is frozen then and there.
- **Retry failed** sends the failed links again.
- The average star rating, number of responses, and each answer (rating, organization rating,
  what went well / what to improve, comment). An anonymous answer shows **Anonymous** and never
  the person's name or contact details.

---

## 7. Users (User Master)

**Users** is a two-pane screen: the **user list** on the left, the **user form** on the right.
Click a row to load that user into the form. Accounts are never deleted: **Deactivate** turns off
sign-in and keeps everything else, and **Reactivate** turns it back on.

**Toolbar:**

| Button | Action |
|--------|--------|
| **New** | Clears the form for a new user |
| **Save** | Saves the form (new or existing user) |
| **Password link** | Emails the selected user a fresh one-time link to set a new password (always by email, whatever their channel) |
| **Deactivate** | Turns off sign-in for the selected user (asks first; not allowed for yourself). Their registrations, passes and team stay. |
| **Reactivate** | Turns sign-in back on for a deactivated user |
| **Export** | Downloads the filtered list as CSV |
| **Import** | Bulk-create users from a CSV (below) |
| **↻** | Refresh the list |

- **Search** by name, email, ID No., designation or chapter; **Role** filter (Admin, Participant,
  Merchant, Confirmers). **Deactivated** shows only accounts that can no longer sign in. The pager
  (**← 1 / N →**) is below the list.
- A deactivated account shows a **Deactivated** badge and is skipped by every message audience.
- Leaving a user with unsaved changes asks before discarding them.

**Form fields:** **Profile photo**, **First name**, **M.I.**, **Last name** (required), **Email**
(required), **Username** (auto-generated if blank), **Department**, **Job role** and **Gender** (Male / Female / Not given) (only when this installation enables them), **Password** (at least 8 characters with a letter, a number and a
symbol, and not the user's email; a checklist under the field ticks each rule as you type, and a
warning shows while Caps Lock is on; when
editing, leave blank to keep; when creating, leave blank and the new account gets a one-time
set-password link), **Birthdate** (required), **Role** (Participant / Admin / Merchant), **ID No.**, **Designation**
(free text), **Chapter**, **Send pass via** (Email / Viber / Both), **Phone** (+63 format;
required for Viber/Both), and **Can confirm registrations**. Required fields that are empty show a
red **!**.

**Facial registration:** **Register face** captures the member's face for face check-in
(**Re-capture** / **Remove** later). The capture is stored **separately** from the profile photo:
it is used only by face recognition and never shown on the welcome screen or pass, so capturing
or removing a face never changes the photo. A face already registered to someone else is rejected.
Capture in good light, facing the camera — a poor capture makes face check-in less reliable.

### Importing users

**Import → Download template**, fill it in, then **Choose CSV file** → check the preview →
**Import N**.

- The header row must match the template **exactly** — same 12 columns, same order:
  First Name, Middle Initial (optional), Last Name, Email, Username (optional), ID No (optional),
  Designation (optional), Organization (optional), Phone (optional), Role (optional),
  Notification Channel (optional), **Birthdate**. A missing, extra, renamed or reordered column
  rejects the whole file (case and spaces don't matter). Files made from an older template are
  rejected — download the new one.
- Required values: **First Name, Last Name, Email, Birthdate** (`yyyy-MM-dd` or `M/d/yyyy`, not in
  the future). A row with a blank or invalid birthdate fails.
- When this installation enables **Department** / **Job role** / **Gender**, the template and
  accepted header add those columns (after Birthdate, all optional; Gender is `Male` or `Female`).
  The **Export** file adds the same columns.
- Up to 5,000 rows. New accounts have **no password**: each one gets a one-time set-password link
  (email, or the mobile channel on the row); existing emails are skipped; blank role = Participant;
  Viber/Both needs a phone. A summary shows created / skipped / failed rows and how many links were
  queued; they go out in the background (up to 100 every half-minute) and a queued link survives a
  server restart.

### Roles and the "Can confirm registrations" grant

| Role | Can do |
|------|--------|
| **Admin** | Everything |
| **Participant** | Browse and register for events, *My Events*, *My Account* |
| **Participant + Can confirm registrations** | Also: open events → **Attendance** to confirm, check in, cancel pending registrations, and send a Viber blast. Cannot create/edit events, invite, scan, or manage users. |
| **Merchant** | Only the **Meal Stub Scanner** |

A grant change takes effect at the user's **next sign-in**.

---

## 7a. Activities (raffles and nominations)

Admins open **Home → Activities** (only when the `activities` menu is switched on in `menu.json`;
off by default). The page has two tabs, **Raffle** and **Nomination**, laid out like the Mail
Planner: the **saved list** is the side card on the right, the wide panel on the left shows the
picked one. With nothing picked, the wide panel is a blank **New raffle / New nomination** entry:
type a title (or leave it blank for a dated one) and **Create**. The **+** on the list returns to
the blank entry. Each row on the list and the open entry have **Delete** (confirm, Cancel
pre-selected); **Save title** renames.

**People** (both kinds): add users by email (suggestions from contacts; type `*@company.com` to
add every active user whose email is at that domain), **Add event attendees**
(confirmed registrants with an email, deactivated users skipped), **Copy list from** another
raffle or nomination, or **Outside person** (name, email, optional photo; gender while the Gender
user field is on).

**Raffle:** add **Prizes** with a quantity (each name once per raffle; a repeat is refused, change
its Qty instead), adjust each person's **entries** (+/-; 0 removes
them). The wheel in the editor is a **preview** only
(always one wheel, whatever the Play setting). To draw, press **Play** (beside the Preview
tag in the editor, or the play icon beside Delete on a saved raffle): a full-screen view shows only
the wheel(s) and the prizes. The side panel has two tabs: **Prizes** (pick one; the first with
enough left is picked for you; a prize needs one left per wheel; or **No prize**) and **Winners**
(every draw, newest first). Under it, **Wheels (-) n (+)** sets the number of wheels (1–10, saved
at once; every wheel draws from the same list, one spin picks that many different winners), and
**(-) Spin (+)** sets how long the wheel turns (default 5 seconds, 2–30, one second per press).
**Spin**: the server draws the winners and the wheels land on them; the winners are then shown
over the stage with fireworks and confetti, "X has won Y", and **Remove 1 entry**, **Remove all
entries** or **Close**. Close (X) leaves full screen. **Winners** in the editor lists every draw.
Records stay intact: a **prize someone has won can't be deleted**, and a **person who has won
can't be removed** from the list (they show a **Won** tag). Taking all their entries away (- to 0,
or Remove all on the winner card) only takes them off the wheel.

**Nomination:** set **Picks per ballot** and **Places**, then **Open voting** (needs at least two
people; picks ≤ people − 1; places ≤ people). While open, **Send links** sends each person their
own link by their usual channel (Viber/SMS first with email fallback, or email), the send icon on a
row resends one, and the **Live board** shows each place with a hidden avatar, a made-up name and
the vote count, updating as ballots arrive. Picks can't change while open. **Close voting**
(confirm) stops the links; **Show winners** then reveals names and photos (ties share a place).
**Open again** reopens it. **Play** (after Open / Close voting in the editor, or the play icon on a
saved nomination) opens a draft nomination's voting (a closed one stays closed) and shows the board
full screen for a big screen: each place is a trophy with a big face-down card on top (hidden
avatar, made-up name, vote count; 2nd / 1st / 3rd on a podium), plus "X of Y voted", updating as
ballots arrive. **Close voting** (confirm) closes it right there; **Show winners** then spins the
cards round one by one, last place first, landing on each winner's photo and name, with fireworks
once all are shown. Closing the screen (X) only hides the board; voting stays as it was. If voting
can't be opened (e.g. fewer than two people), the screen says why.

---

## 8. Settings

- **Email CC recipients** — addresses copied on **every** system email (passes, invitations,
  verification, kit notices). Type an address and press Enter.
- **Mobile notification channel** — **Viber** or **SMS** for registrants who chose a phone
  channel (SMS is text only — no QR image). You can choose only when both are set up; otherwise
  the page tells you which one is used (the one that is set up), or that phone messages go by
  email until one is set up.
- Click **Save settings**.

---

## 9. Checking people in (Scanner)

Open the scanner from **Events → Start check-in** on the event's card (admins only, on the event
dates). Allow camera access when asked.

### Choosing what and how to scan

- **Check-in** or **Meal stubs** — what a scan does. *Meal stubs* redeems a **meal stub's** QR
  code (not the entry pass) and needs an internet connection.
- **Input:**
  - **Auto (QR + Face)** — scans QR passes and recognises registered faces on the same camera;
    a QR code always wins.
  - **QR camera** — QR passes only.
  - **Barcode** — for a USB/Bluetooth barcode scanner (or type the code and press Enter).
  - **Face** — face check-in only, using the front camera.

### Camera controls

- **Preview size** — **Small**, **Medium** or **Large** (remembered on the device). Large makes
  the camera take two-thirds of the screen on a desktop.
- **Front camera / Back camera** — switch cameras (shown when the device has more than one).
  QR scanning starts on the back camera, face check-in on the front; each choice is remembered.
- **Sound on / Sound off** — a short **beep** plays each time a QR code, barcode or face is read.
  Tap the page once after opening it so the browser allows sound.
- **Stop** / **Start scanning**.

### Results

| Banner | Meaning |
|--------|---------|
| 🟢 **Welcome!** | Checked in — with the person's photo, ID No., designation and chapter |
| 🟠 **Already checked in** | The pass was used before |
| 🔴 **Invalid pass** | Code not recognised |
| 🟠 **Not confirmed** | Registration not confirmed yet — confirm it first |
| 🟠 **Not registered** | Face recognised, but the person isn't registered for this event |
| 🔴 **Face not registered** | (Face mode) the face matches no one |
| 🟠 **Not in this PC's data — check at the desk** | Offline / slow: the pass or face isn't in (or isn't confirmed in) the event data saved on this PC, which may be older than the registration |
| 🟠 **Not open yet** / ⚫ **Event ended** | Outside the check-in dates |

Each message clears by itself after a few seconds and the scanner is ready again. Holding the
same pass or face in front of the camera shows its message again after a short pause (about
1 second after an error, 4 seconds after a successful check-in) — it never repeats instantly.

### Face check-in tips

Face TV can show the same recognized person again after **3 seconds** in server and offline modes,
including while they stay at the camera. Repeat results show **Already checked in** after
attendance has been recorded.

**Face** and **Auto** need the **event bundle** saved in this browser first (**Download event
bundle** on the event page, or **Import bundle**); until then they are greyed out with a link to
the event page, and QR scanning works as usual. The label next to the camera says where faces are
recognized: **Face match: server** (the face engine, while the server answers quickly), **Face
match: this device** (the saved data, while offline, slow or the engine is down — "(slow
connection)" when slow), or **Face check-in off**. The status bar shows how many people have face
data and when the event data was saved.

To avoid false matches the scanner only accepts a face that is **clear, close enough and facing
the camera**, and only after the **same person is recognised on several frames in a row**
(about 1–2 seconds). If a face is ambiguous it's simply ignored. For best results:

- Ask people to look straight at the camera and step a little closer.
- At a kiosk, use the **front camera** (or **Face** mode) rather than the back QR camera.
- If one particular person is often mis-recognised, **re-capture their face** in **Users**.

### TV / presentation mode

**TV mode** (scanner header) opens the door TV: the webcam of the computer showing the TV sends
frames to the face recognition engine on the server, which checks people in, and the screen
shows each person's name, photo and result, with the attendee list on
the right. Choose what the camera checks in with — **QR** (passes), **Face**, or **Auto** (both);
the choice is remembered on that device. **Fullscreen** hides the attendee list and the buttons
(press **Esc** to get them back); **Exit** returns to the scanner.

- The browser asks for camera permission (HTTPS required); allow it for the site. It uses the
  browser's default camera, which you can change in the browser's site settings.
- The TV takes the webcam when opened and gives it back on **Exit**. Keep the TV tab in front:
  browsers slow down hidden tabs.
- Run **one TV at a time** per engine: it follows one camera and one event's faces.
- The wifi icon at the left of the top buttons shows the connection to the server (checked every
  5 seconds): green = **Online**, amber = **Slow connection** (the server is taking over about 1.5
  seconds to answer), red = **Offline** or **Server not reachable** (internet up, server down).
  Hover over it for the words. A face engine problem shows as its own message under the buttons.
- Hover over the camera preview to see how fast the face engine is answering. Slower answers
  mean a longer wait, not less accurate matches; **Steady** mode stays reliable on slow links.
- Check-ins still follow the normal rules: only confirmed passes, only during the event.
- The TV has no download button: it uses the event bundle saved in the same browser from the
  event page. Without it, **Face** and **Auto** are greyed out and a link points to the event page;
  QR works. The age of the saved data shows under the camera status.
- When the connection is **slow**, **offline**, or the face engine doesn't answer, the TV keeps
  going on this PC: it reads QR passes and recognizes faces itself from the saved data, uploads
  no video, and shows **✓ Checked in (will sync)**; check-ins upload when the connection is back.

### Offline check-in

The scanner keeps working without internet:

- Sign in and open the scanner / TV while the server answers; after that they ride out internet
  drops and slow spells (a reload during an outage works too, on the installed app).
- The bar above the camera shows **Online**, **Slow connection** (the server is taking over about
  1.5 seconds to answer), or **Offline — check-ins are saved on this device**, and how many are
  **queued**. While **slow or offline**, and the event bundle is saved in this browser, QR and
  face check-ins are recorded from the saved data and queued; they upload in the background (or
  tap **Sync now**). The server has the final say: a check-in it refuses (e.g. already checked in
  at another door) is reported after the sync. Without a saved bundle, a slow connection just
  makes check-ins slower.
- The saved event data refreshes itself while online (after each registration or confirmation,
  on opening the page, after a reconnect, and every 15 minutes), fetching only what changed.
  Someone registered or confirmed after the last refresh gets **"Not in this PC's data —
  check at the desk"** while offline, never a wrong refusal.
- For a venue PC whose internet is too slow for the download, use the event page's **Download
  event bundle ▾** menu at the office and **Import bundle ▾** at the venue (see the event page's
  header buttons).

> **Camera requirement:** browsers only allow the camera over **HTTPS** (or `localhost`). If you
> see *"Could not open the camera,"* the page must be served over `https://`.

---

## 10. Meal Stub Scanner (Merchants)

Merchant accounts see only the **Meal Stub Scanner**:

- Choose **Camera** or **Barcode** (**Stub code** field), then scan each stub.
- Results: **Stub redeemed** (name, colour, ₱ value), **Already redeemed** (by whom), **Invalid
  stub**, or **Not valid today** (shows the valid dates).
- A running total of stubs and ₱ redeemed is shown; **Sound on/off** and the beep work as on the
  check-in scanner.

---

## Appendix — Admin quick answers

| Question | Answer |
|----------|--------|
| Someone registered but got no pass | Expected — passes go out when you **confirm**. Event → **Attendance** → select pending rows → **Confirm selected**. |
| How do I reject / remove a registration? | **Attendance** → tick the **pending** rows → **Cancel selected**. Confirmed or checked-in registrations can't be cancelled by admins. |
| An event is missing from *Browse Events* | It must be **Published** or **Closed** *and* have the public registration link on. |
| The scanner says "Not confirmed" | Confirm the registration on **Attendance**, then scan again. |
| How do I run an online / Teams event? | Set **Format** to **Online** (or **Hybrid**) and paste the Teams join link. Confirmed registrants get the link and a calendar invite automatically. |
| I changed the meeting time — do I need to tell people? | No. Confirmed registrants get an updated calendar invite automatically. |
| Face check-in recognised the wrong person | Ask them to face the camera; use the front camera; re-capture the person's face in **Users**. |
| The scanner doesn't beep | Tap the page once (browsers need a tap before playing sound) and check **Sound on**. |
| The camera preview is too small / big | Use **Preview size**. |
| I want someone to help confirm without being an admin | **Users** → select them → tick **Can confirm registrations** → **Save**. |
| A participant didn't get the invitation | Ask them to check spam; re-send, or share the public link. |
| The scanner camera won't open | The site must be served over **HTTPS** (or localhost). |
| I need to stop new sign-ups | **Close** on the event page (or Status = Closed). |
| How do I get the attendee list? | Event → **Attendance** → **Export CSV**. |
| How do I add many users at once? | **Users** → **Import** → **Download template** → fill in → import. |
| Where do I set the TV greeting or member photos? | Greeting: the event's **TV welcome message**. Photos: members add one in *My Account* or at sign-up; admins in **Users**. |
