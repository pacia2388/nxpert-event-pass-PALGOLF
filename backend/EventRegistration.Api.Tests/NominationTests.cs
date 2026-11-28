using System.Net;
using System.Net.Http.Json;
using EventRegistration.Api.Data;
using EventRegistration.Api.Models;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace EventRegistration.Api.Tests;

public class NominationAliasTests
{
    [Fact]
    public void An_alias_follows_the_gender_and_never_matches_a_name_in_the_pool()
    {
        var used = new HashSet<string>();
        var reserved = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "luna" };
        for (var seed = 0; seed < 60; seed++)
        {
            used.Clear();
            var alias = NominationAliases.Pick(Genders.Female, seed, reserved, used);
            Assert.Contains(alias, NominationAliases.Female);
            Assert.NotEqual("Luna", alias);
        }
        Assert.Contains(NominationAliases.Pick(Genders.Male, 3, reserved, used), NominationAliases.Male);
    }

    [Fact]
    public void Aliases_on_one_board_are_all_different_and_the_seed_is_stable()
    {
        var used = new HashSet<string>();
        var none = new HashSet<string>();
        var aliases = Enumerable.Range(0, 30).Select(_ => NominationAliases.Pick(Genders.Male, 5, none, used)).ToList();
        Assert.Equal(30, aliases.Distinct().Count()); // 26 names, then "Nominee n"
        Assert.Equal(NominationAliases.Seed(4, 1, 9), NominationAliases.Seed(4, 1, 9));
        Assert.NotEqual(NominationAliases.Seed(4, 1, 9), NominationAliases.Seed(4, 1, 10));
    }
}

// Nomination admin API: open/close rules, personal links through each person's channel,
// the hidden live board and the results after closing.
[Collection("api")]
public class NominationTests(ApiFixture api)
{
    private sealed record ActivityBody(int Id, string Status, int MaxPicks, int Places);
    private sealed record ParticipantBody(int Id, int? UserId, string Name, string Email, string InviteStatus);
    private sealed record PlaceBody(int Place, string Alias, string? Gender, int Votes);
    private sealed record LiveBody(string Status, int Submitted, int Total, List<PlaceBody> Places);
    private sealed record ResultBody(int Place, int ParticipantId, string Name, int Votes);
    private sealed record SentBody(int Sent);

    private static async Task<ActivityBody> CreateAsync(HttpClient admin, int maxPicks = 1, int places = 1)
    {
        var res = await admin.PostAsJsonAsync("/api/activities", new { kind = "Nomination", title = "Best golfer" });
        var a = (await res.Content.ReadFromJsonAsync<ActivityBody>())!;
        (await admin.PutAsJsonAsync($"/api/activities/{a.Id}", new { title = "Best golfer", maxPicks, places }))
            .EnsureSuccessStatusCode();
        return a;
    }

    private static async Task AddExternalAsync(HttpClient admin, int id, string name, string? email = null) =>
        (await admin.PostAsJsonAsync($"/api/activities/{id}/participants/external",
            new { name, email = email ?? ApiFixture.NewEmail() })).EnsureSuccessStatusCode();

    private static async Task<List<ParticipantBody>> PoolAsync(HttpClient admin, int id) =>
        (await admin.GetFromJsonAsync<List<ParticipantBody>>($"/api/activities/{id}/participants"))!;

    // Ballots are cast through the public page (next step); here they are written directly.
    private async Task VoteAsync(int activityId, int voterId, params int[] nomineeIds)
    {
        using var scope = api.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        foreach (var n in nomineeIds)
            db.NominationVotes.Add(new NominationVote { ActivityId = activityId, VoterParticipantId = voterId, NomineeParticipantId = n });
        await db.ActivityParticipants.Where(p => p.Id == voterId)
            .ExecuteUpdateAsync(s => s.SetProperty(p => p.SubmittedAt, DateTime.UtcNow));
        await db.SaveChangesAsync();
    }

    [Fact]
    public async Task Opening_needs_two_people_and_picks_that_fit_the_pool()
    {
        var admin = await api.AdminAsync();
        var n = await CreateAsync(admin, maxPicks: 2);
        await AddExternalAsync(admin, n.Id, "Solo Person");
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync($"/api/activities/{n.Id}/open", null)).StatusCode);

        await AddExternalAsync(admin, n.Id, "Second Person");
        // Two people, nobody votes for themselves: at most one pick each.
        Assert.Equal(HttpStatusCode.BadRequest, (await admin.PostAsync($"/api/activities/{n.Id}/open", null)).StatusCode);
        await AddExternalAsync(admin, n.Id, "Third Person");
        var open = (await (await admin.PostAsync($"/api/activities/{n.Id}/open", null)).Content.ReadFromJsonAsync<ActivityBody>())!;
        Assert.Equal("Open", open.Status);

        // Picks can't change under ballots already cast.
        var change = await admin.PutAsJsonAsync($"/api/activities/{n.Id}", new { title = "Best golfer", maxPicks = 1 });
        Assert.Equal(HttpStatusCode.Conflict, change.StatusCode);

        Assert.Equal(HttpStatusCode.Conflict, (await admin.GetAsync($"/api/activities/{n.Id}/results")).StatusCode);
        var closed = (await (await admin.PostAsync($"/api/activities/{n.Id}/close", null)).Content.ReadFromJsonAsync<ActivityBody>())!;
        Assert.Equal("Closed", closed.Status);
        (await admin.GetAsync($"/api/activities/{n.Id}/results")).EnsureSuccessStatusCode();
    }

    [Fact]
    public async Task Links_go_out_only_while_open_by_each_persons_channel_with_email_fallback()
    {
        var admin = await api.AdminAsync();
        var n = await CreateAsync(admin);
        var emailUser = await api.CreateUserAsync(admin, "Participant", "Mail");
        var viberUser = await api.CreateUserAsync(admin, "Participant", "Viber");
        using (var scope = api.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            await db.Users.Where(u => u.Id == viberUser.Id).ExecuteUpdateAsync(s => s
                .SetProperty(u => u.Phone, ApiFixture.NewPhone())
                .SetProperty(u => u.NotificationChannel, NotificationChannels.Viber));
        }
        var externalEmail = ApiFixture.NewEmail();
        (await admin.PostAsJsonAsync($"/api/activities/{n.Id}/participants",
            new { emails = new[] { emailUser.Email, viberUser.Email } })).EnsureSuccessStatusCode();
        await AddExternalAsync(admin, n.Id, "Outside Guest", externalEmail);

        Assert.Equal(HttpStatusCode.Conflict, (await admin.PostAsync($"/api/activities/{n.Id}/invites/send", null)).StatusCode);
        (await admin.PostAsync($"/api/activities/{n.Id}/open", null)).EnsureSuccessStatusCode();

        await using (await api.ChannelsAsync(viber: ChannelMode.Fail))
        {
            var sent = (await (await admin.PostAsync($"/api/activities/{n.Id}/invites/send", null))
                .Content.ReadFromJsonAsync<SentBody>())!;
            Assert.Equal(3, sent.Sent);
        }
        Assert.Single(ApiFixture.Sent("email", emailUser.Email));
        Assert.Single(ApiFixture.Sent("email", externalEmail));
        // Viber failed, so the link went by email instead.
        Assert.Single(ApiFixture.Sent("email", viberUser.Email));
        Assert.All(await PoolAsync(admin, n.Id), p => Assert.Equal("Sent", p.InviteStatus));

        // Send again only reaches people not sent yet; Resend reaches one person again.
        var again = (await (await admin.PostAsync($"/api/activities/{n.Id}/invites/send", null))
            .Content.ReadFromJsonAsync<SentBody>())!;
        Assert.Equal(0, again.Sent);
        var guest = (await PoolAsync(admin, n.Id)).Single(p => p.Email == externalEmail);
        (await admin.PostAsync($"/api/activities/{n.Id}/invites/{guest.Id}/send", null)).EnsureSuccessStatusCode();
        Assert.Equal(2, ApiFixture.Sent("email", externalEmail).Length);
    }

    [Fact]
    public async Task The_live_board_hides_nominees_and_the_results_name_them_after_closing()
    {
        var admin = await api.AdminAsync();
        var n = await CreateAsync(admin, places: 2);
        foreach (var name in new[] { "Atlas Reyes", "Bianca Cruz", "Carlo Lim", "Dana Tan" })
            await AddExternalAsync(admin, n.Id, name);
        var pool = await PoolAsync(admin, n.Id);
        int Id(string first) => pool.Single(p => p.Name.StartsWith(first)).Id;
        (await admin.PostAsync($"/api/activities/{n.Id}/open", null)).EnsureSuccessStatusCode();

        // Atlas 2 votes (1st); Bianca and Carlo 1 each (tied 2nd); Dana none.
        await VoteAsync(n.Id, Id("Bianca"), Id("Atlas"));
        await VoteAsync(n.Id, Id("Carlo"), Id("Atlas"));
        await VoteAsync(n.Id, Id("Atlas"), Id("Bianca"));
        await VoteAsync(n.Id, Id("Dana"), Id("Carlo"));

        var raw = await admin.GetStringAsync($"/api/activities/{n.Id}/live");
        foreach (var p in pool)
        {
            Assert.DoesNotContain(p.Name.Split(' ')[0], raw);
            Assert.DoesNotContain(p.Email, raw);
        }
        Assert.DoesNotContain("participantId", raw, StringComparison.OrdinalIgnoreCase);
        var live = (await admin.GetFromJsonAsync<LiveBody>($"/api/activities/{n.Id}/live"))!;
        Assert.Equal(4, live.Submitted);
        Assert.Equal(4, live.Total);
        Assert.Equal([1, 2, 2], live.Places.Select(p => p.Place));
        Assert.Equal([2, 1, 1], live.Places.Select(p => p.Votes));
        Assert.Equal(3, live.Places.Select(p => p.Alias).Distinct().Count());

        // Same leader: same alias. A new leader: a new alias.
        var again = (await admin.GetFromJsonAsync<LiveBody>($"/api/activities/{n.Id}/live"))!;
        Assert.Equal(live.Places[0].Alias, again.Places[0].Alias);
        await VoteAsync(n.Id, Id("Bianca"), Id("Carlo"));
        await VoteAsync(n.Id, Id("Atlas"), Id("Carlo"));
        var moved = (await admin.GetFromJsonAsync<LiveBody>($"/api/activities/{n.Id}/live"))!;
        Assert.Equal(3, moved.Places[0].Votes);
        Assert.NotEqual(live.Places[0].Alias, moved.Places[0].Alias);

        (await admin.PostAsync($"/api/activities/{n.Id}/close", null)).EnsureSuccessStatusCode();
        var results = (await admin.GetFromJsonAsync<List<ResultBody>>($"/api/activities/{n.Id}/results"))!;
        Assert.Equal("Carlo Lim", results[0].Name);
        Assert.Equal(1, results[0].Place);
        Assert.Equal("Atlas Reyes", results[1].Name);
        Assert.Equal(2, results[1].Place);
        Assert.Equal(2, results.Count); // Bianca (1 vote) is 3rd; only 2 places are shown
    }
}
