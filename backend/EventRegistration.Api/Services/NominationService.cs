using EventRegistration.Api.Data;
using EventRegistration.Api.Hubs;
using EventRegistration.Api.Models;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;

namespace EventRegistration.Api.Services;

// A place on the live board while voting is open: the nominee is hidden behind an alias.
public record NominationLivePlace(int Place, string Alias, string? Gender, int Votes);
public record NominationLiveDto(string Status, int Submitted, int Total, List<NominationLivePlace> Places);
// Revealed only after the nomination is closed. Ties share a place.
public record NominationResultPlace(int Place, int ParticipantId, string Name, string? Gender, string? PhotoUrl, int Votes);

/// <summary>
/// Nominations: sends each participant their personal ballot link through
/// <see cref="MessageDispatcher"/> (their own channel; mobile falls back to email), ranks the votes,
/// and hides who holds each place behind an alias until the nomination is closed.
/// </summary>
public class NominationService(AppDbContext db, MessageDispatcher dispatcher, EmailSender sender,
    IConfiguration config, TimeProvider time, UserFieldCatalog userFields, IHubContext<NotificationHub> hub,
    ILogger<NominationService> log)
{
    public const string ChangedEvent = "nominationChanged";

    /// <summary>
    /// Sends the ballot link to every participant still Pending, or to one participant again.
    /// Returns how many were delivered.
    /// </summary>
    public async Task<int> SendInvitesAsync(Activity activity, int? participantId = null,
        CancellationToken cancellationToken = default)
    {
        if (participantId is int one)
            await db.ActivityParticipants.Where(p => p.Id == one && p.ActivityId == activity.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(p => p.InviteStatus, FeedbackRecipientStatus.Pending), cancellationToken);
        var rows = await db.ActivityParticipants.Include(p => p.User)
            .Where(p => p.ActivityId == activity.Id && p.InviteStatus == FeedbackRecipientStatus.Pending)
            .Where(p => participantId == null || p.Id == participantId)
            .OrderBy(p => p.Id).ToListAsync(cancellationToken);
        var frontend = config["App:FrontendBaseUrl"]?.TrimEnd('/') ?? "http://localhost:4200";
        var sent = 0;
        foreach (var p in rows)
        {
            if (cancellationToken.IsCancellationRequested) break;
            if (p.User?.DeactivatedAt is not null) continue;
            // Claim first: two admins pressing Send never send the same link twice.
            var claimedAt = time.GetUtcNow().UtcDateTime;
            var claimed = await db.ActivityParticipants
                .Where(x => x.Id == p.Id && x.InviteStatus == FeedbackRecipientStatus.Pending)
                .ExecuteUpdateAsync(s => s.SetProperty(x => x.InviteStatus, FeedbackRecipientStatus.Sending)
                    .SetProperty(x => x.SentAt, claimedAt), cancellationToken);
            if (claimed == 0) continue;

            var name = p.User?.FullName ?? p.Name;
            var email = p.User?.Email ?? p.Email;
            var phone = p.User?.Phone ?? p.Phone;
            // The user's own choice; externals have no account, so email.
            var channel = p.User?.NotificationChannel ?? NotificationChannels.Email;
            if (string.IsNullOrWhiteSpace(phone) && channel is NotificationChannels.Viber or NotificationChannels.Both)
                channel = NotificationChannels.Email;
            var url = $"{frontend}/nomination/{p.Token}";
            const string subject = "Your nomination ballot";
            var html = EmailTemplates.NominationInvite(activity.Title, name, url);
            // Mobile preferred: keep the email so a Viber failure reported later still sends it.
            string? emailFile = null;
            if (channel == NotificationChannels.Viber)
                emailFile = await sender.SaveAsync(new QueuedEmail([email], [], subject, html, null, null));
            // Kind Message: a later retry sends the saved .eml as is (there is no registration to rebuild from).
            var message = new OutgoingMessage(EmailRetryKinds.Message,
                MessageTemplates.NominationInvite(activity.Title, name, url),
                email: async () =>
                {
                    var result = await sender.SendAsync([email], subject, html, includeDefaultCc: false);
                    return result.Accepted ? DeliveryResult.Sent : DeliveryResult.Failed;
                },
                emailFile: emailFile);
            try
            {
                // Viber/SMS first for mobile-preferred people, then email (the user's decision).
                var delivery = await dispatcher.SendAsync(new Recipient(phone, channel), message, fallbackToEmail: true);
                p.InviteStatus = delivery.Sent ? FeedbackRecipientStatus.Sent : FeedbackRecipientStatus.Failed;
                if (delivery.Sent) sent++;
            }
            catch (Exception ex)
            {
                log.LogError(ex, "Nomination link {Id} could not be sent.", p.Id);
                p.InviteStatus = FeedbackRecipientStatus.Failed;
            }
            p.SentAt = time.GetUtcNow().UtcDateTime;
            await db.SaveChangesAsync(cancellationToken);
        }
        return sent;
    }

    /// <summary>The live board: vote counts per place, nominees hidden behind aliases.</summary>
    public async Task<NominationLiveDto> LiveAsync(Activity activity)
    {
        var pool = await PoolAsync(activity.Id);
        var ranked = await RankAsync(activity);
        var reserved = pool.SelectMany(p => p.Name.Split(' ', StringSplitOptions.RemoveEmptyEntries))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var places = ranked.Select(r =>
        {
            var gender = pool.First(p => p.Id == r.NomineeId).Gender;
            var alias = NominationAliases.Pick(gender, NominationAliases.Seed(activity.Id, r.Place, r.NomineeId), reserved, used);
            return new NominationLivePlace(r.Place, alias, gender, r.Votes);
        }).ToList();
        return new NominationLiveDto(activity.Status, pool.Count(p => p.SubmittedAt != null), pool.Count, places);
    }

    /// <summary>The winners with names and photos (call only once the nomination is closed).</summary>
    public async Task<List<NominationResultPlace>> ResultsAsync(Activity activity)
    {
        var pool = await PoolAsync(activity.Id);
        var ranked = await RankAsync(activity);
        return ranked.Select(r =>
        {
            var p = pool.First(x => x.Id == r.NomineeId);
            return new NominationResultPlace(r.Place, p.Id, p.Name, p.Gender, p.PhotoUrl, r.Votes);
        }).ToList();
    }

    /// <summary>Tells admin screens that the board changed (they reload it).</summary>
    public async Task NotifyChangedAsync(int activityId)
    {
        try
        {
            await hub.Clients.Group(NotificationHub.AdminGroup).SendAsync(ChangedEvent, activityId);
        }
        catch (Exception ex)
        {
            log.LogWarning(ex, "Could not push the nomination change for {ActivityId}.", activityId);
        }
    }

    private sealed record PoolRow(int Id, string Name, string? Gender, string? PhotoUrl, DateTime? SubmittedAt);
    private sealed record Ranked(int Place, int NomineeId, int Votes);

    private async Task<List<PoolRow>> PoolAsync(int activityId)
    {
        var genderOn = userFields.GenderEnabled;
        return await db.ActivityParticipants.AsNoTracking().Where(p => p.ActivityId == activityId)
            .Select(p => new PoolRow(p.Id, p.User != null ? p.User.FullName : p.Name,
                p.User != null ? (genderOn ? p.User.Gender : null) : p.Gender,
                p.User != null ? p.User.PhotoUrl : p.PhotoUrl, p.SubmittedAt))
            .ToListAsync();
    }

    // Most votes first. Equal counts share a place (1, 1, 2 ...); only the first Places places count.
    private async Task<List<Ranked>> RankAsync(Activity activity)
    {
        var counts = await db.NominationVotes.AsNoTracking().Where(v => v.ActivityId == activity.Id)
            .GroupBy(v => v.NomineeParticipantId)
            .Select(g => new { NomineeId = g.Key, Votes = g.Count() })
            .ToListAsync();
        var levels = counts.Select(c => c.Votes).Distinct().OrderDescending().Take(activity.Places).ToList();
        return counts.Where(c => levels.Contains(c.Votes))
            .Select(c => new Ranked(levels.IndexOf(c.Votes) + 1, c.NomineeId, c.Votes))
            .OrderBy(r => r.Place).ThenBy(r => r.NomineeId).ToList();
    }
}
