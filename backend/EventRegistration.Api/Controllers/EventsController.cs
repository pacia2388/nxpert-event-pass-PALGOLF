using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using EventRegistration.Api.Data;
using EventRegistration.Api.Models;
using EventRegistration.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace EventRegistration.Api.Controllers;

[ApiController]
[Route("api/events")]
public class EventsController : ControllerBase
{
    private readonly PresentationFileStore _presentationFiles;
    private readonly AppDbContext _db;
    private readonly SinchViberService _viber;
    private readonly PassService _pass;
    private readonly ILogger<EventsController> _log;
    private readonly CalendarInvitationNotifier _calendars;
    private readonly EmailSender _email;
    private readonly NotificationService _notify;
    private readonly CategoryCatalog _categories;
    private readonly MessageDispatcher _dispatcher;
    private readonly EmailFileStore _emailFiles;
    public EventsController(AppDbContext db, SinchViberService viber, PassService pass, ILogger<EventsController> log,
        CalendarInvitationNotifier calendars, EmailSender email, NotificationService notify, CategoryCatalog categories,
        MessageDispatcher dispatcher, EmailFileStore emailFiles, PresentationFileStore presentationFiles)
    {
        _dispatcher = dispatcher;
        _emailFiles = emailFiles;
        _categories = categories;
        _email = email;
        _notify = notify;
        _db = db;
        _presentationFiles = presentationFiles;
        _viber = viber;
        _pass = pass;
        _log = log;
        _calendars = calendars;
    }

    private record Counts(int Total, int CheckedIn);

    // Registration counts computed in SQL (GROUP BY) rather than loading every row. Returns
    // per-event totals and per-session totals. Pass an eventId to scope to a single event.
    private async Task<(Dictionary<int, Counts> Ev, Dictionary<int, Counts> Ses)> LoadCountsAsync(int? eventId = null)
    {
        var q = _db.Registrations.AsQueryable();
        if (eventId is int id) q = q.Where(r => r.EventId == id);

        var rows = await q
            .GroupBy(r => new { r.EventId, r.SessionId })
            .Select(g => new { g.Key.EventId, g.Key.SessionId, Total = g.Count(), In = g.Count(x => x.CheckedInAt != null) })
            .ToListAsync();

        var ev = new Dictionary<int, Counts>();
        var ses = new Dictionary<int, Counts>();
        foreach (var r in rows)
        {
            var cur = ev.TryGetValue(r.EventId, out var c) ? c : new Counts(0, 0);
            ev[r.EventId] = new Counts(cur.Total + r.Total, cur.CheckedIn + r.In);
            if (r.SessionId is int sid) ses[sid] = new Counts(r.Total, r.In);
        }
        return (ev, ses);
    }

    // includeBanner is false for list/dashboard responses so those stay light — the banner
    // (a base64 data URL) is only sent for single-event detail/public/upsert responses.
    // includeMeeting: admin responses only — the join link never goes to public / browse callers.
    private static EventDto ToDto(Event e, bool includeBanner,
        IReadOnlyDictionary<int, Counts> evCounts, IReadOnlyDictionary<int, Counts> sesCounts,
        bool includeMeeting = false, bool feedbackForm = false)
    {
        var ec = evCounts.TryGetValue(e.Id, out var c) ? c : new Counts(0, 0);
        var sessions = e.Sessions
            .OrderBy(s => s.StartsAt)
            .Select(s =>
            {
                var sc = sesCounts.TryGetValue(s.Id, out var v) ? v : new Counts(0, 0);
                return new SessionDto(
                    s.Id, s.Title, s.Description, s.StartsAt, s.EndsAt, s.Venue, s.Capacity,
                    sc.Total, sc.CheckedIn, s.Capacity.HasValue && sc.Total >= s.Capacity.Value,
                    includeBanner ? s.PosterImage : null,
                    e.Meals.Where(m => m.SessionId == s.Id)
                        .OrderBy(m => m.SortOrder).ThenBy(m => m.Id).Select(ToMealDto).ToList(),
                    includeMeeting ? s.MeetingUrl : null);
            })
            .ToList();

        // Event-level (per-day) meal stubs — used when the event has no sub-events.
        var eventMeals = e.Meals.Where(m => m.SessionId == null)
            .OrderBy(m => m.Day).ThenBy(m => m.SortOrder).ThenBy(m => m.Id)
            .Select(ToMealDto).ToList();

        return new EventDto(
            e.Id, e.Title, e.Description, e.StartsAt, e.EndsAt, e.Venue,
            e.IsPublicLinkEnabled, e.PublicSlug, e.Status,
            ec.Total, ec.CheckedIn, e.Capacity,
            e.Capacity.HasValue && ec.Total >= e.Capacity.Value,
            FormJson.ReadSchema(e.FormSchema),
            includeBanner ? e.BannerImage : null,
            e.WelcomeMessage,
            sessions,
            e.RegistrationFees,
            FormJson.ReadSchedule(e.ScheduleJson),
            e.NotifyOnKitClaim,
            eventMeals,
            EventFormats.Normalize(e.Format),
            includeMeeting ? e.MeetingUrl : null,
            e.VerifyOnly,
            e.Category,
            feedbackForm,
            includeMeeting ? ReadPresentation(e.PresentationFilesJson) : null,
            includeMeeting ? e.TvBannerTransition : null,
            includeMeeting ? e.DefaultCheckInImageFile : null);
    }

    private static MealDto ToMealDto(Meal m) =>
        new(m.Id, m.Name, m.Denomination, m.Quantity, m.Color, m.Day, m.ValidFrom, m.ValidTo);

    // Lightweight projections for the list (skips the heavy BannerImage / PosterImage blobs).
    private sealed record SesLite(int Id, string Title, string? Description, DateTime StartsAt,
        DateTime EndsAt, string? Venue, int? Capacity);
    private sealed record EvtLite(int Id, string Title, string Description, DateTime StartsAt,
        DateTime EndsAt, string Venue, bool IsPublicLinkEnabled, string PublicSlug, string Status,
        int? Capacity, string? FormSchema, string? WelcomeMessage, string? RegistrationFees,
        string? ScheduleJson, bool NotifyOnKitClaim, List<SesLite> Sessions, string Format, string? Category);

    private static EventDto BuildLite(EvtLite e,
        IReadOnlyDictionary<int, Counts> evCounts, IReadOnlyDictionary<int, Counts> sesCounts)
    {
        var ec = evCounts.TryGetValue(e.Id, out var c) ? c : new Counts(0, 0);
        var sessions = e.Sessions.Select(s =>
        {
            var sc = sesCounts.TryGetValue(s.Id, out var v) ? v : new Counts(0, 0);
            return new SessionDto(s.Id, s.Title, s.Description, s.StartsAt, s.EndsAt, s.Venue, s.Capacity,
                sc.Total, sc.CheckedIn, s.Capacity.HasValue && sc.Total >= s.Capacity.Value, null,
                new List<MealDto>());
        }).ToList();

        return new EventDto(
            e.Id, e.Title, e.Description, e.StartsAt, e.EndsAt, e.Venue,
            e.IsPublicLinkEnabled, e.PublicSlug, e.Status,
            ec.Total, ec.CheckedIn, e.Capacity,
            e.Capacity.HasValue && ec.Total >= e.Capacity.Value,
            FormJson.ReadSchema(e.FormSchema), null, e.WelcomeMessage, sessions,
            e.RegistrationFees, FormJson.ReadSchedule(e.ScheduleJson), e.NotifyOnKitClaim,
            new List<MealDto>(), EventFormats.Normalize(e.Format), Category: e.Category);
    }

    // Title 3–300 characters once trimmed; the event must end after it starts. When editing, a
    // title or schedule left as it was is not re-checked, so events saved before these rules can
    // still be edited.
    private static string? ValidateTitleAndSchedule(EventUpsertRequest req, Event? existing = null)
    {
        var title = (req.Title ?? "").Trim();
        if (title != existing?.Title && (title.Length < 3 || title.Length > 300))
            return "Title must be 3 to 300 characters.";
        var scheduleKept = existing is not null
            && req.StartsAt == existing.StartsAt && req.EndsAt == existing.EndsAt;
        if (!scheduleKept && req.EndsAt <= req.StartsAt)
            return "The event must end after it starts.";
        return null;
    }

    private string CategoryError => _categories.Enabled
        ? $"Category must be {_categories.Names}, or none."
        : "Events have no categories; leave Category blank.";

    // Meeting links must be http(s) URLs when given.
    private static string? ValidateMeetingLinks(EventUpsertRequest req)
    {
        if (!string.IsNullOrWhiteSpace(req.MeetingUrl) && !CalendarInvite.IsValidUrl(req.MeetingUrl))
            return "The meeting link must be a full web address (starting with https://).";
        foreach (var s in req.Sessions ?? new())
            if (!string.IsNullOrWhiteSpace(s.MeetingUrl) && !CalendarInvite.IsValidUrl(s.MeetingUrl))
                return $"The meeting link for sub-event '{s.Title}' must be a full web address (starting with https://).";
        return null;
    }

    private static string? CleanUrl(string? url) => string.IsNullOrWhiteSpace(url) ? null : url.Trim();

    // Online-only events have no physical venue; keep the column meaningful for lists/exports.
    private static string VenueFor(string format, string? venue) =>
        string.IsNullOrWhiteSpace(venue) && format == EventFormats.Online ? "Online" : (venue ?? "").Trim();

    // Images (banner / sub-event poster) must be an image data URL within a sane size cap.
    private static string? ValidateImage(string? value, string label)
    {
        if (string.IsNullOrEmpty(value)) return null;
        if (!value.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase))
            return $"The {label} must be an image.";
        if (value.Length > 3_000_000) return $"The {label} image is too large (about 2 MB max).";
        return null;
    }

    private string? ValidateBanners(EventUpsertRequest req)
    {
        var coverError = ValidateImage(req.BannerImage, "banner");
        if (coverError is not null) return coverError;
        if (req.TvBannerTransition is not (null or "None" or "Fade" or "Slide"))
            return "Choose None, Fade, or Slide for the TV banner transition.";
        if (req.PresentationFiles?.Any(file => !_presentationFiles.Exists(file)) == true)
            return "A presentation image could not be found. Add it again before saving.";
        if (!string.IsNullOrEmpty(req.DefaultCheckInImageFile) && !_presentationFiles.Exists(req.DefaultCheckInImageFile))
            return "The default check-in image could not be found. Upload it again before saving.";
        return null;
    }

    private static List<string> ReadPresentation(string? json) =>
        json is null ? [] : JsonSerializer.Deserialize<List<string>>(json) ?? [];

    private static string? WritePresentation(List<string>? images) =>
        images is { Count: > 0 } ? JsonSerializer.Serialize(images) : null;

    private static string BannerVersion(string image) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(image)));

    // Validates every sub-event poster in the request; returns the first error, or null.
    private static string? ValidateSessionPosters(List<SessionUpsertRequest>? sessions)
    {
        foreach (var s in sessions ?? new())
        {
            var err = ValidateImage(s.PosterImage, "sub-event poster");
            if (err is not null) return err;
        }
        return null;
    }

    private static Session BuildSession(SessionUpsertRequest s) => new()
    {
        Title = s.Title.Trim(),
        Description = string.IsNullOrWhiteSpace(s.Description) ? null : s.Description,
        StartsAt = s.StartsAt,
        EndsAt = s.EndsAt,
        Venue = string.IsNullOrWhiteSpace(s.Venue) ? null : s.Venue.Trim(),
        Capacity = s.Capacity is > 0 ? s.Capacity : null,
        PosterImage = string.IsNullOrEmpty(s.PosterImage) ? null : s.PosterImage,
        MeetingUrl = CleanUrl(s.MeetingUrl),
    };

    // Builds a Meal. session set → sub-event stub; session null → event-level (per-day) stub.
    // The validity range is clamped into the event's [evFrom, evTo] dates.
    private static Meal BuildMeal(MealUpsertRequest m, int order, Session? session, int day,
        DateTime evFrom, DateTime evTo)
    {
        DateTime Clamp(DateTime d) => d < evFrom ? evFrom : (d > evTo ? evTo : d);
        var from = Clamp((m.ValidFrom?.Date) ?? evFrom);
        var to = Clamp((m.ValidTo?.Date) ?? evTo);
        if (to < from) to = from;
        return new Meal
        {
            Session = session,
            Day = session is null ? (day > 0 ? day : 1) : 0,
            Name = m.Name.Trim(),
            Denomination = m.Denomination,
            Quantity = m.Quantity > 0 ? m.Quantity : 1,
            Color = string.IsNullOrWhiteSpace(m.Color) ? null : m.Color.Trim(),
            ValidFrom = from,
            ValidTo = to,
            SortOrder = order,
        };
    }

    // Rebuilds every meal on the event from the request. Meals are wiped and recreated (safe:
    // per-day redemptions are keyed by registration+day, not by meal id). sessionMap links each
    // sub-event request to its (reconciled) Session so sub-event stubs get the right SessionId.
    private void RebuildMeals(Event e, EventUpsertRequest req,
        IReadOnlyDictionary<SessionUpsertRequest, Session> sessionMap)
    {
        if (e.Meals.Count > 0)
        {
            _db.Meals.RemoveRange(e.Meals);
            e.Meals.Clear();
        }
        var evFrom = e.StartsAt.Date;
        var evTo = e.EndsAt.Date;
        // Sub-event stubs.
        foreach (var s in req.Sessions ?? new())
        {
            if (!sessionMap.TryGetValue(s, out var session)) continue;
            var order = 0;
            foreach (var m in s.Meals ?? new())
                if (!string.IsNullOrWhiteSpace(m.Name))
                    e.Meals.Add(BuildMeal(m, order++, session, 0, evFrom, evTo));
        }
        // Event-level (per-day) stubs.
        var eOrder = 0;
        foreach (var m in req.Meals ?? new())
            if (!string.IsNullOrWhiteSpace(m.Name))
                e.Meals.Add(BuildMeal(m, eOrder++, null, m.Day, evFrom, evTo));
    }

    // Validates meal stubs (sub-event and event-level); returns the first error, or null.
    private static string? ValidateMeals(EventUpsertRequest req)
    {
        var all = (req.Sessions ?? new()).SelectMany(s => s.Meals ?? new()).Concat(req.Meals ?? new());
        foreach (var m in all)
        {
            if (string.IsNullOrWhiteSpace(m.Name)) continue;
            if (m.Denomination < 0) return "A meal stub denomination can't be negative.";
            if (m.Quantity < 1) return "A meal stub quantity must be at least 1.";
        }
        return null;
    }

    // Create path: attach new sub-events to a new event, mapping each request to its Session
    // (so meals can be linked afterwards).
    private static Dictionary<SessionUpsertRequest, Session> AddSessions(Event e, List<SessionUpsertRequest>? sessions)
    {
        var map = new Dictionary<SessionUpsertRequest, Session>();
        foreach (var s in sessions ?? new())
            if (!string.IsNullOrWhiteSpace(s.Title))
            {
                var session = BuildSession(s);
                e.Sessions.Add(session);
                map[s] = session;
            }
        return map;
    }

    // Update path: match existing by Id (update), add new (Id <= 0), remove the rest — refusing to
    // remove a sub-event that already has registrations. Returns the request→Session map via
    // `map`; an error message is returned when a removal is blocked.
    private async Task<string?> ReconcileSessions(
        Event e, List<SessionUpsertRequest>? sessions, Dictionary<SessionUpsertRequest, Session> map)
    {
        var incoming = sessions ?? new();
        var byId = e.Sessions.Where(s => s.Id > 0).ToDictionary(s => s.Id);
        var keep = new HashSet<int>();

        foreach (var s in incoming)
        {
            if (string.IsNullOrWhiteSpace(s.Title)) continue;
            if (s.Id > 0 && byId.TryGetValue(s.Id, out var es))
            {
                es.Title = s.Title.Trim();
                es.Description = string.IsNullOrWhiteSpace(s.Description) ? null : s.Description;
                es.StartsAt = s.StartsAt;
                es.EndsAt = s.EndsAt;
                es.Venue = string.IsNullOrWhiteSpace(s.Venue) ? null : s.Venue.Trim();
                es.Capacity = s.Capacity is > 0 ? s.Capacity : null;
                es.PosterImage = string.IsNullOrEmpty(s.PosterImage) ? null : s.PosterImage;
                es.MeetingUrl = CleanUrl(s.MeetingUrl);
                map[s] = es;
                keep.Add(s.Id);
            }
            else
            {
                var session = BuildSession(s);
                e.Sessions.Add(session);
                map[s] = session;
            }
        }

        foreach (var s in e.Sessions.Where(s => s.Id > 0 && !keep.Contains(s.Id)).ToList())
        {
            if (await _db.Registrations.IgnoreQueryFilters().AnyAsync(r => r.SessionId == s.Id))
                return $"Can't remove sub-event '{s.Title}' — it already has registrations.";
            // Meal→Session is NoAction, so remove the session's stubs first.
            _db.Meals.RemoveRange(e.Meals.Where(m => m.SessionId == s.Id));
            _db.Sessions.Remove(s);
        }
        return null;
    }

    // ---- Admin / registration confirmers: list all events ----
    [HttpGet, Authorize(Policy = Permissions.ConfirmRegistrationsPolicy)]
    public async Task<ActionResult<IEnumerable<EventDto>>> List()
    {
        // Lightweight projection — never fetches the banner/poster blobs or registration rows.
        var events = await _db.Events
            .OrderByDescending(e => e.StartsAt)
            .Select(e => new EvtLite(
                e.Id, e.Title, e.Description, e.StartsAt, e.EndsAt, e.Venue, e.IsPublicLinkEnabled,
                e.PublicSlug, e.Status, e.Capacity, e.FormSchema, e.WelcomeMessage, e.RegistrationFees,
                e.ScheduleJson, e.NotifyOnKitClaim,
                e.Sessions.OrderBy(s => s.StartsAt)
                    .Select(s => new SesLite(s.Id, s.Title, s.Description, s.StartsAt, s.EndsAt, s.Venue, s.Capacity))
                    .ToList(),
                e.Format, e.Category))
            .ToListAsync();
        var (ev, ses) = await LoadCountsAsync();
        return Ok(events.Select(e => BuildLite(e, ev, ses)));
    }

    // ---- Local bundle: snapshot for offline scanning + registration of one event ----
    // ETag / If-None-Match: unchanged → 304. since=<generatedAt of the saved copy>: only rows changed
    // since then (+ every current token). photos=true: photos and banner inline (first download,
    // file export); otherwise only their versions, fetched through offline-photos when they change.
    [HttpGet("{id:int}/offline-bundle"), Authorize(Policy = Permissions.ConfirmRegistrationsPolicy)]
    public async Task<ActionResult<OfflineBundleDto>> OfflineBundle(int id, [FromQuery] DateTime? since,
        [FromQuery] bool photos = false)
    {
        // Taken before reading, so a change made while reading is picked up by the next refresh.
        var generatedAt = DateTime.UtcNow;
        since = since?.ToUniversalTime();
        var e = await _db.Events.Include(x => x.Sessions).FirstOrDefaultAsync(x => x.Id == id);
        if (e is null) return NotFound();

        var etag = $"\"{await OfflineVersionAsync(e)}-{(photos ? "p" : "v")}\"";
        Response.Headers.ETag = etag;
        if (Request.Headers.IfNoneMatch.ToString() == etag) return StatusCode(StatusCodes.Status304NotModified);

        var regs = await _db.Registrations
            .Where(r => r.EventId == id && (since == null || r.UpdatedAt > since
                || (r.User != null && r.User.UpdatedAt > since)))
            .Select(r => new
            {
                r.Token,
                r.UserId,
                r.GuestFullName,
                r.SessionId,
                Confirmed = r.ConfirmedAt != null,
                r.CheckedInAt,
                r.DisplayPhotoChangedAt,
                r.CheckInImageFile,
                r.ShowOverlay,
                GuestPhoto = photos ? r.GuestPhoto : null,
                HasGuestPhoto = r.GuestPhoto != null,
                Member = r.User == null ? null : new
                {
                    r.User.Id,
                    r.User.FullName,
                    r.User.Level,
                    r.User.SenateNo,
                    r.User.Organization,
                    PhotoUrl = photos ? r.User.PhotoUrl : null,
                    HasPhoto = r.User.PhotoUrl != null,
                    r.User.DisplayPhotoChangedAt,
                },
            })
            .ToListAsync();

        var members = regs.Where(r => r.Member != null).Select(r => r.Member!).DistinctBy(m => m.Id)
            .Select(m => new OfflineMemberDto(m.Id, m.FullName, m.Level, m.SenateNo, m.Organization, m.PhotoUrl,
                m.HasPhoto ? PhotoVersion(m.DisplayPhotoChangedAt) : null))
            .ToList();

        var registrations = regs.Select(r => new OfflineRegDto(
            r.Token.ToString(), r.UserId,
            r.UserId == null ? r.GuestFullName : null,
            r.SessionId, r.Confirmed, r.CheckedInAt, r.GuestPhoto,
            r.UserId == null && r.HasGuestPhoto ? PhotoVersion(r.DisplayPhotoChangedAt) : null,
            r.CheckInImageFile, r.ShowOverlay)).ToList();

        var sessions = e.Sessions.OrderBy(s => s.StartsAt)
            .Select(s => new OfflineSessionDto(s.Id, s.Title, s.StartsAt, s.EndsAt, s.Venue, s.Capacity))
            .ToList();

        var presentation = ReadPresentation(e.PresentationFilesJson);
        var ev = new OfflineEventDto(e.Id, e.Title, e.PublicSlug, e.WelcomeMessage, e.StartsAt,
            e.EndsAt, e.Venue, e.Status, e.IsPublicLinkEnabled, photos ? e.BannerImage : null, e.VerifyOnly,
            e.TvBannerTransition, e.DefaultCheckInImageFile);

        var tokens = since is null ? null
            : (await _db.Registrations.Where(r => r.EventId == id).Select(r => r.Token).ToListAsync())
                .Select(t => t.ToString()).ToList();

        // Faces: the ArcFace templates saved with each face (no engine call); confirmed people only.
        var faces = await FaceTemplates.ForEventAsync(_db, id, confirmedOnly: true, since, HttpContext.RequestAborted);
        return Ok(new OfflineBundleDto(ev, sessions, members, registrations,
            FormJson.ReadSchema(e.FormSchema), generatedAt, FaceTemplates.ToOffline(faces), since, tokens,
            e.BannerImage is null ? null : BannerVersion(e.BannerImage), presentation));
    }

    private static string PhotoVersion(DateTime changedAt) => changedAt.Ticks.ToString("x");

    // The event's data version: any change to the event, its sessions, a registration or a
    // registered member changes it (a removed registration changes the count).
    private async Task<string> OfflineVersionAsync(Event e)
    {
        var regs = await _db.Registrations.Where(r => r.EventId == e.Id)
            .GroupBy(_ => 1)
            .Select(g => new
            {
                Count = g.Count(),
                Reg = g.Max(r => r.UpdatedAt),
                User = g.Max(r => r.User != null ? (DateTime?)r.User.UpdatedAt : null),
            })
            .FirstOrDefaultAsync();
        var sessions = string.Join("|", e.Sessions.OrderBy(s => s.Id)
            .Select(s => $"{s.Id},{s.Title},{s.StartsAt:O},{s.EndsAt:O},{s.Venue},{s.Capacity}"));
        // Refresh older local galleries once to drop people without a stored face capture.
        var raw = $"event-presentation-files-{e.UpdatedAt.Ticks}-{regs?.Count}-{regs?.Reg.Ticks}-{regs?.User?.Ticks}-{sessions}";
        return Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(raw)))[..16];
    }

    /// <summary>
    /// Photos for the local bundle by key: "u{userId}" (member display photo), "g{token}" (guest
    /// display photo), or "banner" (cover). Unknown keys are left out.
    /// </summary>
    [HttpGet("{id:int}/offline-photos"), Authorize(Policy = Permissions.ConfirmRegistrationsPolicy)]
    public async Task<ActionResult<Dictionary<string, string>>> OfflinePhotos(int id, [FromQuery] string[] keys)
    {
        if (keys.Length > 100) return BadRequest(new { message = "At most 100 photos per request." });
        var userIds = keys.Where(k => k.StartsWith('u')).Select(k => int.TryParse(k[1..], out var v) ? v : 0)
            .Where(v => v > 0).ToList();
        var tokens = keys.Where(k => k.StartsWith('g')).Select(k => Guid.TryParse(k[1..], out var g) ? g : Guid.Empty)
            .Where(g => g != Guid.Empty).ToList();
        var result = new Dictionary<string, string>();
        if (userIds.Count > 0)
            foreach (var u in await _db.Registrations
                         .Where(r => r.EventId == id && r.UserId != null && userIds.Contains(r.UserId.Value)
                             && r.User!.PhotoUrl != null)
                         .Select(r => new { r.User!.Id, r.User.PhotoUrl }).Distinct().ToListAsync())
                result[$"u{u.Id}"] = u.PhotoUrl!;
        if (tokens.Count > 0)
            foreach (var g in await _db.Registrations
                         .Where(r => r.EventId == id && r.UserId == null && tokens.Contains(r.Token) && r.GuestPhoto != null)
                         .Select(r => new { r.Token, r.GuestPhoto }).ToListAsync())
                result[$"g{g.Token}"] = g.GuestPhoto!;
        if (keys.Contains("banner")
            && await _db.Events.Where(x => x.Id == id).Select(x => x.BannerImage).FirstOrDefaultAsync() is { } banner)
            result["banner"] = banner;
        return Ok(result);
    }

    [HttpPost("presentation-images"), Authorize(Roles = Roles.Admin + "," + Roles.SuperAdmin)]
    public async Task<IActionResult> UploadPresentationImage(CancellationToken cancellationToken)
    {
        var file = await _presentationFiles.SaveAsync(Request.Body, cancellationToken);
        return file is null ? BadRequest(new { message = "Choose a supported image or GIF." }) : Ok(new { file });
    }

    [HttpGet("presentation-images/{name}"), Authorize(Policy = Permissions.ConfirmRegistrationsPolicy)]
    public IActionResult PresentationImage(string name)
    {
        var file = _presentationFiles.Open(name);
        return file is null ? NotFound() : File(file.Value.Stream, file.Value.ContentType, enableRangeProcessing: true);
    }

    // ---- Participants: browse all published events (with full info + banner) ----
    [HttpGet("browse"), Authorize]
    public async Task<ActionResult<IEnumerable<EventDto>>> Browse()
    {
        // Only self-serve events: published or closed, with the public registration link enabled.
        // Closed events are listed under their own tab; registration for them is refused.
        var events = await _db.Events.Include(e => e.Sessions).Include(e => e.Meals)
            .Where(e => EventStatus.Listed.Contains(e.Status) && e.IsPublicLinkEnabled)
            .OrderByDescending(e => e.StartsAt)
            .ToListAsync();
        var (ev, ses) = await LoadCountsAsync();
        return Ok(events.Select(e => ToDto(e, includeBanner: true, ev, ses)));
    }

    // ---- Admin / registration confirmers: single event with counts ----
    [HttpGet("{id:int}"), Authorize(Policy = Permissions.ConfirmRegistrationsPolicy)]
    public async Task<ActionResult<EventDto>> Get(int id)
    {
        var e = await _db.Events.Include(x => x.Sessions).Include(x => x.Meals)
            .FirstOrDefaultAsync(x => x.Id == id);
        if (e is null) return NotFound();
        var (ev, ses) = await LoadCountsAsync(id);
        var feedbackForm = await _db.EventFeedbackCampaigns.AsNoTracking()
            .AnyAsync(c => c.EventId == id && c.Enabled);
        return Ok(ToDto(e, includeBanner: true, ev, ses, includeMeeting: true, feedbackForm));
    }

    // ---- Public: event by slug (the landing page for both invite links and public links) ----
    // Always returns the event details when the slug resolves — an invited person reaches this
    // page from their email even for invite-only events. Whether they may actually register is
    // decided at registration time (see RegistrationsController): public link on = anyone,
    // public link off = invited emails only.
    [HttpGet("public/{slug}"), AllowAnonymous]
    public async Task<ActionResult<EventDto>> GetPublic(string slug)
    {
        var e = await _db.Events.Include(x => x.Sessions).Include(x => x.Meals)
            .FirstOrDefaultAsync(x => x.PublicSlug == slug);
        if (e is null) return NotFound();
        var (ev, ses) = await LoadCountsAsync(e.Id);
        // Anonymous page: never expose the meeting link (confirmed registrants get it by email / My Events).
        return Ok(ToDto(e, includeBanner: true, ev, ses));
    }

    [HttpPost, Authorize(Roles = Roles.Admin + "," + Roles.SuperAdmin)]
    public async Task<ActionResult<EventDto>> Create(EventUpsertRequest req)
    {
        var validationError = ValidateTitleAndSchedule(req)
            ?? ValidateBanners(req) ?? ValidateSessionPosters(req.Sessions)
            ?? ValidateMeals(req) ?? ValidateMeetingLinks(req);
        if (validationError is not null) return BadRequest(new { message = validationError });
        if (!_categories.TryEventCategory(req.Category, null, out var category))
            return BadRequest(new { message = CategoryError });

        var format = EventFormats.Normalize(req.Format);
        var e = new Event
        {
            Title = req.Title.Trim(),
            Description = req.Description,
            StartsAt = req.StartsAt,
            EndsAt = req.EndsAt,
            Venue = VenueFor(format, req.Venue),
            Format = format,
            Category = category,
            MeetingUrl = CleanUrl(req.MeetingUrl),
            IsPublicLinkEnabled = req.IsPublicLinkEnabled,
            Status = string.IsNullOrWhiteSpace(req.Status) ? EventStatus.Published : req.Status,
            Capacity = req.Capacity is > 0 ? req.Capacity : null,
            FormSchema = FormJson.WriteSchema(req.FormFields),
            BannerImage = string.IsNullOrEmpty(req.BannerImage) ? null : req.BannerImage,
            PresentationFilesJson = WritePresentation(req.PresentationFiles),
            TvBannerTransition = req.TvBannerTransition,
            DefaultCheckInImageFile = string.IsNullOrEmpty(req.DefaultCheckInImageFile) ? null : req.DefaultCheckInImageFile,
            WelcomeMessage = string.IsNullOrWhiteSpace(req.WelcomeMessage) ? null : req.WelcomeMessage.Trim(),
            RegistrationFees = string.IsNullOrWhiteSpace(req.RegistrationFees) ? null : req.RegistrationFees.Trim(),
            ScheduleJson = FormJson.WriteSchedule(req.Schedule),
            NotifyOnKitClaim = req.NotifyOnKitClaim,
            CreatedByUserId = this.UserId(),
            CompanyId = 1,
            PublicSlug = ControllerExtensions.ToSlug(req.Title, Guid.NewGuid().ToString("N")[..6]),
        };
        var sessionMap = AddSessions(e, req.Sessions);
        RebuildMeals(e, req, sessionMap);
        _db.Events.Add(e);
        await _db.SaveChangesAsync();
        await SetFeedbackFormAsync(e.Id, req.FeedbackForm);
        var (ev, ses) = await LoadCountsAsync(e.Id);
        return Ok(ToDto(e, includeBanner: true, ev, ses, includeMeeting: true, req.FeedbackForm));
    }

    [HttpPut("{id:int}"), Authorize(Roles = Roles.Admin + "," + Roles.SuperAdmin)]
    public async Task<ActionResult<EventDto>> Update(int id, EventUpsertRequest req)
    {
        var e = await _db.Events.Include(x => x.Sessions).Include(x => x.Meals)
            .FirstOrDefaultAsync(x => x.Id == id);
        if (e is null) return NotFound();

        var validationError = ValidateTitleAndSchedule(req, e)
            ?? ValidateBanners(req) ?? ValidateSessionPosters(req.Sessions)
            ?? ValidateMeals(req) ?? ValidateMeetingLinks(req);
        if (validationError is not null) return BadRequest(new { message = validationError });
        // An event may keep a category that was taken off categories.json since.
        if (!_categories.TryEventCategory(req.Category, e.Category, out var category))
            return BadRequest(new { message = CategoryError });

        // Snapshot what a calendar invite is built from, to detect changes worth re-inviting for.
        var before = InviteSnapshot.Of(e);

        var format = EventFormats.Normalize(req.Format);
        e.Title = req.Title.Trim();
        e.Description = req.Description;
        e.StartsAt = req.StartsAt;
        e.EndsAt = req.EndsAt;
        e.Venue = VenueFor(format, req.Venue);
        e.Format = format;
        e.Category = category;
        e.MeetingUrl = CleanUrl(req.MeetingUrl);
        e.IsPublicLinkEnabled = req.IsPublicLinkEnabled;
        e.Status = req.Status;
        e.Capacity = req.Capacity is > 0 ? req.Capacity : null;
        e.FormSchema = FormJson.WriteSchema(req.FormFields);
        e.BannerImage = string.IsNullOrEmpty(req.BannerImage) ? null : req.BannerImage;
        if (req.PresentationFiles is not null)
            e.PresentationFilesJson = WritePresentation(req.PresentationFiles);
        if (req.TvBannerTransition is not null)
            e.TvBannerTransition = req.TvBannerTransition;
        if (req.DefaultCheckInImageFile is not null)
            e.DefaultCheckInImageFile = req.DefaultCheckInImageFile.Length == 0 ? null : req.DefaultCheckInImageFile;
        e.WelcomeMessage = string.IsNullOrWhiteSpace(req.WelcomeMessage) ? null : req.WelcomeMessage.Trim();
        e.RegistrationFees = string.IsNullOrWhiteSpace(req.RegistrationFees) ? null : req.RegistrationFees.Trim();
        e.ScheduleJson = FormJson.WriteSchedule(req.Schedule);
        e.NotifyOnKitClaim = req.NotifyOnKitClaim;

        var sessionMap = new Dictionary<SessionUpsertRequest, Session>();
        var sessionError = await ReconcileSessions(e, req.Sessions, sessionMap);
        if (sessionError is not null) return BadRequest(new { message = sessionError });
        RebuildMeals(e, req, sessionMap);

        // Calendar details changed → bump the invite revision so re-sent invites replace the
        // calendar entry, then notify confirmed registrants and invitees after saving.
        var changes = before.Diff(e);
        // Steps of 2: a cancellation uses SEQUENCE+1, so a later re-invite always ranks above it.
        if (changes.Any) e.InviteSequence += 2;

        await _db.SaveChangesAsync();
        await SetFeedbackFormAsync(id, req.FeedbackForm);
        if (changes.Any) await SendInviteChangesAsync(e, changes);
        if (changes.AllRegistrations) await _calendars.NotifyAsync(e);

        var (ev, ses) = await LoadCountsAsync(id);
        return Ok(ToDto(e, includeBanner: true, ev, ses, includeMeeting: true, req.FeedbackForm));
    }

    // The feedback switch lives on the event form: one campaign row per event, the audience
    // frozen once (turning it back on never re-freezes it).
    private async Task SetFeedbackFormAsync(int eventId, bool enabled)
    {
        var campaign = await _db.EventFeedbackCampaigns.FindAsync(eventId);
        if (campaign is null)
        {
            if (!enabled) return;
            _db.EventFeedbackCampaigns.Add(new EventFeedbackCampaign { EventId = eventId, Enabled = true });
        }
        else
        {
            campaign.Enabled = enabled;
        }
        await _db.SaveChangesAsync();
    }

    // What an invite depends on, captured before an update so changes can be detected.
    private sealed record InviteSnapshot(
        string Format, string Title, DateTime StartsAt, DateTime EndsAt, string? MeetingUrl, string Venue,
        string Description,
        Dictionary<int, (string Title, DateTime StartsAt, DateTime EndsAt, string? MeetingUrl, string? Venue, string? Description)> Sessions)
    {
        public static InviteSnapshot Of(Event e) => new(
            EventFormats.Normalize(e.Format), e.Title, e.StartsAt, e.EndsAt, e.MeetingUrl, e.Venue, e.Description,
            e.Sessions.Where(s => s.Id > 0).ToDictionary(s => s.Id,
                s => (s.Title, s.StartsAt, s.EndsAt, s.MeetingUrl, s.Venue, s.Description)));

        public InviteChanges Diff(Event e)
        {
            // Every format has a calendar entry now. Format / event-wide details changed → everyone.
            if (Format != EventFormats.Normalize(e.Format) || Title != e.Title || StartsAt != e.StartsAt
                || EndsAt != e.EndsAt || MeetingUrl != e.MeetingUrl || Venue != e.Venue || Description != e.Description)
                return new InviteChanges(true, AllRegistrations: true, new HashSet<int>());
            // Otherwise only registrations of sub-events whose own details changed.
            var changed = e.Sessions
                .Where(s => s.Id > 0 && Sessions.TryGetValue(s.Id, out var o)
                    && (o.Title != s.Title || o.StartsAt != s.StartsAt || o.EndsAt != s.EndsAt
                        || o.MeetingUrl != s.MeetingUrl || o.Venue != s.Venue || o.Description != s.Description))
                .Select(s => s.Id).ToHashSet();
            return changed.Count > 0 ? new InviteChanges(true, false, changed) : InviteChanges.None;
        }
    }

    private sealed record InviteChanges(bool Any, bool AllRegistrations, HashSet<int> SessionIds)
    {
        public static readonly InviteChanges None = new(false, false, new HashSet<int>());
    }

    // Sends updated calendar invites (including format changes) to confirmed registrants
    // affected by an update. Delivery failures are logged, never fail the save.
    private async Task SendInviteChangesAsync(Event e, InviteChanges changes)
    {
        var regs = await _db.Registrations.Include(r => r.User).Include(r => r.Session)
            .Where(r => r.EventId == e.Id && r.ConfirmedAt != null && r.PassEmailSentAt != null)
            .ToListAsync();
        if (!changes.AllRegistrations)
            regs = regs.Where(r => r.SessionId is int sid && changes.SessionIds.Contains(sid)).ToList();

        foreach (var r in regs)
        {
            try
            {
                await _pass.SendMeetingUpdateAsync(e, r);
            }
            catch (Exception ex)
            {
                _log.LogError(ex, "Could not send meeting update for registration {Id}.", r.Id);
            }
        }
    }

    // ---- Admin: close / reopen registration ----
    [HttpPost("{id:int}/close"), Authorize(Roles = Roles.Admin + "," + Roles.SuperAdmin)]
    public async Task<ActionResult<EventDto>> Close(int id) => await SetStatus(id, EventStatus.Closed);

    [HttpPost("{id:int}/reopen"), Authorize(Roles = Roles.Admin + "," + Roles.SuperAdmin)]
    public async Task<ActionResult<EventDto>> Reopen(int id) => await SetStatus(id, EventStatus.Published);

    private async Task<ActionResult<EventDto>> SetStatus(int id, string status)
    {
        var e = await _db.Events.Include(x => x.Sessions).Include(x => x.Meals)
            .FirstOrDefaultAsync(x => x.Id == id);
        if (e is null) return NotFound();
        e.Status = status;
        await _db.SaveChangesAsync();
        var (ev, ses) = await LoadCountsAsync(id);
        return Ok(ToDto(e, includeBanner: true, ev, ses, includeMeeting: true));
    }

    [HttpDelete("{id:int}"), Authorize(Roles = Roles.Admin + "," + Roles.SuperAdmin)]
    public async Task<IActionResult> Delete(int id)
    {
        var e = await _db.Events.FindAsync(id);
        if (e is null) return NotFound();

        // Take the event off invitees' and confirmed registrants' calendars. Read them first:
        // deleting the event cascades to their rows.
        var calendarRecipients = await _calendars.RecipientsAsync(id);
        var invited = await _db.Registrations.Include(r => r.User).Include(r => r.Session)
            .Where(r => r.EventId == id && r.ConfirmedAt != null && r.PassEmailSentAt != null)
            .ToListAsync();

        _db.Events.Remove(e);
        await _db.SaveChangesAsync();

        foreach (var r in invited)
        {
            try { await _pass.SendMeetingCancelAsync(e, r, MeetingCancelReason.EventCancelled); }
            catch (Exception ex) { _log.LogError(ex, "Could not send meeting cancellation for registration {Id}.", r.Id); }
        }
        await _calendars.NotifyAsync(e, cancel: true, recipients: calendarRecipients);
        return NoContent();
    }

    // ---- Manual Viber broadcast (organizer-typed announcement to all registered Viber numbers) ----

    // How many distinct Viber numbers a broadcast would reach — shown before the organizer sends.
    [HttpGet("{id:int}/viber-recipients"), Authorize(Policy = Permissions.ConfirmRegistrationsPolicy)]
    public async Task<IActionResult> ViberRecipients(int id)
    {
        if (!await _db.Events.AnyAsync(e => e.Id == id)) return NotFound();
        var recipients = await LoadViberRecipientsAsync(id);
        return Ok(new { count = recipients.Count });
    }

    // Sends the organizer's typed message as a plain Viber text to every registered Viber number
    // (registrants whose channel is Viber or Both and who have a phone on file), de-duplicated.
    // A number whose country code is not enabled for Viber (Phone country table) counts as failed.
    // FallbackToEmail (dialog toggle): a failed number gets the message by email instead, also when
    // Viber reports the failure later. Sent through the shared flow with Viber forced (never SMS).
    [HttpPost("{id:int}/viber-broadcast"), Authorize(Policy = Permissions.ConfirmRegistrationsPolicy)]
    public async Task<IActionResult> ViberBroadcast(int id, [FromBody] ViberBroadcastRequest req)
    {
        var ev = await _db.Events.FindAsync(id);
        if (ev is null) return NotFound();

        var message = (req.Message ?? "").Trim();
        if (message.Length == 0) return BadRequest(new { message = "Type a message to send." });
        if (message.Length > 1000) return BadRequest(new { message = "Message is too long (max 1000 characters)." });

        var recipients = await LoadViberRecipientsAsync(id);
        if (recipients.Count == 0)
            return BadRequest(new { message = "No registrations with a Viber number were found for this event." });

        var viberCodes = await _db.PhoneCountries.AsNoTracking().Where(c => c.Viber).Select(c => c.CountryCode).ToListAsync();
        var route = new MobileRoute("Viber", _viber, viberCodes);
        var mobile = MessageTemplates.Broadcast(ev.Title, message);
        var html = EmailTemplates.Broadcast(ev.Title, message);
        var emailed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        int sent = 0, failed = 0, done = 0;
        // One saved email per address for the whole broadcast (an address can have several numbers),
        // and the addresses with at least one number Viber took (only those can fail later).
        var savedEmails = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var takenByViber = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var userId = this.UserId();
        await _notify.ViberBroadcastProgressAsync(userId, new(req.BroadcastId, id, 0, recipients.Count, 0, 0, 0));
        foreach (var (phone, email) in recipients)
        {
            // Fallback email only when the organizer ticked it. An address shared by two numbers
            // is emailed once. The email is saved as an .eml file for a later Viber failure, once
            // per address, and not at all when the address was already emailed.
            Func<Task<DeliveryResult>>? sendEmail = null;
            string? emailFile = null;
            var fallbackAddress = req.FallbackToEmail ? email : null;
            if (fallbackAddress is not null)
            {
                sendEmail = async () =>
                {
                    if (emailed.Contains(fallbackAddress))
                        return DeliveryResult.Sent;
                    var emailResult = await _email.SendAsync([fallbackAddress], ev.Title, html);
                    return emailResult.Accepted ? DeliveryResult.Sent : DeliveryResult.Failed;
                };
                if (!emailed.Contains(fallbackAddress))
                {
                    if (!savedEmails.TryGetValue(fallbackAddress, out emailFile))
                    {
                        emailFile = await _email.SaveAsync(new QueuedEmail([fallbackAddress], [], ev.Title, html, null, null));
                        savedEmails[fallbackAddress] = emailFile;
                    }
                }
            }

            var broadcast = new OutgoingMessage(EmailRetryKinds.Message, mobile, sendEmail, emailFile: emailFile);
            var result = await _dispatcher.SendAsync(new Recipient(phone, NotificationChannels.Viber), broadcast,
                route: route, fallbackToEmail: req.FallbackToEmail);

            // Failed / NotConfigured (provider error, Viber not set up) must not be reported as sent.
            if (result.Channels.Contains(route.Name))
            {
                sent++;
                if (fallbackAddress is not null)
                    takenByViber.Add(fallbackAddress);
            }
            else if (fallbackAddress is not null && result.Sent)
                emailed.Add(fallbackAddress);
            else
                failed++;
            await _notify.ViberBroadcastProgressAsync(userId,
                new(req.BroadcastId, id, ++done, recipients.Count, sent, emailed.Count, failed));
        }

        // Viber took none of an address's numbers, so no later failure report can need its saved email.
        foreach (var (address, file) in savedEmails)
        {
            if (!takenByViber.Contains(address))
                _emailFiles.Delete(file);
        }

        string Numbers(int n) => $"{n} Viber number{(n == 1 ? "" : "s")}";
        var reached = sent + emailed.Count;
        var parts = new List<string>();
        // Sinch only queues a Viber message; a later delivery failure is reported by its webhook.
        if (sent > 0) parts.Add($"queued for {Numbers(sent)}");
        if (emailed.Count > 0) parts.Add($"sent by email to {emailed.Count} registrant{(emailed.Count == 1 ? "" : "s")} as a fallback");
        var text = reached == 0
            ? $"Message could not be sent to any of the {Numbers(failed)}. Check the Viber setup and try again, or tick Fallback to email."
            : "Message " + string.Join(", ", parts) + (failed > 0 ? $"; {failed} could not be reached." : ".");
        return Ok(new { sent, emailed = emailed.Count, failed, message = text });
    }

    // Distinct, normalized phone numbers of registrants who opted into Viber (Viber or Both) for
    // this event, each with an email for the fallback (first one on file for that number).
    // Account registrations use the linked User's phone/channel/email; guests use theirs.
    private async Task<List<(string Phone, string? Email)>> LoadViberRecipientsAsync(int eventId)
    {
        var rows = await _db.Registrations
            .Where(r => r.EventId == eventId)
            .Select(r => new
            {
                Phone = r.User != null ? r.User.Phone : r.GuestPhone,
                Channel = r.User != null ? r.User.NotificationChannel : r.GuestNotificationChannel,
                Email = r.User != null ? r.User.Email : r.GuestEmail,
            })
            .ToListAsync();

        return rows
            .Where(x => !string.IsNullOrWhiteSpace(x.Phone) && NotificationChannels.UsesViber(x.Channel))
            .Select(x => (Phone: SinchViberService.NormalizePhone(x.Phone!), Email: string.IsNullOrWhiteSpace(x.Email) ? null : x.Email.Trim()))
            .Where(x => x.Phone.Length > 0)
            .GroupBy(x => x.Phone)
            .Select(g => (g.Key, g.Select(x => x.Email).FirstOrDefault(e => e is not null)))
            .ToList();
    }
}

// BroadcastId: chosen by the dialog and echoed in progress pushes so parallel blasts (other tabs) don't mix.
public record ViberBroadcastRequest(string? Message, bool FallbackToEmail = false, Guid? BroadcastId = null);
