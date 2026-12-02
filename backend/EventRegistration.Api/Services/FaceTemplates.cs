using EventRegistration.Api.Data;
using EventRegistration.Api.Models;
using Microsoft.EntityFrameworkCore;

namespace EventRegistration.Api.Services;

/// <summary>
/// An event's saved ArcFace face data (FaceEmbedding), read straight from the database: no engine
/// call, no photos. People are keyed "u{userId}" (member) or "g{registration token}" (guest).
/// </summary>
public static class FaceTemplates
{
    /// <summary>One person with a face. Data is null while their templates aren't worked out yet.</summary>
    public record Person(string PersonId, string Name, DateTime FaceChangedAt, bool Changed, FaceEmbeddingData? Data);

    /// <summary>
    /// Everyone registered for the event who has a face (confirmed only when asked), members once
    /// even when registered for several sub-events.
    /// </summary>
    public static async Task<List<Person>> ForEventAsync(AppDbContext db, int eventId, bool confirmedOnly,
        DateTime? since = null, CancellationToken ct = default)
    {
        var rows = await db.Registrations
            .Where(r => r.EventId == eventId && (!confirmedOnly || r.ConfirmedAt != null)
                && (r.User != null
                    ? r.User.FacePhoto != null
                    : r.FacePhoto != null))
            .Select(r => new
            {
                r.UserId,
                r.Token,
                Name = r.User != null ? r.User.FullName : r.GuestFullName,
                At = r.User != null ? r.User.FaceChangedAt : r.FaceChangedAt,
                Changed = since == null || r.FaceChangedAt > since || (r.User != null && r.User.FaceChangedAt > since),
                Vector = r.User != null ? r.User.FaceEmbedding : r.FaceEmbedding,
            })
            .Select(r => new
            {
                r.UserId,
                r.Token,
                r.Name,
                r.At,
                r.Changed,
                Embedding = r.Changed
                    ? r.Vector : null,
            })
            .ToListAsync(ct);
        return rows
            .Select(r => new Person(r.UserId is int uid ? $"u{uid}" : $"g{r.Token}", r.Name ?? "Guest",
                r.At, r.Changed, FaceEmbeddingData.Parse(r.Embedding)))
            .OrderByDescending(p => p.Changed)
            .DistinctBy(p => p.PersonId)
            .ToList();
    }

    /// <summary>
    /// The face data for the local bundle. People = those whose templates changed since
    /// <paramref name="since"/> (everyone without it) and match the newest model; NotReady = changed
    /// people without usable templates (QR only for now); Current = everyone with a face, so the
    /// browser drops the rest. Model is null when nothing changed (the browser keeps its own).
    /// </summary>
    public static OfflineFaceDataDto ToOffline(List<Person> people)
    {
        // Only changed people carry their data (ForEventAsync), so these are the changed ones.
        var latest = people.Where(p => p.Data is not null).MaxBy(p => p.FaceChangedAt)?.Data;
        return new OfflineFaceDataDto(latest?.Model, latest?.Threshold ?? 0, latest?.TopK ?? 0,
            people.Where(p => p.Data is not null && p.Data.Model == latest!.Model)
                .Select(p => new OfflineFacePersonDto(p.PersonId, p.Name, p.Data!.Templates)).ToList(),
            people.Where(p => p.Changed && (p.Data is null || p.Data.Model != latest!.Model))
                .Select(p => p.PersonId).ToList(),
            people.Select(p => p.PersonId).ToList());
    }
}
