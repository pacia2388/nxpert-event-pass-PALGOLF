using EventRegistration.Api.Data;
using Microsoft.EntityFrameworkCore;

namespace EventRegistration.Api.Services;

/// <summary>
/// Catches up faces whose FaceEmbedding is missing (the engine was down when the face was saved),
/// from before the check-in templates (a bare JSON array), or made with another model than the
/// engine's; worked out from the stored face capture.
/// Looks again every 10 minutes once nothing is left. While the face engine can't be reached it
/// waits and tries again.
/// </summary>
public class FaceEmbeddingBackfill(IServiceScopeFactory scopes, ILogger<FaceEmbeddingBackfill> log) : BackgroundService
{
    private const int BatchSize = 50;
    private static readonly TimeSpan RetryAfter = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan CheckAgainAfter = TimeSpan.FromMinutes(10);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var filled = 0;
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                using var scope = scopes.CreateScope();
                var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
                var engine = scope.ServiceProvider.GetRequiredService<IFaceEngine>();
                var model = await engine.ModelAsync(stoppingToken);
                var (done, engineDown) = model is null ? (0, true) : await RunBatchAsync(db, engine, model, scope.ServiceProvider.GetRequiredService<NotificationService>(), stoppingToken);
                filled += done;
                if (!engineDown && done == 0)
                {
                    if (filled > 0) log.LogInformation("Face data caught up: {Count} faces filled in", filled);
                    filled = 0;
                    // Faces saved while the engine was down (offline sync) or a new engine model.
                    await Task.Delay(CheckAgainAfter, stoppingToken);
                    continue;
                }
                if (engineDown)
                {
                    log.LogWarning("Face engine unavailable; past face data will be filled in later");
                    await Task.Delay(RetryAfter, stoppingToken);
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
            catch (Exception ex)
            {
                log.LogError(ex, "Filling in past face data failed; retrying later");
                await Task.Delay(RetryAfter, stoppingToken);
            }
        }
    }

    /// <summary>Fills in one batch of members, then guests. Returns how many were filled and whether the engine was down.</summary>
    public static async Task<(int Done, bool EngineDown)> RunBatchAsync(
        AppDbContext db, IFaceEngine engine, string model, NotificationService notify, CancellationToken ct)
    {
        var done = 0;
        // Stale = missing, or not tagged with the engine's model (a bare array has no tag). NoFace stays.
        var tag = $"\"model\":\"{model}\"";
        var users = await db.Users
            .Where(u => (u.FaceEmbedding == null || (u.FaceEmbedding != FaceMatcher.NoFace && !u.FaceEmbedding.Contains(tag)))
                && u.FacePhoto != null)
            .OrderBy(u => u.Id).Take(BatchSize)
            .Select(u => new { u.Id, Photo = u.FacePhoto })
            .ToListAsync(ct);
        foreach (var u in users)
        {
            var value = await FaceMatcher.EmbedJsonAsync(engine, u.Photo!, ct);
            if (value is null) return (done, true);
            await FaceMatcher.SaveUserAsync(db, u.Id, value, notify, ct);
            done++;
        }

        var guests = await db.Registrations
            .Where(r => r.UserId == null
                && (r.FaceEmbedding == null || (r.FaceEmbedding != FaceMatcher.NoFace && !r.FaceEmbedding.Contains(tag)))
                && r.FacePhoto != null)
            .OrderBy(r => r.Id).Take(BatchSize)
            .Select(r => new { r.Id, r.EventId, Photo = r.FacePhoto })
            .ToListAsync(ct);
        foreach (var r in guests)
        {
            var value = await FaceMatcher.EmbedJsonAsync(engine, r.Photo!, ct);
            if (value is null) return (done, true);
            await FaceMatcher.SaveGuestAsync(db, r.Id, r.EventId, value, notify, ct);
            done++;
        }
        return (done, false);
    }
}
