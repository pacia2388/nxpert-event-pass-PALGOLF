using System.Net;
using System.Net.Http.Json;
using EventRegistration.Api.Controllers;
using EventRegistration.Api.Data;
using EventRegistration.Api.Models;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace EventRegistration.Api.Tests;

// The weighted draw itself: no repeats in one spin, more entries = more wins.
public class RafflePickTests
{
    private static ActivityParticipant P(int id, int entries) =>
        new() { Id = id, Email = $"p{id}@example.com", Name = $"P{id}", Entries = entries };

    [Fact]
    public void One_spin_never_picks_the_same_person_twice()
    {
        var pool = new List<ActivityParticipant> { P(1, 5), P(2, 1), P(3, 1) };
        for (var i = 0; i < 200; i++)
        {
            var winners = ActivitiesController.PickWinners(pool, 3);
            Assert.Equal(3, winners.Select(w => w.Id).Distinct().Count());
        }
    }

    [Fact]
    public void More_entries_win_more_often()
    {
        var pool = new List<ActivityParticipant> { P(1, 1), P(2, 3) };
        var heavy = Enumerable.Range(0, 4000).Count(_ => ActivitiesController.PickWinners(pool, 1)[0].Id == 2);
        // Expected 3000 (75%); the band is over 15 standard deviations wide.
        Assert.InRange(heavy, 2600, 3400);
    }
}

// Raffle API: building the pool, prizes, spinning several wheels, and removing a winner's entries.
[Collection("api")]
public class RaffleTests(ApiFixture api)
{
    private sealed record ActivityBody(int Id, string Kind, string Title, int WheelCount, List<PrizeBody> Prizes);
    private sealed record PrizeBody(int Id, string Name, int Quantity, int Awarded);
    private sealed record ParticipantBody(int Id, int? UserId, string Name, string Email, string? Gender,
        bool HasPhoto, bool External, int Entries, bool HasWon = false);
    private sealed record AddBody(int Added, int Skipped, List<string> NotFound);
    private sealed record WinnerBody(int DrawId, int? ParticipantId, string Name, string Email, int WheelIndex,
        string? PrizeName);
    private sealed record SpinBody(Guid SpinId, List<WinnerBody> Winners);
    private sealed record DrawBody(int Id, Guid SpinId, int? ParticipantId, string WinnerName, string? PrizeName);

    private static async Task<ActivityBody> CreateAsync(HttpClient admin, string kind = "Raffle", string? title = null)
    {
        var res = await admin.PostAsJsonAsync("/api/activities", new { kind, title });
        res.EnsureSuccessStatusCode();
        return (await res.Content.ReadFromJsonAsync<ActivityBody>())!;
    }

    private static async Task<List<ParticipantBody>> PoolAsync(HttpClient admin, int id) =>
        (await admin.GetFromJsonAsync<List<ParticipantBody>>($"/api/activities/{id}/participants"))!;

    private static async Task AddExternalAsync(HttpClient admin, int id, string name) =>
        (await admin.PostAsJsonAsync($"/api/activities/{id}/participants/external",
            new { name, email = ApiFixture.NewEmail() })).EnsureSuccessStatusCode();

    [Fact]
    public async Task A_new_raffle_gets_a_default_title_and_needs_admin()
    {
        var admin = await api.AdminAsync();
        var raffle = await CreateAsync(admin);
        Assert.StartsWith("Raffle – ", raffle.Title);
        Assert.Equal(1, raffle.WheelCount);

        var anon = await api.Anonymous().GetAsync("/api/activities");
        Assert.Equal(HttpStatusCode.Unauthorized, anon.StatusCode);
        var player = await api.CreateUserAsync(admin, "Participant");
        var playerClient = await api.SignInAsync(player.Email, ApiFixture.UserPassword);
        Assert.Equal(HttpStatusCode.Forbidden, (await playerClient.GetAsync("/api/activities")).StatusCode);
    }

    [Fact]
    public async Task Users_are_added_by_email_and_externals_by_name_and_email()
    {
        var admin = await api.AdminAsync();
        var raffle = await CreateAsync(admin, title: "Users and externals");
        var user = await api.CreateUserAsync(admin, "Participant", "Ana");
        var missing = ApiFixture.NewEmail();

        var res = await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/participants",
            new { emails = new[] { $"  {user.Email.ToUpperInvariant()} ", missing } });
        var added = (await res.Content.ReadFromJsonAsync<AddBody>())!;
        Assert.Equal(1, added.Added);
        Assert.Equal([missing], added.NotFound);

        // Adding the same user again is skipped, not duplicated.
        var again = (await (await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/participants",
            new { emails = new[] { user.Email } })).Content.ReadFromJsonAsync<AddBody>())!;
        Assert.Equal(0, again.Added);
        Assert.Equal(1, again.Skipped);

        var external = await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/participants/external",
            new { name = "Guest Star", email = ApiFixture.NewEmail(), gender = "female", photo = "data:image/png;base64,AA==" });
        external.EnsureSuccessStatusCode();
        // A user's email can't be added as an outsider.
        var clash = await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/participants/external",
            new { name = "Copy", email = user.Email });
        Assert.Equal(HttpStatusCode.Conflict, clash.StatusCode);
        var badGender = await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/participants/external",
            new { name = "Odd", email = ApiFixture.NewEmail(), gender = "x" });
        Assert.Equal(HttpStatusCode.BadRequest, badGender.StatusCode);

        var pool = await PoolAsync(admin, raffle.Id);
        Assert.Equal(2, pool.Count);
        var guest = pool.Single(p => p.External);
        Assert.Equal("Female", guest.Gender);
        Assert.True(guest.HasPhoto);
        Assert.Equal(user.Id, pool.Single(p => !p.External).UserId);

        var photos = (await admin.GetFromJsonAsync<Dictionary<int, string>>($"/api/activities/{raffle.Id}/photos"))!;
        Assert.Equal("data:image/png;base64,AA==", photos[guest.Id]);
    }

    [Fact]
    public async Task Event_attendees_are_the_confirmed_registrants_once_each_by_email()
    {
        var admin = await api.AdminAsync();
        var raffle = await CreateAsync(admin, title: "From event");
        var user = await api.CreateUserAsync(admin, "Participant", "Ben");
        var guestEmail = ApiFixture.NewEmail();
        int eventId;
        using (var scope = api.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var ev = new Event
            {
                Title = "Raffle event",
                Venue = "Course",
                StartsAt = DateTime.Now.AddDays(1),
                EndsAt = DateTime.Now.AddDays(1).AddHours(4),
                Status = EventStatus.Published,
                PublicSlug = $"raffle-{Guid.NewGuid():N}"[..20],
                CreatedByUserId = user.Id,
            };
            db.Events.Add(ev);
            await db.SaveChangesAsync();
            eventId = ev.Id;
            Registration Reg(int? userId, string? email, bool confirmed) => new()
            {
                EventId = eventId,
                UserId = userId,
                GuestFullName = userId is null ? "Guest Golfer" : null,
                GuestEmail = email,
                RegisteredAt = DateTime.Now,
                Token = Guid.NewGuid(),
                ConfirmedAt = confirmed ? DateTime.Now : null,
            };
            db.Registrations.AddRange(
                Reg(user.Id, null, true),
                Reg(null, guestEmail, true), Reg(null, guestEmail, true), // same guest twice: added once
                Reg(null, ApiFixture.NewEmail(), false), // pending: left out
                Reg(null, null, true)); // no email: skipped
            await db.SaveChangesAsync();
        }

        var res = await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/participants/from-event", new { eventId });
        var added = (await res.Content.ReadFromJsonAsync<AddBody>())!;
        Assert.Equal(2, added.Added);

        var pool = await PoolAsync(admin, raffle.Id);
        Assert.Equal(2, pool.Count);
        Assert.Contains(pool, p => p.UserId == user.Id);
        Assert.Contains(pool, p => p.Email == guestEmail && p.External && p.Name == "Guest Golfer");
    }

    [Fact]
    public async Task Two_wheels_draw_two_different_winners_record_them_and_use_up_the_prize()
    {
        var admin = await api.AdminAsync();
        var raffle = await CreateAsync(admin, title: "Two wheels");
        (await admin.PutAsJsonAsync($"/api/activities/{raffle.Id}", new { title = "Two wheels", wheelCount = 2 }))
            .EnsureSuccessStatusCode();
        await AddExternalAsync(admin, raffle.Id, "Only One");

        // One person can't fill two wheels.
        var tooFew = await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/spin", new { });
        Assert.Equal(HttpStatusCode.BadRequest, tooFew.StatusCode);
        await AddExternalAsync(admin, raffle.Id, "Second Person");
        await AddExternalAsync(admin, raffle.Id, "Third Person");

        var prizeRes = await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/prizes", new { name = "Golf bag", quantity = 3 });
        var prize = (await prizeRes.Content.ReadFromJsonAsync<PrizeBody>())!;

        var spin = (await (await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/spin", new { prizeId = prize.Id }))
            .Content.ReadFromJsonAsync<SpinBody>())!;
        Assert.Equal(2, spin.Winners.Count);
        Assert.NotEqual(spin.Winners[0].ParticipantId, spin.Winners[1].ParticipantId);
        Assert.All(spin.Winners, w => Assert.Equal("Golf bag", w.PrizeName));
        Assert.Equal([0, 1], spin.Winners.Select(w => w.WheelIndex));

        var draws = (await admin.GetFromJsonAsync<List<DrawBody>>($"/api/activities/{raffle.Id}/draws"))!;
        Assert.Equal(2, draws.Count);
        Assert.All(draws, d => Assert.Equal(spin.SpinId, d.SpinId));

        var detail = (await admin.GetFromJsonAsync<ActivityBody>($"/api/activities/{raffle.Id}"))!;
        Assert.Equal(2, detail.Prizes.Single().Awarded);
        // 1 left, 2 wheels: refused, and nothing is drawn.
        var empty = await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/spin", new { prizeId = prize.Id });
        Assert.Equal(HttpStatusCode.Conflict, empty.StatusCode);
        Assert.Equal(2, (await admin.GetFromJsonAsync<List<DrawBody>>($"/api/activities/{raffle.Id}/draws"))!.Count);
        // Quantity can't drop below what was awarded.
        var lower = await admin.PutAsJsonAsync($"/api/activities/{raffle.Id}/prizes/{prize.Id}", new { name = "Golf bag", quantity = 1 });
        Assert.Equal(HttpStatusCode.BadRequest, lower.StatusCode);
    }

    [Fact]
    public async Task A_winner_loses_one_entry_or_all_and_the_record_stays()
    {
        var admin = await api.AdminAsync();
        var raffle = await CreateAsync(admin, title: "Remove entries");
        await AddExternalAsync(admin, raffle.Id, "Lucky Person");
        var lucky = (await PoolAsync(admin, raffle.Id)).Single();

        (await admin.PatchAsJsonAsync($"/api/activities/{raffle.Id}/participants/{lucky.Id}", new { entries = 3 }))
            .EnsureSuccessStatusCode();
        var spin = (await (await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/spin", new { }))
            .Content.ReadFromJsonAsync<SpinBody>())!;
        Assert.Equal(lucky.Id, spin.Winners.Single().ParticipantId);

        // Remove 1 entry.
        (await admin.PatchAsJsonAsync($"/api/activities/{raffle.Id}/participants/{lucky.Id}", new { entries = 2 }))
            .EnsureSuccessStatusCode();
        Assert.Equal(2, (await PoolAsync(admin, raffle.Id)).Single().Entries);
        // 0 entries (or Remove all) takes a winner off the wheel but keeps them on the list.
        (await admin.PatchAsJsonAsync($"/api/activities/{raffle.Id}/participants/{lucky.Id}", new { entries = 0 }))
            .EnsureSuccessStatusCode();
        var kept = (await PoolAsync(admin, raffle.Id)).Single();
        Assert.Equal(0, kept.Entries);
        Assert.True(kept.HasWon);
        // ...and nobody is left to spin.
        Assert.Equal(HttpStatusCode.BadRequest,
            (await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/spin", new { })).StatusCode);
        // A winner can't be removed from the list.
        Assert.Equal(HttpStatusCode.Conflict,
            (await admin.DeleteAsync($"/api/activities/{raffle.Id}/participants/{lucky.Id}")).StatusCode);

        var draw = (await admin.GetFromJsonAsync<List<DrawBody>>($"/api/activities/{raffle.Id}/draws"))!.Single();
        Assert.Equal("Lucky Person", draw.WinnerName);
    }

    [Fact]
    public async Task A_prize_name_is_unique_per_raffle_ignoring_case_and_spaces()
    {
        var admin = await api.AdminAsync();
        var raffle = await CreateAsync(admin, title: "Unique prizes");
        var other = await CreateAsync(admin, title: "Other raffle");
        var mug = (await (await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/prizes", new { name = "Mug", quantity = 1 }))
            .Content.ReadFromJsonAsync<PrizeBody>())!;
        var cap = (await (await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/prizes", new { name = "Cap", quantity = 1 }))
            .Content.ReadFromJsonAsync<PrizeBody>())!;

        // Adding the same name again (any case, extra spaces) is refused.
        Assert.Equal(HttpStatusCode.Conflict,
            (await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/prizes", new { name = "  mUG ", quantity = 2 })).StatusCode);
        // Renaming a prize to another prize's name is refused; keeping its own name is fine.
        Assert.Equal(HttpStatusCode.Conflict,
            (await admin.PutAsJsonAsync($"/api/activities/{raffle.Id}/prizes/{cap.Id}", new { name = "MUG", quantity = 1 })).StatusCode);
        (await admin.PutAsJsonAsync($"/api/activities/{raffle.Id}/prizes/{mug.Id}", new { name = "Mug", quantity = 3 }))
            .EnsureSuccessStatusCode();
        // Another raffle may use the same name.
        (await admin.PostAsJsonAsync($"/api/activities/{other.Id}/prizes", new { name = "Mug", quantity = 1 }))
            .EnsureSuccessStatusCode();

        Assert.Equal(2, (await admin.GetFromJsonAsync<ActivityBody>($"/api/activities/{raffle.Id}"))!.Prizes.Count);
    }

    [Fact]
    public async Task The_prize_order_is_saved_and_a_duplicate_id_is_rejected()
    {
        var admin = await api.AdminAsync();
        var raffle = await CreateAsync(admin, title: "Ordered prizes");
        var prizesUrl = $"/api/activities/{raffle.Id}/prizes";
        var mug = await admin.PostAsJsonAsync(prizesUrl, new { name = "Mug", quantity = 1 });
        var cap = await admin.PostAsJsonAsync(prizesUrl, new { name = "Cap", quantity = 2 });
        mug.EnsureSuccessStatusCode();
        cap.EnsureSuccessStatusCode();
        var first = (await mug.Content.ReadFromJsonAsync<PrizeBody>())!;
        var second = (await cap.Content.ReadFromJsonAsync<PrizeBody>())!;

        var order = new[] { second.Id, first.Id };
        var moved = await admin.PutAsJsonAsync(prizesUrl + "/order", new { prizeIds = order });
        moved.EnsureSuccessStatusCode();
        Assert.Equal(new[] { second, first }, (await moved.Content.ReadFromJsonAsync<ActivityBody>())!.Prizes);

        var duplicate = await admin.PutAsJsonAsync(prizesUrl + "/order", new { prizeIds = new[] { first.Id, first.Id } });
        Assert.Equal(HttpStatusCode.Conflict, duplicate.StatusCode);
        var reloaded = (await admin.GetFromJsonAsync<ActivityBody>($"/api/activities/{raffle.Id}"))!;
        Assert.Equal(new[] { second, first }, reloaded.Prizes);
    }

    [Fact]
    public async Task A_won_prize_cannot_be_deleted_and_a_non_winner_can_still_be_removed()
    {
        var admin = await api.AdminAsync();
        var raffle = await CreateAsync(admin, title: "Keep won prizes");
        await AddExternalAsync(admin, raffle.Id, "Winner Person");
        var won = (await (await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/prizes", new { name = "Cap", quantity = 2 }))
            .Content.ReadFromJsonAsync<PrizeBody>())!;
        var unused = (await (await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/prizes", new { name = "Towel", quantity = 1 }))
            .Content.ReadFromJsonAsync<PrizeBody>())!;
        (await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/spin", new { prizeId = won.Id })).EnsureSuccessStatusCode();

        Assert.Equal(HttpStatusCode.Conflict,
            (await admin.DeleteAsync($"/api/activities/{raffle.Id}/prizes/{won.Id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent,
            (await admin.DeleteAsync($"/api/activities/{raffle.Id}/prizes/{unused.Id}")).StatusCode);
        Assert.Equal("Cap", (await admin.GetFromJsonAsync<ActivityBody>($"/api/activities/{raffle.Id}"))!.Prizes.Single().Name);

        // Someone who never won is removed as before (Delete or 0 entries).
        await AddExternalAsync(admin, raffle.Id, "Never Won");
        await AddExternalAsync(admin, raffle.Id, "Also Never Won");
        var pool = await PoolAsync(admin, raffle.Id);
        var a = pool.Single(p => p.Name == "Never Won");
        var b = pool.Single(p => p.Name == "Also Never Won");
        Assert.False(a.HasWon);
        Assert.Equal(HttpStatusCode.NoContent,
            (await admin.DeleteAsync($"/api/activities/{raffle.Id}/participants/{a.Id}")).StatusCode);
        (await admin.PatchAsJsonAsync($"/api/activities/{raffle.Id}/participants/{b.Id}", new { entries = 0 }))
            .EnsureSuccessStatusCode();
        Assert.Equal(["Winner Person"], (await PoolAsync(admin, raffle.Id)).Select(p => p.Name));
    }

    [Fact]
    public async Task A_domain_wildcard_adds_every_active_user_at_that_domain()
    {
        var admin = await api.AdminAsync();
        var raffle = await CreateAsync(admin, title: "Whole company");
        var domain = $"co{Guid.NewGuid():N}".Substring(0, 12) + ".example.com";
        using (var scope = api.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.Users.AddRange(
                new User { Email = $"a@{domain}", Username = $"a@{domain}", FullName = "Staff A", Role = Roles.Participant },
                new User { Email = $"b@{domain}", Username = $"b@{domain}", FullName = "Staff B", Role = Roles.Participant },
                new User { Email = $"gone@{domain}", Username = $"gone@{domain}", FullName = "Gone", Role = Roles.Participant, DeactivatedAt = DateTime.UtcNow },
                new User { Email = $"x@not{domain}", Username = $"x@not{domain}", FullName = "Other", Role = Roles.Participant });
            await db.SaveChangesAsync();
        }

        var res = await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/participants",
            new { emails = new[] { $"*@{domain}", "*@nobody-here.example.org" } });
        res.EnsureSuccessStatusCode();
        var body = (await res.Content.ReadFromJsonAsync<AddBody>())!;
        Assert.Equal(2, body.Added);
        Assert.Equal(["*@nobody-here.example.org"], body.NotFound);
        Assert.Equal(["Staff A", "Staff B"], (await PoolAsync(admin, raffle.Id)).Select(p => p.Name).Order());

        var bad = await admin.PostAsJsonAsync($"/api/activities/{raffle.Id}/participants", new { emails = new[] { "*@%" } });
        Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);
    }

    [Fact]
    public async Task A_nomination_cannot_be_spun_and_pools_copy_between_activities()
    {
        var admin = await api.AdminAsync();
        var raffle = await CreateAsync(admin, title: "Source raffle");
        await AddExternalAsync(admin, raffle.Id, "Copied Person");
        var nomination = await CreateAsync(admin, "Nomination", "Best golfer");

        var spin = await admin.PostAsJsonAsync($"/api/activities/{nomination.Id}/spin", new { });
        Assert.Equal(HttpStatusCode.NotFound, spin.StatusCode);

        var copy = (await (await admin.PostAsync($"/api/activities/{nomination.Id}/participants/from-activity/{raffle.Id}", null))
            .Content.ReadFromJsonAsync<AddBody>())!;
        Assert.Equal(1, copy.Added);
        Assert.Equal("Copied Person", (await PoolAsync(admin, nomination.Id)).Single().Name);

        (await admin.DeleteAsync($"/api/activities/{nomination.Id}")).EnsureSuccessStatusCode();
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync($"/api/activities/{nomination.Id}")).StatusCode);
        Assert.Single(await PoolAsync(admin, raffle.Id)); // the source is untouched
    }
}
