using System.Net;
using System.Net.Http.Json;
using EventRegistration.Api.Controllers;
using EventRegistration.Api.Data;
using EventRegistration.Api.Models;
using EventRegistration.Api.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace EventRegistration.Api.Tests;

// The check-in pages refresh their saved bundle with only what changed (ETag, since), and the face
// data comes from the templates saved with each face, never from the face engine.
[Collection("api")]
public class OfflineBundleRefreshTests(ApiFixture api)
{
    private const string FacePhoto = "data:image/jpeg;base64,ZmFjZQ==";

    private async Task<(HttpClient Admin, int EventId, string Token)> GuestWithFaceAsync()
    {
        var admin = await api.AdminAsync();
        var ev = await api.CreateEventAsync(admin);
        (await api.Anonymous().PostAsJsonAsync($"/api/registrations/guest/{ev.Slug}", new
        {
            fullName = "Face Guest",
            email = ApiFixture.NewEmail(),
            phone = ApiFixture.NewPhone(),
            notificationChannel = "Email",
            senateNo = $"ID-{Guid.NewGuid():N}"[..10],
            facePhoto = FacePhoto,
        })).EnsureSuccessStatusCode();
        using var scope = api.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var reg = await db.Registrations.SingleAsync(r => r.EventId == ev.Id);
        reg.ConfirmedAt = DateTime.Now;
        await db.SaveChangesAsync();
        return (admin, ev.Id, reg.Token.ToString());
    }

    [Fact]
    public async Task An_unchanged_bundle_answers_304()
    {
        var (admin, eventId, _) = await GuestWithFaceAsync();
        var first = await admin.GetAsync($"/api/events/{eventId}/offline-bundle");
        first.EnsureSuccessStatusCode();
        var etag = first.Headers.ETag!;

        var again = new HttpRequestMessage(HttpMethod.Get, $"/api/events/{eventId}/offline-bundle");
        again.Headers.IfNoneMatch.Add(etag);
        Assert.Equal(HttpStatusCode.NotModified, (await admin.SendAsync(again)).StatusCode);
    }

    [Fact]
    public async Task Since_lists_only_changed_registrations_and_every_current_token()
    {
        var (admin, eventId, token) = await GuestWithFaceAsync();
        var full = (await admin.GetFromJsonAsync<OfflineBundleDto>($"/api/events/{eventId}/offline-bundle"))!;
        var face = Assert.Single(full.FaceData!.People);
        Assert.Equal($"g{token}", face.PersonId);
        Assert.Equal(4, face.Templates.Count);

        var since = Uri.EscapeDataString(full.GeneratedAt.ToString("O"));
        var nothing = (await admin.GetFromJsonAsync<OfflineBundleDto>(
            $"/api/events/{eventId}/offline-bundle?since={since}"))!;
        Assert.Empty(nothing.Registrations);
        Assert.Empty(nothing.FaceData!.People);
        Assert.Equal([token], nothing.Tokens);
        Assert.Equal([$"g{token}"], nothing.FaceData.Current);

        using (var scope = api.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var reg = await db.Registrations.SingleAsync(r => r.EventId == eventId);
            reg.CheckedInAt = DateTime.Now;
            await db.SaveChangesAsync();
        }
        var changed = (await admin.GetFromJsonAsync<OfflineBundleDto>(
            $"/api/events/{eventId}/offline-bundle?since={since}"))!;
        Assert.Equal(token, Assert.Single(changed.Registrations).Token);
        Assert.Empty(changed.FaceData!.People); // the face itself didn't change
    }

    [Fact]
    public async Task Confirming_an_existing_face_includes_its_templates_in_the_next_delta()
    {
        var (admin, eventId, token) = await GuestWithFaceAsync();
        using var scope = api.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var reg = await db.Registrations.SingleAsync(r => r.EventId == eventId);
        reg.ConfirmedAt = null;
        await db.SaveChangesAsync();
        var url = $"/api/events/{eventId}/offline-bundle";
        var before = (await admin.GetFromJsonAsync<OfflineBundleDto>(url))!;
        Assert.Empty(before.FaceData!.People);
        reg.ConfirmedAt = DateTime.Now;
        await db.SaveChangesAsync();
        var since = Uri.EscapeDataString(before.GeneratedAt.ToString("O"));
        var after = (await admin.GetFromJsonAsync<OfflineBundleDto>($"{url}?since={since}"))!;
        Assert.Equal($"g{token}", Assert.Single(after.FaceData!.People).PersonId);
    }

    [Fact]
    public async Task Embedding_refresh_reuses_member_and_guest_display_photos_until_they_change()
    {
        var (admin, eventId, token) = await GuestWithFaceAsync();
        var user = await api.CreateUserAsync(admin, "Participant");
        using var scope = api.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var guest = await db.Registrations.SingleAsync(r => r.EventId == eventId);
        var member = await db.Users.SingleAsync(u => u.Id == user.Id);
        guest.GuestPhoto = member.PhotoUrl = FacePhoto;
        db.Registrations.Add(new Registration { EventId = eventId, UserId = user.Id, Token = Guid.NewGuid(), RegisteredAt = DateTime.Now });
        await db.SaveChangesAsync();

        var url = $"/api/events/{eventId}/offline-bundle";
        async Task<OfflineBundleDto> Read(DateTime? since = null) =>
            (await admin.GetFromJsonAsync<OfflineBundleDto>(since == null ? url :
                $"{url}?since={Uri.EscapeDataString(since.Value.ToString("O"))}"))!;
        string? GuestVersion(OfflineBundleDto bundle) => bundle.Registrations.Single(r => r.Token == token).PhotoVersion;
        var before = await Read();
        var memberVersion = Assert.Single(before.Members).PhotoVersion;
        var guestVersion = GuestVersion(before);
        Assert.NotNull(memberVersion);
        Assert.NotNull(guestVersion);

        db.Entry(member).Property(u => u.FaceEmbedding).IsModified = true;
        db.Entry(guest).Property(r => r.FaceEmbedding).IsModified = true;
        await db.SaveChangesAsync();
        var refreshed = await Read(before.GeneratedAt);
        Assert.Equal(memberVersion, Assert.Single(refreshed.Members).PhotoVersion);
        Assert.Equal(guestVersion, GuestVersion(refreshed));

        guest.GuestPhoto = member.PhotoUrl = "data:image/jpeg;base64,bmV3";
        await db.SaveChangesAsync();
        var changed = await Read(refreshed.GeneratedAt);
        Assert.NotEqual(memberVersion, Assert.Single(changed.Members).PhotoVersion);
        Assert.NotEqual(guestVersion, GuestVersion(changed));
    }

    [Fact]
    public async Task The_engine_gets_saved_templates_and_only_changed_people_with_since()
    {
        var (_, eventId, token) = await GuestWithFaceAsync();
        var config = new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?> { ["FaceEngine:ApiKey"] = "test-key" }).Build();
        using var scope = api.Services.CreateScope();
        FaceEngineController Controller()
        {
            var c = new FaceEngineController(scope.ServiceProvider.GetRequiredService<AppDbContext>(), config)
            {
                ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() },
            };
            c.Request.Headers[FaceEngineController.KeyHeader] = "test-key";
            return c;
        }

        var all = Assert.IsType<FaceEngineTemplates>(
            Assert.IsType<OkObjectResult>((await Controller().Templates(eventId, null)).Result).Value);
        var person = Assert.Single(all.People);
        Assert.Equal($"g{token}", person.PersonId);
        Assert.Equal(RandomFaceEngine.Model, person.EmbeddingModel);

        var later = Assert.IsType<FaceEngineTemplates>(
            Assert.IsType<OkObjectResult>((await Controller().Templates(eventId, all.GeneratedAt)).Result).Value);
        Assert.Empty(later.People);
        Assert.Equal([$"g{token}"], later.Current);

        var photo = await Controller().PersonPhoto(eventId, $"g{token}");
        Assert.Equal("image/jpeg", Assert.IsType<FileContentResult>(photo).ContentType);
    }

    [Fact]
    public async Task The_backfill_redoes_face_data_from_another_model()
    {
        var (_, eventId, _) = await GuestWithFaceAsync();
        using var scope = api.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var reg = await db.Registrations.SingleAsync(r => r.EventId == eventId);
        var v = new float[512];
        v[0] = 1;
        reg.FaceEmbedding = new FaceEmbeddingData("old-model", 0.4, 3, v, [v]).ToJson();
        await db.SaveChangesAsync();

        // Batches until this row is reached (other tests' rows may be stale too).
        for (var i = 0; i < 20; i++)
            if ((await FaceEmbeddingBackfill.RunBatchAsync(db, new RandomFaceEngine(), RandomFaceEngine.Model, scope.ServiceProvider.GetRequiredService<NotificationService>(), default)).Done == 0)
                break;

        var data = FaceEmbeddingData.Parse(await db.Registrations.Where(r => r.Id == reg.Id)
            .Select(r => r.FaceEmbedding).SingleAsync());
        Assert.Equal(RandomFaceEngine.Model, data!.Model);
    }
}
