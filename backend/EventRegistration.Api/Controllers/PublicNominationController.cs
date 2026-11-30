using EventRegistration.Api.Data;
using EventRegistration.Api.Models;
using EventRegistration.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace EventRegistration.Api.Controllers;

public record PublicNomineeDto(int Id, string Name, bool HasPhoto);
// Open: the eligible nominees, the voter's picks, and their ballot email.
public record PublicNominationDto(string Title, string Status, int MaxPicks, List<PublicNomineeDto> Nominees,
    List<int> MyPicks, bool Submitted, string? VoterEmail);
public record PublicNominationVoteRequest(List<int>? NomineeIds);

/// <summary>
/// The personal nomination ballot. No sign-in: the token identifies the voter, so opening the link
/// again edits the same ballot. Only an open ballot shows the email associated with its token.
/// </summary>
[ApiController]
[Route("api/nominations")]
[AllowAnonymous]
[EnableRateLimiting("nomination")]
public class PublicNominationController(AppDbContext db, NominationService nominations) : ControllerBase
{
    private const string Invalid = "This nomination link is invalid.";
    private const string NotAvailable = "This nomination is no longer available.";

    [HttpGet("{token:guid}")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<PublicNominationDto>> Open(Guid token)
    {
        if (await VoterAsync(token) is not { } voter) return NotFound(new { message = Invalid });
        var a = voter.Activity!;
        if (a.Status != ActivityStatus.Open)
            return new PublicNominationDto(a.Title, a.Status, a.MaxPicks, [], [], voter.SubmittedAt is not null, null);
        var nominees = await Nominees(voter)
            .OrderBy(p => p.User != null ? p.User.FullName : p.Name)
            .Select(p => new PublicNomineeDto(p.Id, p.User != null ? p.User.FullName : p.Name,
                p.User != null ? p.User.PhotoUrl != null : p.PhotoUrl != null))
            .ToListAsync();
        var eligibleIds = nominees.Select(n => n.Id).ToHashSet();
        var picks = await db.NominationVotes.Where(v => v.VoterParticipantId == voter.Id)
            .Select(v => v.NomineeParticipantId).ToListAsync();
        picks.RemoveAll(id => !eligibleIds.Contains(id));
        var voterEmail = await BallotEmail(voter.Id).SingleOrDefaultAsync();
        return new PublicNominationDto(a.Title, a.Status, a.MaxPicks, nominees, picks, voter.SubmittedAt is not null, voterEmail);
    }

    // Photos load only when asked (Show all, or one row), so the list itself stays light.
    [HttpGet("{token:guid}/photos")]
    public async Task<ActionResult<Dictionary<int, string>>> Photos(Guid token, [FromQuery] string? ids)
    {
        if (await VoterAsync(token) is not { } voter) return NotFound(new { message = Invalid });
        if (voter.Activity!.Status != ActivityStatus.Open) return Conflict(new { message = NotAvailable });
        var wanted = (ids ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries)
            .Select(s => int.TryParse(s, out var n) ? n : 0).Where(n => n > 0).Distinct().Take(500).ToList();
        var q = Nominees(voter);
        if (wanted.Count > 0) q = q.Where(p => wanted.Contains(p.Id));
        var rows = await q.Select(p => new { p.Id, Photo = p.User != null ? p.User.PhotoUrl : p.PhotoUrl })
            .Where(p => p.Photo != null).ToListAsync();
        return rows.ToDictionary(p => p.Id, p => p.Photo!);
    }

    // Replaces the voter's picks. 1..MaxPicks different people from the pool, never themselves.
    [HttpPost("{token:guid}")]
    public async Task<IActionResult> Submit(Guid token, PublicNominationVoteRequest req)
    {
        if (await VoterAsync(token) is not { } voter) return NotFound(new { message = Invalid });
        var a = voter.Activity!;
        if (a.Status != ActivityStatus.Open) return Conflict(new { message = NotAvailable });
        var picks = (req.NomineeIds ?? []).Distinct().ToList();
        if (picks.Count == 0) return BadRequest(new { message = "Choose at least one person." });
        if (picks.Count > a.MaxPicks)
            return BadRequest(new { message = a.MaxPicks == 1 ? "Choose one person." : $"Choose up to {a.MaxPicks} people." });
        var valid = await Nominees(voter).CountAsync(p => picks.Contains(p.Id));
        if (valid != picks.Count)
        {
            if (await OwnEntries(voter).AnyAsync(p => picks.Contains(p.Id)))
                return BadRequest(new { message = "You can't nominate yourself." });
            return BadRequest(new { message = "Choose people from the list." });
        }

        await using (var tx = await db.Database.BeginTransactionAsync())
        {
            await db.NominationVotes.Where(v => v.VoterParticipantId == voter.Id).ExecuteDeleteAsync();
            db.NominationVotes.AddRange(picks.Select(n => new NominationVote
            {
                ActivityId = a.Id,
                VoterParticipantId = voter.Id,
                NomineeParticipantId = n,
            }));
            voter.SubmittedAt = DateTime.UtcNow;
            try
            {
                await db.SaveChangesAsync();
            }
            catch (DbUpdateException)
            {
                // The same ballot sent twice at once: the other request won.
                return Conflict(new { message = "Your vote was just saved from another tab. Reload to see it." });
            }
            await tx.CommitAsync();
        }
        await nominations.NotifyChangedAsync(a.Id);
        return Ok(new { message = "Thank you, your vote is saved." });
    }

    // A deactivated account can't vote and is not on the ballot.
    private Task<ActivityParticipant?> VoterAsync(Guid token) =>
        db.ActivityParticipants.Include(p => p.Activity)
            .FirstOrDefaultAsync(p => p.Token == token && p.Activity!.Kind == ActivityKinds.Nomination &&
                (p.User == null || p.User.DeactivatedAt == null));

    private IQueryable<ActivityParticipant> Nominees(ActivityParticipant voter)
    {
        var ownIds = OwnEntries(voter).Select(p => p.Id);
        return db.ActivityParticipants.AsNoTracking()
            .Where(p => p.ActivityId == voter.ActivityId && !ownIds.Contains(p.Id) &&
                (p.User == null || p.User.DeactivatedAt == null));
    }

    private IQueryable<ActivityParticipant> OwnEntries(ActivityParticipant voter)
    {
        // Use the ballot delivery address. A linked account may have changed its email since it was added.
        var voterEmail = BallotEmail(voter.Id).Select(email => email.Trim().ToLower());

        return db.ActivityParticipants.Where(p => p.ActivityId == voter.ActivityId &&
            (p.Id == voter.Id || (voter.UserId != null && p.UserId == voter.UserId) ||
                voterEmail.Contains((p.User != null ? p.User.Email : p.Email).Trim().ToLower())));
    }

    private IQueryable<string> BallotEmail(int voterId) =>
        db.ActivityParticipants.Where(p => p.Id == voterId)
            .Select(p => p.User != null ? p.User.Email : p.Email);
}
