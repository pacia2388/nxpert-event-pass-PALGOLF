using System.Text.Json;
using EventRegistration.Api.Data;
using Microsoft.EntityFrameworkCore;

namespace EventRegistration.Api.Services;

/// <summary>
/// What FaceEmbedding stores for one face (JSON): the engine's model and matching rules, the vector
/// the duplicate-face check compares, and the enrollment templates check-in matches against.
/// Rows from before the templates (a bare JSON array) don't parse and are worked out again.
/// </summary>
public record FaceEmbeddingData(string Model, double Threshold, int TopK, float[] Embedding, List<float[]> Templates)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public string ToJson() => JsonSerializer.Serialize(this, Json);

    public static FaceEmbeddingData? Parse(string? json)
    {
        if (string.IsNullOrEmpty(json) || json[0] != '{') return null;
        try
        {
            var d = JsonSerializer.Deserialize<FaceEmbeddingData>(json, Json);
            return d is { Model.Length: > 0, Embedding.Length: > 0, Templates.Count: > 0 } ? d : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }
}

/// <summary>
/// The duplicate-face check, done by the face recognition engine (ArcFace) only and only while it
/// can be reached: a face can't be registered while the engine is down. Each person's ArcFace
/// vector is kept in FaceEmbedding, worked out from their face photo the first time it's needed
/// (AppDbContext clears it when the photo changes).
/// </summary>
public static class FaceMatcher
{
    /// <summary>
    /// Duplicate = whose face this already is; Error (with an HTTP status) = why it couldn't be
    /// checked. Embedding = the new photo's FaceEmbeddingData JSON, to store with the face.
    /// </summary>
    public record FaceCheck(string? Duplicate = null, int Status = 0, string? Error = null, string? Embedding = null);

    /// <summary>Stored in FaceEmbedding when the photo has no face the engine can find, so it isn't asked again.</summary>
    public const string NoFace = "[]";

    /// <summary>A stored face. Photo and Save are used only when its vector isn't stored yet.</summary>
    public record Candidate(string Name, string? Embedding, Func<Task<string?>> Photo, Func<string, Task> Save);

    public static readonly FaceCheck Unavailable =
        new(Status: 503, Error: "The face check is unavailable right now. Please try again in a few minutes.");

    public static double Similarity(float[] a, float[] b)
    {
        if (a.Length != b.Length) return -1; // made by another model: not comparable
        double sum = 0;
        for (var i = 0; i < a.Length; i++) sum += a[i] * b[i];
        return sum;
    }

    /// <summary>The closest stored face at or above the engine's threshold, or why the check failed.</summary>
    public static async Task<FaceCheck> CheckAsync(string? newPhoto, IEnumerable<Candidate> candidates, IFaceEngine engine)
    {
        if (string.IsNullOrEmpty(newPhoto))
            return new(Status: 400, Error: "A face photo is needed. Please retake it.");
        var mine = await engine.EmbedAsync(newPhoto);
        if (mine.Status == FaceEmbedStatus.Unavailable) return Unavailable;
        if (mine.Status == FaceEmbedStatus.NoFace)
            return new(Status: 400, Error: "No face was found in the photo. Please retake it.");

        string? best = null;
        var bestScore = double.MinValue;
        foreach (var c in candidates)
        {
            if (c.Embedding == NoFace) continue; // nothing to compare against
            var data = FaceEmbeddingData.Parse(c.Embedding);
            // Missing, from before the templates, or made with another model: work it out again.
            if (data is null || data.Model != mine.Model)
            {
                var photo = await c.Photo();
                if (string.IsNullOrEmpty(photo)) continue;
                var theirs = await EmbedJsonAsync(engine, photo);
                if (theirs is null) return Unavailable;
                await c.Save(theirs);
                if (theirs == NoFace) continue;
                data = FaceEmbeddingData.Parse(theirs)!;
            }
            var score = Similarity(mine.Vector!, data.Embedding);
            if (score >= mine.Threshold && score > bestScore) (best, bestScore) = (c.Name, score);
        }
        return new(best, Embedding: ToData(mine).ToJson());
    }

    private static FaceEmbeddingData ToData(FaceEmbedResult r) =>
        new(r.Model ?? "", r.Threshold, r.TopK, r.Vector!, r.Templates ?? [r.Vector!]);

    /// <summary>The value to store in FaceEmbedding for this photo; null while the engine can't answer.</summary>
    public static async Task<string?> EmbedJsonAsync(IFaceEngine engine, string photo, CancellationToken ct = default)
    {
        var r = await engine.EmbedAsync(photo, ct);
        return r.Status switch
        {
            FaceEmbedStatus.Ok => ToData(r).ToJson(),
            FaceEmbedStatus.NoFace => NoFace,
            _ => null,
        };
    }

    /// <summary>Is this face already registered to an account other than <paramref name="excludeUserId"/>?</summary>
    public static async Task<FaceCheck> FindDuplicateOwnerAsync(
        AppDbContext db, IFaceEngine engine, string? facePhoto, int excludeUserId, NotificationService notify)
    {
        var others = await db.Users
            .Where(u => u.Id != excludeUserId && u.FacePhoto != null)
            .Select(u => new { u.Id, u.FullName, u.FaceEmbedding })
            .ToListAsync();
        return await CheckAsync(facePhoto, others.Select(o => new Candidate(o.FullName, o.FaceEmbedding,
            () => db.Users.Where(x => x.Id == o.Id).Select(x => x.FacePhoto).SingleOrDefaultAsync(),
            v => SaveUserAsync(db, o.Id, v, notify))),
            engine);
    }

    /// <summary>
    /// Guest face capture: blocks a face already registered to any account, or to another guest of
    /// the same event. The guest's own rows (same Senate No.) are ignored so re-submitting works.
    /// </summary>
    public static async Task<FaceCheck> FindDuplicateForGuestAsync(
        AppDbContext db, IFaceEngine engine, string? facePhoto, int eventId, string? guestSenate, NotificationService notify)
    {
        var owner = await FindDuplicateOwnerAsync(db, engine, facePhoto, 0, notify);
        if (owner.Duplicate is not null || owner.Error is not null) return owner;

        var guests = await db.Registrations
            .Where(r => r.EventId == eventId && r.UserId == null && r.FacePhoto != null
                && (guestSenate == null || r.GuestSenateNo != guestSenate))
            .Select(r => new { r.Id, r.GuestFullName, r.FaceEmbedding })
            .ToListAsync();
        return await CheckAsync(facePhoto, guests.Select(g => new Candidate(g.GuestFullName ?? "another guest", g.FaceEmbedding,
            () => db.Registrations.Where(r => r.Id == g.Id).Select(r => r.FacePhoto).SingleOrDefaultAsync(),
            v => SaveGuestAsync(db, g.Id, eventId, v, notify))),
            engine);
    }

    // Bulk updates skip AppDbContext's stamping, so FaceChangedAt / UpdatedAt are set here.
    public static async Task SaveUserAsync(AppDbContext db, int id, string value, NotificationService notify, CancellationToken ct = default)
    {
        var now = DateTime.UtcNow;
        var changed = await db.Users.Where(x => x.Id == id).ExecuteUpdateAsync(s => s
            .SetProperty(x => x.FaceEmbedding, value).SetProperty(x => x.FaceChangedAt, now)
            .SetProperty(x => x.UpdatedAt, now), ct);
        if (changed > 0 && value != NoFace) await notify.UserPhotoChangedAsync(id, newFace: true);
    }

    public static async Task SaveGuestAsync(AppDbContext db, int id, int eventId, string value, NotificationService notify, CancellationToken ct = default)
    {
        var now = DateTime.UtcNow;
        var changed = await db.Registrations.Where(x => x.Id == id).ExecuteUpdateAsync(s => s
            .SetProperty(x => x.FaceEmbedding, value).SetProperty(x => x.FaceChangedAt, now)
            .SetProperty(x => x.UpdatedAt, now), ct);
        if (changed > 0 && value != NoFace) await notify.FaceGalleryChangedAsync(eventId, 1);
    }
}
