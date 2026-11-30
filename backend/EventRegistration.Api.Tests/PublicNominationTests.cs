using System.Net;
using System.Net.Http.Json;
using EventRegistration.Api.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace EventRegistration.Api.Tests;

// The personal ballot link: works only while open, never shows the voter or contact details,
// one ballot per link (submitting again replaces it), photos only on request, throttled.
[Collection("api")]
public class PublicNominationTests(ApiFixture api)
{
    private sealed record NomineeBody(int Id, string Name, bool HasPhoto);
    private sealed record BallotBody(string Title, string Status, int MaxPicks, List<NomineeBody> Nominees,
        List<int> MyPicks, bool Submitted, string? VoterEmail);
    private sealed record PlaceBody(int Place, string Alias, int Votes);
    private sealed record LiveBody(int Submitted, int Total, List<PlaceBody> Places);
    private sealed record Person(int Id, string Name, Guid Token, string Email);

    private const string Photo = "data:image/png;base64,AA==";

    // A nomination with four outsiders (the first has a photo); returns its id and people.
    private async Task<(int Id, List<Person> People, HttpClient Admin)> SetUpAsync(int maxPicks = 2, bool open = true)
    {
        var admin = await api.AdminAsync();
        var res = await admin.PostAsJsonAsync("/api/activities", new { kind = "Nomination", title = "Player of the year" });
        var id = (await res.Content.ReadFromJsonAsync<IdBody>())!.Id;
        (await admin.PutAsJsonAsync($"/api/activities/{id}", new { title = "Player of the year", maxPicks }))
            .EnsureSuccessStatusCode();
        var names = new[] { "Ana Reyes", "Ben Cruz", "Cara Lim", "Dino Tan" };
        for (var i = 0; i < names.Length; i++)
            (await admin.PostAsJsonAsync($"/api/activities/{id}/participants/external",
                new { name = names[i], email = ApiFixture.NewEmail(), photo = i == 0 ? Photo : null })).EnsureSuccessStatusCode();
        if (open) (await admin.PostAsync($"/api/activities/{id}/open", null)).EnsureSuccessStatusCode();
        using var scope = api.Services.CreateScope();
        var people = await scope.ServiceProvider.GetRequiredService<AppDbContext>().ActivityParticipants
            .Where(p => p.ActivityId == id).OrderBy(p => p.Name)
            .Select(p => new Person(p.Id, p.Name, p.Token, p.Email)).ToListAsync();
        return (id, people, admin);
    }

    private sealed record IdBody(int Id);

    [Fact]
    public async Task An_unknown_link_is_refused_and_a_draft_shows_no_one()
    {
        var anon = api.Anonymous();
        Assert.Equal(HttpStatusCode.NotFound, (await anon.GetAsync($"/api/nominations/{Guid.NewGuid()}")).StatusCode);

        var (_, people, _) = await SetUpAsync(open: false);
        var ballot = (await anon.GetFromJsonAsync<BallotBody>($"/api/nominations/{people[0].Token}"))!;
        Assert.Equal("Draft", ballot.Status);
        Assert.Null(ballot.VoterEmail);
        Assert.Empty(ballot.Nominees);
        var vote = await anon.PostAsJsonAsync($"/api/nominations/{people[0].Token}", new { nomineeIds = new[] { people[1].Id } });
        Assert.Equal(HttpStatusCode.Conflict, vote.StatusCode);
    }

    [Fact]
    public async Task The_ballot_shows_only_the_voters_email_and_photos_load_on_request()
    {
        var (_, people, _) = await SetUpAsync();
        var anon = api.Anonymous();
        var me = people.Single(p => p.Name == "Ben Cruz");

        var raw = await anon.GetStringAsync($"/api/nominations/{me.Token}");
        Assert.All(people.Where(p => p.Id != me.Id), p => Assert.DoesNotContain(p.Email, raw));
        Assert.DoesNotContain("data:image", raw);
        var ballot = (await anon.GetFromJsonAsync<BallotBody>($"/api/nominations/{me.Token}"))!;
        Assert.Equal("Open", ballot.Status);
        Assert.Equal(me.Email, ballot.VoterEmail);
        Assert.Equal(["Ana Reyes", "Cara Lim", "Dino Tan"], ballot.Nominees.Select(n => n.Name));
        Assert.True(ballot.Nominees.Single(n => n.Name == "Ana Reyes").HasPhoto);

        var ana = people.Single(p => p.Name == "Ana Reyes");
        var one = (await anon.GetFromJsonAsync<Dictionary<int, string>>($"/api/nominations/{me.Token}/photos?ids={ana.Id}"))!;
        Assert.Equal(Photo, one[ana.Id]);
        // Show all: every nominee that has a photo; the voter's own row is never included.
        var all = (await anon.GetFromJsonAsync<Dictionary<int, string>>($"/api/nominations/{me.Token}/photos"))!;
        Assert.Equal([ana.Id], all.Keys);
        Assert.Empty((await anon.GetFromJsonAsync<Dictionary<int, string>>($"/api/nominations/{ana.Token}/photos"))!);
    }

    [Fact]
    public async Task A_guest_and_account_using_the_same_email_cannot_nominate_each_other()
    {
        var (id, people, admin) = await SetUpAsync();
        var guest = people[0];
        var user = await api.CreateUserAsync(admin, "Participant", "Registered");
        (await admin.PostAsJsonAsync($"/api/activities/{id}/participants", new { emails = new[] { user.Email } }))
            .EnsureSuccessStatusCode();

        Person account;
        using (var scope = api.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var guestEmail = await db.ActivityParticipants.Where(p => p.Id == guest.Id)
                .Select(p => p.Email).SingleAsync();
            account = await db.ActivityParticipants.Where(p => p.ActivityId == id && p.UserId == user.Id)
                .Select(p => new Person(p.Id, p.Name, p.Token, p.Email)).SingleAsync();
            // The activity keeps the account's original snapshot, but the link now goes to the guest email.
            await db.Users.Where(u => u.Id == user.Id).ExecuteUpdateAsync(s => s
                .SetProperty(u => u.Email, guestEmail)
                .SetProperty(u => u.PhotoUrl, Photo));
        }

        var anon = api.Anonymous();
        foreach (var (voter, ownEntry) in new[] { (guest, account), (account, guest) })
        {
            var url = $"/api/nominations/{voter.Token}";
            var ballot = (await anon.GetFromJsonAsync<BallotBody>(url))!;
            Assert.Equal(guest.Email, ballot.VoterEmail);
            Assert.DoesNotContain(ballot.Nominees, n => n.Id == ownEntry.Id);
            Assert.Contains(ballot.Nominees, n => n.Id == people[1].Id);
            var photos = (await anon.GetFromJsonAsync<Dictionary<int, string>>($"{url}/photos?ids={ownEntry.Id}"))!;
            Assert.Empty(photos);

            var rejected = await anon.PostAsJsonAsync(url, new { nomineeIds = new[] { ownEntry.Id } });
            Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
            Assert.Contains("can't nominate yourself", await rejected.Content.ReadAsStringAsync());
            (await anon.PostAsJsonAsync(url, new { nomineeIds = new[] { people[1].Id } }))
                .EnsureSuccessStatusCode();
        }
    }

    [Fact]
    public async Task A_vote_is_checked_saved_and_replaced_when_sent_again_and_the_board_updates()
    {
        var (id, people, admin) = await SetUpAsync(maxPicks: 2);
        var anon = api.Anonymous();
        var me = people[0];
        var url = $"/api/nominations/{me.Token}";

        async Task<HttpStatusCode> Vote(params int[] ids) =>
            (await anon.PostAsJsonAsync(url, new { nomineeIds = ids })).StatusCode;

        Assert.Equal(HttpStatusCode.BadRequest, await Vote());
        Assert.Equal(HttpStatusCode.BadRequest, await Vote(me.Id)); // yourself
        Assert.Equal(HttpStatusCode.BadRequest, await Vote(people[1].Id, people[2].Id, people[3].Id)); // over 2
        var (_, others, _) = await SetUpAsync();
        Assert.Equal(HttpStatusCode.BadRequest, await Vote(others[1].Id)); // not in this pool

        Assert.Equal(HttpStatusCode.OK, await Vote(people[1].Id, people[2].Id));
        var live = (await admin.GetFromJsonAsync<LiveBody>($"/api/activities/{id}/live"))!;
        Assert.Equal(1, live.Submitted);
        Assert.Equal([1, 1], live.Places.Select(p => p.Votes));

        // Opening the link again shows the saved picks; sending again replaces them.
        var ballot = (await anon.GetFromJsonAsync<BallotBody>(url))!;
        Assert.True(ballot.Submitted);
        Assert.Equal([people[1].Id, people[2].Id], ballot.MyPicks.Order());
        Assert.Equal(HttpStatusCode.OK, await Vote(people[3].Id));
        ballot = (await anon.GetFromJsonAsync<BallotBody>(url))!;
        Assert.Equal([people[3].Id], ballot.MyPicks);
        live = (await admin.GetFromJsonAsync<LiveBody>($"/api/activities/{id}/live"))!;
        Assert.Equal(1, live.Places.Single().Votes);
    }

    [Fact]
    public async Task After_closing_the_link_says_it_is_no_longer_available()
    {
        var (id, people, admin) = await SetUpAsync();
        var anon = api.Anonymous();
        (await admin.PostAsync($"/api/activities/{id}/close", null)).EnsureSuccessStatusCode();

        var ballot = (await anon.GetFromJsonAsync<BallotBody>($"/api/nominations/{people[0].Token}"))!;
        Assert.Equal("Closed", ballot.Status);
        Assert.Null(ballot.VoterEmail);
        Assert.Empty(ballot.Nominees);
        var vote = await anon.PostAsJsonAsync($"/api/nominations/{people[0].Token}", new { nomineeIds = new[] { people[1].Id } });
        Assert.Equal(HttpStatusCode.Conflict, vote.StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await anon.GetAsync($"/api/nominations/{people[0].Token}/photos")).StatusCode);
    }

    [Fact]
    public async Task A_deactivated_user_can_neither_vote_nor_be_chosen()
    {
        var (id, people, admin) = await SetUpAsync();
        var user = await api.CreateUserAsync(admin, "Participant", "Gone");
        (await admin.PostAsJsonAsync($"/api/activities/{id}/participants", new { emails = new[] { user.Email } }))
            .EnsureSuccessStatusCode();
        Guid token;
        using (var scope = api.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            token = await db.ActivityParticipants.Where(p => p.ActivityId == id && p.UserId == user.Id)
                .Select(p => p.Token).SingleAsync();
            await db.Users.Where(u => u.Id == user.Id).ExecuteUpdateAsync(s => s.SetProperty(u => u.DeactivatedAt, DateTime.UtcNow));
        }

        var anon = api.Anonymous();
        Assert.Equal(HttpStatusCode.NotFound, (await anon.GetAsync($"/api/nominations/{token}")).StatusCode);
        var ballot = (await anon.GetFromJsonAsync<BallotBody>($"/api/nominations/{people[0].Token}"))!;
        Assert.DoesNotContain(ballot.Nominees, n => n.Name.StartsWith("Gone"));
    }

    [Fact]
    public async Task One_link_hammered_from_one_address_is_throttled()
    {
        var (_, people, _) = await SetUpAsync();
        var anon = api.Anonymous();
        var last = HttpStatusCode.OK;
        for (var i = 0; i < 80 && last != HttpStatusCode.TooManyRequests; i++)
            last = (await anon.GetAsync($"/api/nominations/{people[0].Token}")).StatusCode;
        Assert.Equal(HttpStatusCode.TooManyRequests, last);
    }
}
