using System.Security.Cryptography;
using System.Text;
using EventRegistration.Api.Data;
using EventRegistration.Api.Models;
using EventRegistration.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace EventRegistration.Api.Controllers;

/// <summary>
/// Service-to-service endpoints for the face recognition engine (facerog-engine). The engine has no
/// user session, so it authenticates with a shared key in the X-Face-Engine-Key header
/// (FaceEngine:ApiKey). The endpoints are disabled (404) while no key is configured.
/// </summary>
[ApiController]
[Route("api/face-engine")]
[AllowAnonymous]
public class FaceEngineController : ControllerBase
{
    public const string KeyHeader = FaceEngineClient.KeyHeader;

    private readonly AppDbContext _db;
    private readonly IConfiguration _config;

    public FaceEngineController(AppDbContext db, IConfiguration config)
    {
        _db = db;
        _config = config;
    }

    /// <summary>
    /// The event's registrants who have a photo, for the engine to build its recognition gallery.
    /// PersonId is "u{userId}" for account registrations (checked in via /api/checkin/user) and
    /// "g{token}" for guest registrations (checked in via /api/checkin by token). A member registered
    /// for several sub-events appears once.
    /// </summary>
    [HttpGet("events/{id:int}/gallery")]
    public async Task<ActionResult<IEnumerable<FaceEngineGalleryItem>>> Gallery(int id)
    {
        if (RejectRequest() is { } rejected) return rejected;

        if (!await _db.Events.AnyAsync(e => e.Id == id)) return NotFound();

        var regs = await _db.Registrations
            .Where(r => r.EventId == id && (r.User != null
                ? r.User.FacePhoto != null : r.FacePhoto != null))
            .Select(r => new
            {
                r.UserId,
                r.Token,
                Name = r.User != null ? r.User.FullName : r.GuestFullName,
                Photo = r.User != null ? r.User.FacePhoto : r.FacePhoto,
            })
            .ToListAsync();

        var items = regs
            .Select(r => new FaceEngineGalleryItem(
                r.UserId is int uid ? $"u{uid}" : $"g{r.Token}",
                r.Name ?? "Guest",
                r.Photo!))
            .DistinctBy(i => i.PersonId)
            .ToList();
        return Ok(items);
    }

    /// <summary>
    /// The event's saved ArcFace templates (FaceEmbedding), so the engine loads faces without
    /// pulling and embedding photos. With since (the GeneratedAt of the engine's copy) only people
    /// whose face changed since then are listed; Current lists everyone, so the engine drops the rest.
    /// PhotoHash changes with the photo: fetch it again (people/{personId}/photo) only then.
    /// </summary>
    [HttpGet("events/{id:int}/templates")]
    public async Task<ActionResult<FaceEngineTemplates>> Templates(int id, [FromQuery] DateTime? since)
    {
        if (RejectRequest() is { } rejected) return rejected;
        if (!await _db.Events.AnyAsync(e => e.Id == id)) return NotFound();

        var generatedAt = DateTime.UtcNow;
        var people = await FaceTemplates.ForEventAsync(_db, id, confirmedOnly: false, since?.ToUniversalTime(),
            HttpContext.RequestAborted);
        return Ok(new FaceEngineTemplates(generatedAt,
            people.Where(p => p.Data is not null)
                .Select(p => new FaceEngineTemplatePerson(p.PersonId, p.Name, p.FaceChangedAt.Ticks.ToString("x"),
                    p.Data!.Model, p.Data.Templates))
                .ToList(),
            people.Where(p => p.Changed && p.Data is null).Select(p => p.PersonId).ToList(),
            people.Select(p => p.PersonId).ToList()));
    }

    /// <summary>The stored face capture for a person in the event gallery.</summary>
    [HttpGet("events/{id:int}/people/{personId}/photo")]
    public async Task<IActionResult> PersonPhoto(int id, string personId)
    {
        if (RejectRequest() is { } rejected) return rejected;
        string? photo = null;
        if (personId.StartsWith('u') && int.TryParse(personId[1..], out var uid))
            photo = await _db.Registrations.Where(r => r.EventId == id && r.UserId == uid)
                .Select(r => r.User!.FacePhoto).FirstOrDefaultAsync();
        else if (personId.StartsWith('g') && Guid.TryParse(personId[1..], out var token))
            photo = await _db.Registrations.Where(r => r.EventId == id && r.UserId == null && r.Token == token)
                .Select(r => r.FacePhoto).FirstOrDefaultAsync();
        return FaceEngineClient.DecodeDataUrl(photo) is { } image ? File(image.Bytes, image.Type) : NotFound();
    }

    /// <summary>
    /// Which of the given events are over, so the engine can delete its copy of their faces: those
    /// past the last day of the event and its sub-events (check-in stays open through that day,
    /// see CheckInController), and those that no longer exist.
    /// </summary>
    [HttpGet("events/finished")]
    public async Task<ActionResult<IEnumerable<int>>> FinishedEvents([FromQuery] int[] ids)
    {
        if (RejectRequest() is { } rejected) return rejected;

        var events = await _db.Events
            .Where(e => ids.Contains(e.Id))
            .Select(e => new { e.Id, e.EndsAt, LastSessionEnd = e.Sessions.Max(s => (DateTime?)s.EndsAt) })
            .ToListAsync();

        // Times are wall-clock, like the check-in window.
        var today = DateTime.Now.Date;
        var running = events
            .Where(e => today <= (e.LastSessionEnd > e.EndsAt ? e.LastSessionEnd.Value : e.EndsAt).Date)
            .Select(e => e.Id)
            .ToHashSet();
        return Ok(ids.Distinct().Where(id => !running.Contains(id)));
    }

    private ActionResult? RejectRequest()
    {
        var configuredKey = _config["FaceEngine:ApiKey"];
        if (string.IsNullOrEmpty(configuredKey)) return NotFound();
        return KeyMatches(Request.Headers[KeyHeader].ToString(), configuredKey) ? null : Unauthorized();
    }

    private static bool KeyMatches(string provided, string expected) =>
        CryptographicOperations.FixedTimeEquals(
            SHA256.HashData(Encoding.UTF8.GetBytes(provided)),
            SHA256.HashData(Encoding.UTF8.GetBytes(expected)));
}
