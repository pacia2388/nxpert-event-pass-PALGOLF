using System.ComponentModel.DataAnnotations;
using System.Security.Cryptography;
using EventRegistration.Api.Data;
using EventRegistration.Api.Models;
using EventRegistration.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace EventRegistration.Api.Controllers;

public record ActivityListItemDto(int Id, string Kind, string Title, string Status, int ParticipantCount, DateTime CreatedAt);
public record RafflePrizeDto(int Id, string Name, int Quantity, int Awarded);
public record ActivityDto(int Id, string Kind, string Title, string Status, int WheelCount, int MaxPicks, int Places,
    DateTime CreatedAt, List<RafflePrizeDto> Prizes);
// Photos are left out of the list (data URLs are large); GET {id}/photos returns them.
public record ActivityParticipantDto(int Id, int? UserId, string Name, string Email, string? Gender, bool HasPhoto,
    bool External, int Entries, string InviteStatus, DateTime? SentAt, DateTime? SubmittedAt, bool HasWon = false);
public record ParticipantAddResult(int Added, int Skipped, List<string> NotFound);
public record RaffleWinnerDto(int DrawId, int? ParticipantId, string Name, string Email, string? PhotoUrl,
    string? Gender, int WheelIndex, string? PrizeName);
public record RaffleSpinResult(Guid SpinId, List<RaffleWinnerDto> Winners);
public record RaffleDrawDto(int Id, Guid SpinId, int WheelIndex, int? ParticipantId, string WinnerName,
    string WinnerEmail, string? PrizeName, DateTime DrawnAt);

public record ActivityCreateRequest([Required] string Kind, [StringLength(300)] string? Title);
public record ActivityUpdateRequest([StringLength(300)] string Title,
    [Range(1, Activity.MaxWheels)] int? WheelCount, [Range(1, 50)] int? MaxPicks,
    [Range(1, Activity.MaxPlaces)] int? Places);
public record ParticipantEmailsRequest([MaxLength(200)] List<string> Emails);
public record ParticipantsFromEventRequest([Range(1, int.MaxValue)] int EventId);
public record ExternalParticipantRequest([StringLength(200)] string Name, [StringLength(256)] string Email,
    string? Gender, [StringLength(2_000_000)] string? Photo);
public record ParticipantEntriesRequest([Range(0, 1000)] int Entries);
public record RafflePrizeRequest([StringLength(200)] string Name, [Range(1, 10_000)] int Quantity);
public record RafflePrizeOrderRequest([Required] int[] PrizeIds);
public record RaffleSpinRequest(int? PrizeId);

// Activities menu (admin): saved raffle wheels and nominations sharing one participant pool shape.
[ApiController]
[Route("api/activities")]
[Authorize(Roles = Roles.Admin + "," + Roles.SuperAdmin)]
public class ActivitiesController(AppDbContext db, UserFieldCatalog userFields, NominationService nominations)
    : ControllerBase
{
    // ---- Activities ----

    [HttpGet]
    public async Task<ActionResult<List<ActivityListItemDto>>> List([FromQuery] string? kind)
    {
        var q = db.Activities.AsNoTracking();
        if (!string.IsNullOrWhiteSpace(kind)) q = q.Where(a => a.Kind == kind);
        return await q.OrderByDescending(a => a.CreatedAt)
            .Select(a => new ActivityListItemDto(a.Id, a.Kind, a.Title, a.Status, a.Participants.Count, a.CreatedAt))
            .ToListAsync();
    }

    [HttpGet("{id:int}")]
    public async Task<ActionResult<ActivityDto>> Get(int id)
    {
        var a = await db.Activities.AsNoTracking().Include(x => x.Prizes).FirstOrDefaultAsync(x => x.Id == id);
        return a is null ? NotFound() : ToDto(a);
    }

    [HttpPost]
    public async Task<ActionResult<ActivityDto>> Create(ActivityCreateRequest req)
    {
        if (!ActivityKinds.IsValid(req.Kind)) return BadRequest(new { message = "Kind must be Raffle or Nomination." });
        var title = string.IsNullOrWhiteSpace(req.Title) ? $"{req.Kind} – {DateTime.Now:d MMM yyyy}" : req.Title.Trim();
        if (TitleError(title) is { } error) return BadRequest(new { message = error });
        var a = new Activity { Kind = req.Kind, Title = title, CreatedByUserId = this.UserId() };
        db.Activities.Add(a);
        await db.SaveChangesAsync();
        return ToDto(a);
    }

    [HttpPut("{id:int}")]
    public async Task<ActionResult<ActivityDto>> Update(int id, ActivityUpdateRequest req)
    {
        var a = await db.Activities.Include(x => x.Prizes).FirstOrDefaultAsync(x => x.Id == id);
        if (a is null) return NotFound();
        var title = (req.Title ?? "").Trim();
        if (TitleError(title) is { } error) return BadRequest(new { message = error });
        a.Title = title;
        if (req.WheelCount is int wheels) a.WheelCount = wheels;
        if (req.MaxPicks is int picks && picks != a.MaxPicks)
        {
            // Ballots already cast were checked against the old limit.
            if (a.Status == ActivityStatus.Open)
                return Conflict(new { message = "Close the nomination before changing picks per ballot." });
            a.MaxPicks = picks;
        }
        if (req.Places is int places) a.Places = places;
        await db.SaveChangesAsync();
        return ToDto(a);
    }

    [HttpDelete("{id:int}")]
    public async Task<IActionResult> Delete(int id)
    {
        var a = await db.Activities.FindAsync(id);
        if (a is null) return NotFound();
        // Votes reference participants with NoAction, so they go first.
        await db.NominationVotes.Where(v => v.ActivityId == id).ExecuteDeleteAsync();
        db.Activities.Remove(a);
        await db.SaveChangesAsync();
        return NoContent();
    }

    // ---- Participants ----

    [HttpGet("{id:int}/participants")]
    public async Task<ActionResult<List<ActivityParticipantDto>>> Participants(int id)
    {
        if (!await db.Activities.AnyAsync(a => a.Id == id)) return NotFound();
        var genderOn = userFields.GenderEnabled;
        return await db.ActivityParticipants.AsNoTracking().Where(p => p.ActivityId == id)
            .OrderBy(p => p.Name)
            .Select(p => new ActivityParticipantDto(p.Id, p.UserId,
                p.User != null ? p.User.FullName : p.Name,
                p.Email,
                p.User != null ? (genderOn ? p.User.Gender : null) : p.Gender,
                p.User != null ? p.User.PhotoUrl != null : p.PhotoUrl != null,
                p.UserId == null, p.Entries, p.InviteStatus, p.SentAt, p.SubmittedAt,
                db.RaffleDraws.Any(d => d.ParticipantId == p.Id)))
            .ToListAsync();
    }

    // Participant id -> photo data URL, only for those that have one.
    [HttpGet("{id:int}/photos")]
    public async Task<ActionResult<Dictionary<int, string>>> Photos(int id)
    {
        var rows = await db.ActivityParticipants.AsNoTracking().Where(p => p.ActivityId == id)
            .Select(p => new { p.Id, Photo = p.User != null ? p.User.PhotoUrl : p.PhotoUrl })
            .Where(p => p.Photo != null)
            .ToListAsync();
        return rows.ToDictionary(p => p.Id, p => p.Photo!);
    }

    // System users by email (active accounts only). Emails already in the pool are skipped.
    [HttpPost("{id:int}/participants")]
    public async Task<ActionResult<ParticipantAddResult>> AddByEmail(int id, ParticipantEmailsRequest req)
    {
        if (!await db.Activities.AnyAsync(a => a.Id == id)) return NotFound();
        var emails = (req.Emails ?? []).Select(e => (e ?? "").Trim().ToLowerInvariant())
            .Where(e => e.Length > 0).Distinct().ToList();
        if (emails.Count == 0) return BadRequest(new { message = "Enter at least one email." });
        // "*@company.com" adds every active user with an email at that domain.
        var domains = emails.Where(e => e.StartsWith("*@")).ToList();
        if (domains.FirstOrDefault(d => !DomainPattern.IsMatch(d[2..])) is { } bad)
            return BadRequest(new { message = $"\"{bad}\" is not a valid domain. Use *@company.com." });
        var exact = emails.Except(domains).ToList();
        var users = await db.Users.Where(u => exact.Contains(u.Email) && u.DeactivatedAt == null).ToListAsync();
        var notFound = exact.Except(users.Select(u => u.Email)).ToList();
        foreach (var d in domains)
        {
            var suffix = d[1..]; // "@company.com"
            var matched = await db.Users.Where(u => u.Email.EndsWith(suffix) && u.DeactivatedAt == null).ToListAsync();
            if (matched.Count == 0) notFound.Add(d);
            users.AddRange(matched.Where(m => users.All(u => u.Id != m.Id)));
        }
        var (added, skipped) = await AddUsersAsync(id, users);
        return new ParticipantAddResult(added, skipped, notFound);
    }

    // Confirmed registrants of an event, one per email. Registrants with no email are skipped
    // (email is the participant's identity); a guest whose email has an account joins as that user.
    [HttpPost("{id:int}/participants/from-event")]
    public async Task<ActionResult<ParticipantAddResult>> AddFromEvent(int id, ParticipantsFromEventRequest req)
    {
        if (!await db.Activities.AnyAsync(a => a.Id == id)) return NotFound();
        if (!await db.Events.AnyAsync(e => e.Id == req.EventId)) return NotFound(new { message = "Event not found." });
        var regs = await db.Registrations.AsNoTracking().Include(r => r.User)
            .Where(r => r.EventId == req.EventId && r.ConfirmedAt != null)
            .OrderBy(r => r.Id).ToListAsync();
        var noEmail = 0;
        var people = new List<(string Email, string Name, string? Phone)>();
        foreach (var r in regs)
        {
            if (r.User?.DeactivatedAt is not null) continue;
            var email = r.DisplayEmail?.Trim().ToLowerInvariant();
            if (string.IsNullOrEmpty(email)) { noEmail++; continue; }
            if (people.Any(p => p.Email == email)) continue; // sub-event rows of the same person
            people.Add((email, r.DisplayName, r.DisplayPhone));
        }
        var emails = people.Select(p => p.Email).ToList();
        var users = await db.Users.Where(u => emails.Contains(u.Email) && u.DeactivatedAt == null).ToListAsync();
        var (added, skipped) = await AddUsersAsync(id, users);
        var existing = await PoolEmailsAsync(id);
        foreach (var guest in people.Where(p => users.All(u => u.Email != p.Email)))
        {
            if (!existing.Add(guest.Email)) { skipped++; continue; }
            db.ActivityParticipants.Add(new ActivityParticipant
            {
                ActivityId = id,
                Email = guest.Email,
                Name = guest.Name,
                Phone = guest.Phone,
            });
            added++;
        }
        await db.SaveChangesAsync();
        return new ParticipantAddResult(added, skipped + noEmail, []);
    }

    // A person outside the user list: name + email, optional gender and photo.
    [HttpPost("{id:int}/participants/external")]
    public async Task<ActionResult<ActivityParticipantDto>> AddExternal(int id, ExternalParticipantRequest req)
    {
        if (!await db.Activities.AnyAsync(a => a.Id == id)) return NotFound();
        var name = (req.Name ?? "").Trim();
        if (name.Length < 2 || name.Length > 200 || UserAccountHelper.HasControlChars(name))
            return BadRequest(new { message = "Name must be 2–200 characters." });
        var email = (req.Email ?? "").Trim().ToLowerInvariant();
        if (email.Length > 256 || !UserAccountHelper.IsValidEmail(email))
            return BadRequest(new { message = "Enter a valid email." });
        string? gender = null;
        if (!string.IsNullOrWhiteSpace(req.Gender))
        {
            gender = Array.Find(Genders.All, g => g.Equals(req.Gender.Trim(), StringComparison.OrdinalIgnoreCase));
            if (gender is null) return BadRequest(new { message = "Gender must be Male or Female." });
        }
        if (!string.IsNullOrEmpty(req.Photo) &&
            (!req.Photo.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase) || req.Photo.Length > 2_000_000))
            return BadRequest(new { message = "The photo must be an image of about 1.5 MB or less." });
        if (await db.Users.AnyAsync(u => u.Email == email))
            return Conflict(new { message = "This email belongs to a user. Add them by email instead." });
        if (await db.ActivityParticipants.AnyAsync(p => p.ActivityId == id && p.Email == email))
            return Conflict(new { message = "This email is already in the list." });
        var p = new ActivityParticipant
        {
            ActivityId = id,
            Email = email,
            Name = name,
            Gender = gender,
            PhotoUrl = string.IsNullOrEmpty(req.Photo) ? null : req.Photo,
        };
        db.ActivityParticipants.Add(p);
        await db.SaveChangesAsync();
        return new ActivityParticipantDto(p.Id, null, p.Name, p.Email, p.Gender, p.PhotoUrl != null, true,
            p.Entries, p.InviteStatus, null, null);
    }

    // Copies another activity's pool (raffle <-> nomination). Entries come along; links do not.
    [HttpPost("{id:int}/participants/from-activity/{sourceId:int}")]
    public async Task<ActionResult<ParticipantAddResult>> CopyFrom(int id, int sourceId)
    {
        if (id == sourceId) return BadRequest(new { message = "Choose a different activity." });
        if (!await db.Activities.AnyAsync(a => a.Id == id)) return NotFound();
        var source = await db.ActivityParticipants.AsNoTracking().Include(p => p.User)
            .Where(p => p.ActivityId == sourceId).ToListAsync();
        if (source.Count == 0 && !await db.Activities.AnyAsync(a => a.Id == sourceId))
            return NotFound(new { message = "Activity not found." });
        var existing = await PoolEmailsAsync(id);
        int added = 0, skipped = 0;
        foreach (var s in source)
        {
            if (s.User?.DeactivatedAt is not null || !existing.Add(s.Email)) { skipped++; continue; }
            db.ActivityParticipants.Add(new ActivityParticipant
            {
                ActivityId = id,
                UserId = s.UserId,
                Email = s.Email,
                Name = s.Name,
                Phone = s.Phone,
                Gender = s.Gender,
                PhotoUrl = s.PhotoUrl,
                Entries = s.Entries,
            });
            added++;
        }
        await db.SaveChangesAsync();
        return new ParticipantAddResult(added, skipped, []);
    }

    // Raffle +/-: sets a person's entries; 0 removes them from the pool.
    [HttpPatch("{id:int}/participants/{pid:int}")]
    public async Task<IActionResult> SetEntries(int id, int pid, ParticipantEntriesRequest req)
    {
        var p = await db.ActivityParticipants.FirstOrDefaultAsync(x => x.Id == pid && x.ActivityId == id);
        if (p is null) return NotFound();
        // 0 entries takes a person off the wheel; a winner stays on the list (their win is on record).
        if (req.Entries == 0 && !await HasWonAsync(p.Id)) return await RemoveAsync(p);
        p.Entries = req.Entries;
        await db.SaveChangesAsync();
        return NoContent();
    }

    [HttpDelete("{id:int}/participants/{pid:int}")]
    public async Task<IActionResult> RemoveParticipant(int id, int pid)
    {
        var p = await db.ActivityParticipants.FirstOrDefaultAsync(x => x.Id == pid && x.ActivityId == id);
        if (p is null) return NotFound();
        if (await HasWonAsync(p.Id))
            return Conflict(new { message = "This person already won, so they stay on the list. Set their entries to 0 to take them off the wheel." });
        return await RemoveAsync(p);
    }

    // ---- Raffle: prizes, spin, winners ----

    [HttpPost("{id:int}/prizes")]
    public async Task<ActionResult<RafflePrizeDto>> AddPrize(int id, RafflePrizeRequest req)
    {
        if (await LoadRaffleAsync(id) is not { } a) return NotFound();
        var name = (req.Name ?? "").Trim();
        if (name.Length == 0) return BadRequest(new { message = "Prize name is required." });
        if (await PrizeNameTakenAsync(id, name, exceptId: null)) return DuplicatePrize(name);
        var order = await db.RafflePrizes.Where(p => p.ActivityId == id).MaxAsync(p => (int?)p.SortOrder) ?? 0;
        var prize = new RafflePrize { ActivityId = a.Id, Name = name, Quantity = req.Quantity, SortOrder = order + 1 };
        db.RafflePrizes.Add(prize);
        await db.SaveChangesAsync();
        return new RafflePrizeDto(prize.Id, prize.Name, prize.Quantity, prize.Awarded);
    }

    [HttpPut("{id:int}/prizes/order")]
    public async Task<ActionResult<ActivityDto>> ReorderPrizes(int id, RafflePrizeOrderRequest req)
    {
        var raffle = await db.Activities.Include(a => a.Prizes)
            .FirstOrDefaultAsync(a => a.Id == id && a.Kind == ActivityKinds.Raffle);
        if (raffle is null) return NotFound();

        var prizes = raffle.Prizes.ToDictionary(p => p.Id);
        if (req.PrizeIds.Length != prizes.Count || !prizes.Keys.ToHashSet().SetEquals(req.PrizeIds))
            return Conflict(new { message = "The prize list has changed. Reload the raffle and try again." });

        for (var i = 0; i < req.PrizeIds.Length; i++)
        {
            var prize = prizes[req.PrizeIds[i]];
            prize.SortOrder = i + 1;
            // Write the complete order atomically even if concurrent requests move different prizes.
            db.Entry(prize).Property(p => p.SortOrder).IsModified = true;
        }
        try
        {
            await db.SaveChangesAsync();
        }
        catch (DbUpdateConcurrencyException)
        {
            return Conflict(new { message = "The prize list has changed. Reload the raffle and try again." });
        }
        return ToDto(raffle);
    }

    [HttpPut("{id:int}/prizes/{prizeId:int}")]
    public async Task<ActionResult<RafflePrizeDto>> UpdatePrize(int id, int prizeId, RafflePrizeRequest req)
    {
        var prize = await db.RafflePrizes.FirstOrDefaultAsync(p => p.Id == prizeId && p.ActivityId == id);
        if (prize is null) return NotFound();
        var name = (req.Name ?? "").Trim();
        if (name.Length == 0) return BadRequest(new { message = "Prize name is required." });
        if (await PrizeNameTakenAsync(id, name, exceptId: prize.Id)) return DuplicatePrize(name);
        if (req.Quantity < prize.Awarded)
            return BadRequest(new { message = $"{prize.Awarded} already awarded; quantity can't be lower." });
        prize.Name = name;
        prize.Quantity = req.Quantity;
        await db.SaveChangesAsync();
        return new RafflePrizeDto(prize.Id, prize.Name, prize.Quantity, prize.Awarded);
    }

    // Winners already drawn keep the prize name they were given.
    [HttpDelete("{id:int}/prizes/{prizeId:int}")]
    public async Task<IActionResult> DeletePrize(int id, int prizeId)
    {
        var prize = await db.RafflePrizes.FirstOrDefaultAsync(p => p.Id == prizeId && p.ActivityId == id);
        if (prize is null) return NotFound();
        if (prize.Awarded > 0 || await db.RaffleDraws.AnyAsync(d => d.PrizeId == prizeId))
            return Conflict(new { message = "Someone already won this prize, so it can't be removed." });
        db.RafflePrizes.Remove(prize);
        await db.SaveChangesAsync();
        return NoContent();
    }

    // Draws one winner per wheel from the shared pool, weighted by entries, never the same person
    // twice in one spin. Drawn here (not in the browser) so the record can be trusted; the wheel
    // animation lands on the returned winner.
    [HttpPost("{id:int}/spin")]
    public async Task<ActionResult<RaffleSpinResult>> Spin(int id, RaffleSpinRequest req)
    {
        if (await LoadRaffleAsync(id) is not { } a) return NotFound();
        var pool = await db.ActivityParticipants.AsNoTracking().Include(p => p.User)
            .Where(p => p.ActivityId == id && p.Entries > 0).ToListAsync();
        if (pool.Count < a.WheelCount)
            return BadRequest(new { message = $"Add at least {a.WheelCount} people to spin {a.WheelCount} wheel(s)." });

        RafflePrize? prize = null;
        if (req.PrizeId is int prizeId)
        {
            prize = await db.RafflePrizes.AsNoTracking().FirstOrDefaultAsync(p => p.Id == prizeId && p.ActivityId == id);
            if (prize is null) return NotFound(new { message = "Prize not found." });
            // Conditional update: two spins at once can't award more than the quantity.
            var claimed = await db.RafflePrizes
                .Where(p => p.Id == prizeId && p.Awarded + a.WheelCount <= p.Quantity)
                .ExecuteUpdateAsync(s => s.SetProperty(p => p.Awarded, p => p.Awarded + a.WheelCount));
            if (claimed == 0)
                return Conflict(new { message = $"Only {prize.Quantity - prize.Awarded} of \"{prize.Name}\" left." });
        }

        var winners = PickWinners(pool, a.WheelCount);
        var spinId = Guid.NewGuid();
        var draws = winners.Select((p, i) => new RaffleDraw
        {
            ActivityId = id,
            ParticipantId = p.Id,
            WinnerName = p.User?.FullName ?? p.Name,
            WinnerEmail = p.Email,
            PrizeId = prize?.Id,
            PrizeName = prize?.Name,
            SpinId = spinId,
            WheelIndex = i,
            DrawnByUserId = this.UserId(),
        }).ToList();
        db.RaffleDraws.AddRange(draws);
        await db.SaveChangesAsync();

        var genderOn = userFields.GenderEnabled;
        return new RaffleSpinResult(spinId, draws.Select((d, i) => new RaffleWinnerDto(d.Id, d.ParticipantId,
            d.WinnerName, d.WinnerEmail, winners[i].User?.PhotoUrl ?? winners[i].PhotoUrl,
            winners[i].User is { } u ? (genderOn ? u.Gender : null) : winners[i].Gender,
            d.WheelIndex, d.PrizeName)).ToList());
    }

    [HttpGet("{id:int}/draws")]
    public async Task<ActionResult<List<RaffleDrawDto>>> Draws(int id) =>
        await db.RaffleDraws.AsNoTracking().Where(d => d.ActivityId == id)
            .OrderByDescending(d => d.DrawnAt).ThenBy(d => d.WheelIndex)
            .Select(d => new RaffleDrawDto(d.Id, d.SpinId, d.WheelIndex, d.ParticipantId, d.WinnerName,
                d.WinnerEmail, d.PrizeName, d.DrawnAt))
            .ToListAsync();

    // Weighted draw without replacement (crypto RNG).
    public static List<ActivityParticipant> PickWinners(List<ActivityParticipant> pool, int count)
    {
        var left = pool.ToList();
        var picked = new List<ActivityParticipant>(count);
        for (var w = 0; w < count && left.Count > 0; w++)
        {
            var roll = RandomNumberGenerator.GetInt32(left.Sum(p => p.Entries));
            var i = 0;
            while (roll >= left[i].Entries) roll -= left[i++].Entries;
            picked.Add(left[i]);
            left.RemoveAt(i);
        }
        return picked;
    }

    // ---- Nomination: status, ballot links, live board, results ----

    // Open makes every ballot link work. Needs at least two people and settings that fit the pool
    // (nobody may vote for themselves).
    [HttpPost("{id:int}/open")]
    public async Task<ActionResult<ActivityDto>> Open(int id)
    {
        if (await LoadNominationAsync(id) is not { } a) return NotFound();
        var count = await db.ActivityParticipants.CountAsync(p => p.ActivityId == id);
        if (count < 2) return BadRequest(new { message = "Add at least two people before opening." });
        if (a.MaxPicks > count - 1)
            return BadRequest(new { message = $"Picks per ballot can be at most {count - 1} for {count} people." });
        if (a.Places > count)
            return BadRequest(new { message = $"Places can be at most {count} for {count} people." });
        a.Status = ActivityStatus.Open;
        await db.SaveChangesAsync();
        await nominations.NotifyChangedAsync(id);
        return ToDto(a);
    }

    // Close stops voting (links then say it is no longer available) and allows showing the winners.
    [HttpPost("{id:int}/close")]
    public async Task<ActionResult<ActivityDto>> Close(int id)
    {
        if (await LoadNominationAsync(id) is not { } a) return NotFound();
        if (a.Status != ActivityStatus.Open) return Conflict(new { message = "This nomination is not open." });
        a.Status = ActivityStatus.Closed;
        await db.SaveChangesAsync();
        await nominations.NotifyChangedAsync(id);
        return ToDto(a);
    }

    // Sends the personal link to everyone not sent yet; links only go out while it is open.
    [HttpPost("{id:int}/invites/send")]
    public async Task<ActionResult<object>> SendInvites(int id, CancellationToken cancellationToken)
    {
        if (await LoadNominationAsync(id) is not { } a) return NotFound();
        if (a.Status != ActivityStatus.Open) return Conflict(new { message = "Open the nomination before sending links." });
        return new { sent = await nominations.SendInvitesAsync(a, null, cancellationToken) };
    }

    [HttpPost("{id:int}/invites/{pid:int}/send")]
    public async Task<ActionResult<object>> ResendInvite(int id, int pid, CancellationToken cancellationToken)
    {
        if (await LoadNominationAsync(id) is not { } a) return NotFound();
        if (a.Status != ActivityStatus.Open) return Conflict(new { message = "Open the nomination before sending links." });
        if (!await db.ActivityParticipants.AnyAsync(p => p.Id == pid && p.ActivityId == id)) return NotFound();
        return new { sent = await nominations.SendInvitesAsync(a, pid, cancellationToken) };
    }

    // Who leads is hidden here (aliases, no ids or names) so the board can be shown on a screen.
    [HttpGet("{id:int}/live")]
    public async Task<ActionResult<NominationLiveDto>> Live(int id)
    {
        if (await LoadNominationAsync(id) is not { } a) return NotFound();
        return await nominations.LiveAsync(a);
    }

    [HttpGet("{id:int}/results")]
    public async Task<ActionResult<List<NominationResultPlace>>> Results(int id)
    {
        if (await LoadNominationAsync(id) is not { } a) return NotFound();
        if (a.Status != ActivityStatus.Closed)
            return Conflict(new { message = "Close the nomination to see the winners." });
        return await nominations.ResultsAsync(a);
    }

    // ---- helpers ----

    // Prize names are unique per raffle, ignoring case and outer spaces (name is already trimmed).
    private Task<bool> PrizeNameTakenAsync(int activityId, string name, int? exceptId)
    {
        var lower = name.ToLower();
        return db.RafflePrizes.AnyAsync(p =>
            p.ActivityId == activityId && p.Id != exceptId && p.Name.ToLower() == lower);
    }

    private ConflictObjectResult DuplicatePrize(string name) =>
        Conflict(new { message = $"A prize named \"{name}\" is already on this raffle." });

    private static string? TitleError(string title) =>
        title.Length is < 3 or > 300 || UserAccountHelper.HasControlChars(title)
            ? "Title must be 3–300 characters." : null;

    private static ActivityDto ToDto(Activity a) => new(a.Id, a.Kind, a.Title, a.Status, a.WheelCount, a.MaxPicks,
        a.Places, a.CreatedAt,
        a.Prizes.OrderBy(p => p.SortOrder).ThenBy(p => p.Id).Select(p => new RafflePrizeDto(p.Id, p.Name, p.Quantity, p.Awarded)).ToList());

    private Task<Activity?> LoadNominationAsync(int id) =>
        db.Activities.Include(a => a.Prizes).FirstOrDefaultAsync(a => a.Id == id && a.Kind == ActivityKinds.Nomination);

    private Task<Activity?> LoadRaffleAsync(int id) =>
        db.Activities.FirstOrDefaultAsync(a => a.Id == id && a.Kind == ActivityKinds.Raffle);

    private async Task<HashSet<string>> PoolEmailsAsync(int id) =>
        (await db.ActivityParticipants.Where(p => p.ActivityId == id).Select(p => p.Email).ToListAsync())
        .ToHashSet(StringComparer.OrdinalIgnoreCase);

    // Adds users not yet in the pool (does not save). Name/phone/gender are copied for the record;
    // the participant list reads them live from the account.
    private async Task<(int Added, int Skipped)> AddUsersAsync(int id, List<User> users)
    {
        var existing = await PoolEmailsAsync(id);
        int added = 0, skipped = 0;
        foreach (var u in users)
        {
            if (!existing.Add(u.Email)) { skipped++; continue; }
            db.ActivityParticipants.Add(new ActivityParticipant
            {
                ActivityId = id,
                UserId = u.Id,
                Email = u.Email,
                Name = u.FullName,
                Phone = u.Phone,
                Gender = u.Gender,
            });
            added++;
        }
        await db.SaveChangesAsync();
        return (added, skipped);
    }

    // Votes reference participants with NoAction, so they are removed first. Draws keep their copy.
    private static readonly System.Text.RegularExpressions.Regex DomainPattern =
        new(@"^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$", System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    private Task<bool> HasWonAsync(int participantId) =>
        db.RaffleDraws.AnyAsync(d => d.ParticipantId == participantId);

    private async Task<IActionResult> RemoveAsync(ActivityParticipant p)
    {
        await db.NominationVotes
            .Where(v => v.VoterParticipantId == p.Id || v.NomineeParticipantId == p.Id).ExecuteDeleteAsync();
        db.ActivityParticipants.Remove(p);
        await db.SaveChangesAsync();
        return NoContent();
    }
}
