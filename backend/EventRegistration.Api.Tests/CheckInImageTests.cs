using System.Net;
using System.Net.Http.Json;
using EventRegistration.Api.Data;
using EventRegistration.Api.Models;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace EventRegistration.Api.Tests;

[Collection("api")]
public class CheckInImageTests(ApiFixture api)
{
    [Fact]
    public async Task Artwork_and_overlay_follow_the_registration_within_the_event()
    {
        var ct = TestContext.Current.CancellationToken;
        using var admin = await api.AdminAsync();
        var eventA = await api.CreateEventAsync(admin);
        var eventB = await api.CreateEventAsync(admin);
        var user = await api.CreateUserAsync(admin, "Participant");
        using var scope = api.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var start = DateTime.Today.AddDays(10).AddHours(8);
        var first = new Session { EventId = eventA.Id, Title = "First", StartsAt = start, EndsAt = start.AddHours(1) };
        var second = new Session { EventId = eventA.Id, Title = "Second", StartsAt = start.AddHours(2), EndsAt = start.AddHours(3) };
        var third = new Session { EventId = eventA.Id, Title = "Third", StartsAt = start.AddHours(4), EndsAt = start.AddHours(5) };
        var confirmed = DateTime.Now;
        var guestId = Guid.NewGuid().ToString("N");
        var account = new Registration { EventId = eventA.Id, Session = first, UserId = user.Id, ConfirmedAt = confirmed };
        var accountSibling = new Registration { EventId = eventA.Id, Session = second, UserId = user.Id, ConfirmedAt = confirmed };
        var accountOther = new Registration { EventId = eventB.Id, UserId = user.Id, ConfirmedAt = confirmed };
        var guest = new Registration { EventId = eventA.Id, Session = first, GuestFullName = "Guest One", GuestSenateNo = guestId, ConfirmedAt = confirmed };
        var guestSibling = new Registration { EventId = eventA.Id, Session = second, GuestFullName = "Guest One", GuestSenateNo = guestId, ConfirmedAt = confirmed };
        var guestOther = new Registration { EventId = eventB.Id, GuestFullName = "Guest One", GuestSenateNo = guestId, ConfirmedAt = confirmed };
        db.Sessions.Add(third);
        db.Registrations.AddRange(account, accountSibling, accountOther, guest, guestSibling, guestOther);
        await db.SaveChangesAsync(ct);

        var attendanceA = $"/api/events/{eventA.Id}/attendance";
        var attendanceB = $"/api/events/{eventB.Id}/attendance";
        using var selection = await admin.PostAsJsonAsync(attendanceA + "/check-in-images/selection",
            new CheckInImageSelectionRequest([account.Id, accountSibling.Id, guest.Id, guestSibling.Id, guestOther.Id]), ct);
        selection.EnsureSuccessStatusCode();
        var selected = (await selection.Content.ReadFromJsonAsync<List<CheckInImageAttendeeDto>>(ct))!;
        Assert.Equal(2, selected.Count);
        Assert.All(selected, row => Assert.True(row.ShowOverlay));

        using var art = Image();
        using var wrongEvent = await admin.PutAsync($"{attendanceB}/{account.Id}/check-in-image", art, ct);
        Assert.Equal(HttpStatusCode.NotFound, wrongEvent.StatusCode);
        using var invalid = new ByteArrayContent([1, 2, 3]);
        using var invalidImage = await admin.PutAsync($"{attendanceA}/{account.Id}/check-in-image", invalid, ct);
        Assert.Equal(HttpStatusCode.BadRequest, invalidImage.StatusCode);

        var accountArt = await UploadAsync(admin, attendanceA, account.Id, 10, ct);
        var guestArt = await UploadAsync(admin, attendanceA, guest.Id, 20, ct);
        var otherArt = await UploadAsync(admin, attendanceB, accountOther.Id, 30, ct);
        Assert.Equal(3, new[] { accountArt, guestArt, otherArt }.Distinct().Count());

        var bundlePath = $"/api/events/{eventA.Id}/offline-bundle";
        var beforeToggle = (await admin.GetFromJsonAsync<OfflineBundleDto>(bundlePath, ct))!;
        using var toggle = await admin.PutAsJsonAsync($"{attendanceA}/{accountSibling.Id}/check-in-overlay",
            new UpdateCheckInOverlayRequest(false), ct);
        toggle.EnsureSuccessStatusCode();
        var newArt = await UploadAsync(admin, attendanceA, account.Id, 40, ct);
        var delta = (await admin.GetFromJsonAsync<OfflineBundleDto>(
            bundlePath + "?since=" + Uri.EscapeDataString(beforeToggle.GeneratedAt.ToString("O")), ct))!;
        Assert.Collection(delta.Registrations.OrderBy(r => r.Token),
            row => { Assert.Equal(newArt, row.CheckInImageFile); Assert.False(row.ShowOverlay); },
            row => { Assert.Equal(newArt, row.CheckInImageFile); Assert.False(row.ShowOverlay); });

        using var player = await api.SignInAsync(user.Email, ApiFixture.UserPassword);
        using var denied = await player.DeleteAsync($"{attendanceA}/{account.Id}/check-in-image", ct);
        Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
        using var register = await player.PostAsJsonAsync("/api/registrations",
            new { eventId = eventA.Id, sessionIds = new[] { third.Id } }, ct);
        register.EnsureSuccessStatusCode();
        var inherited = await db.Registrations.AsNoTracking().SingleAsync(r => r.EventId == eventA.Id &&
            r.SessionId == third.Id && r.UserId == user.Id, ct);
        Assert.Equal(newArt, inherited.CheckInImageFile);
        Assert.False(inherited.ShowOverlay);

        var face = await ScanAsync(admin, "/api/checkin/user", new { eventId = eventA.Id, userId = user.Id, verify = true }, ct);
        Assert.Equal("verified", face.Status);
        Assert.Equal(newArt, face.CheckInImageFile);
        Assert.False(face.ShowOverlay);
        var guestQr = await ScanAsync(admin, "/api/checkin", new { token = guestSibling.Token, eventId = eventA.Id, verify = true }, ct);
        Assert.Equal("verified", guestQr.Status);
        Assert.Equal(guestArt, guestQr.CheckInImageFile);
        var wrongQr = await ScanAsync(admin, "/api/checkin", new { token = guest.Token, eventId = eventB.Id, verify = true }, ct);
        Assert.Equal("invalid", wrongQr.Status);
        Assert.Null(wrongQr.CheckInImageFile);

        using var removed = await admin.DeleteAsync($"{attendanceA}/{account.Id}/check-in-image", ct);
        removed.EnsureSuccessStatusCode();
        Assert.False((await removed.Content.ReadFromJsonAsync<CheckInImageSettingsDto>(ct))!.ShowOverlay);
        var otherBundle = (await admin.GetFromJsonAsync<OfflineBundleDto>($"/api/events/{eventB.Id}/offline-bundle", ct))!;
        Assert.Equal(otherArt, otherBundle.Registrations.Single(r => r.UserId == user.Id).CheckInImageFile);
        Assert.True(otherBundle.Registrations.Single(r => r.UserId == user.Id).ShowOverlay);
        Assert.Null(otherBundle.Registrations.Single(r => r.UserId == null).CheckInImageFile);
    }

    private static ByteArrayContent Image(byte variant = 0)
    {
        var bytes = Convert.FromHexString("47494638396101000100800000FF000000FF0021F90400000000002C00000000010001000002024401003B");
        bytes[13] = variant;
        return new ByteArrayContent(bytes);
    }

    private static async Task<string> UploadAsync(
        HttpClient admin, string path, int registrationId, byte variant, CancellationToken ct)
    {
        using var content = Image(variant);
        using var response = await admin.PutAsync($"{path}/{registrationId}/check-in-image", content, ct);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<CheckInImageSettingsDto>(ct))!.CheckInImageFile!;
    }

    private static async Task<CheckInResult> ScanAsync(HttpClient admin, string path, object payload, CancellationToken ct)
    {
        using var response = await admin.PostAsJsonAsync(path, payload, ct);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<CheckInResult>(ct))!;
    }
}
