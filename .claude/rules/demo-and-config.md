# Local demo & configuration rules

Source: `run-local-demo` skill.

- Use **cmd or bash** for all commands (no PowerShell scripts). Dev API: `http://localhost:5088`;
  dev web: `http://localhost:4200`.
- **Reset the DB before each rehearsal and the live demo:** `dotnet ef database drop --force` in
  `backend/EventRegistration.Api`; the API re-seeds on next start. Ask before running it.
- **Email is off by default** (messages go to `backend/EventRegistration.Api/outbox/`). Test real
  Gmail the **day before** a demo, never on demo day; invites throttle at ~5/sec.
- Real SMTP credentials go in local, uncommitted config only.
- Phone scanning needs HTTPS: tunnel API (`ngrok http 5088`) and web (`ngrok http 4200`), then set
  `apiBaseUrl` (`frontend/web/public/appSettings.json`, no rebuild) to the API URL and `App:FrontendBaseUrl` (backend) to the web URL.
- Event / team categories live in `backend/EventRegistration.Api/categories.json` (edits apply
  without a restart; empty `Items` = no categories).
- Optional Department / Job role / Gender fields: `backend/EventRegistration.Api/user-fields.json` (read at
  runtime, no restart; all off by default).
- Menus can be switched off for everyone in `frontend/web/public/menu.json` (read at runtime, no
  rebuild; see `documentation/menu-config.md`).
- Switch the look with `"theme"` in `frontend/web/public/appSettings.json` and `"theme"` in the
  API config (locally: `appsettings.Development.Local.json`): `theme.nxpass.json` or
  `theme.palgolf.json`, both the same. Restart the API after changing its `theme`.
- The offline service worker is production-only (`serviceWorker: false` in the `development`
  build config). `ng serve` answers `ngsw.json` with 404, so a worker left over from a production
  build on the same address removes itself and its caches; reload twice to get the current app.
- Email verification stays **off** for demos (`App:RequireEmailVerification: false`).
- Prerequisites: .NET SDK 10, Node 20+, SQL Server LocalDB (`sqllocaldb info` lists
  `MSSQLLocalDB`).
