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
    public async Task Presentations_store_ordered_file_paths_separately_from_the_event_banner()
    {
        using var admin = await api.AdminAsync();
        const string imagesUrl = "/api/events/presentation-images";
        var start = DateTime.Today.AddDays(2);
        const string banner = "data:image/jpeg;base64,YmFubmVy";
        var requests = new List<(string File, byte[] Bytes)>();
        for (byte i = 0; i < 7; i++)
        {
            // An animated 1x1 GIF. Change a palette entry to get distinct image files.
            var bytes = Convert.FromHexString("47494638396101000100800000FF000000FF0021FF0B4E45545343415045322E30030100000021F90400280000002C000000000100010000020244010021F90400280000002C00000000010001000002024C01003B");
            bytes[13] = i;
            using var upload = await admin.PostAsync(imagesUrl, new ByteArrayContent(bytes));
            upload.EnsureSuccessStatusCode();
            var path = (await upload.Content.ReadFromJsonAsync<PresentationUpload>())!.File;
            Assert.EndsWith(".gif", path);
            requests.Add((path, bytes));
        }
        var files = requests.Select(r => r.File).ToList();
        using (var repeat = await admin.PostAsync(imagesUrl, new ByteArrayContent(requests[0].Bytes)))
        {
            repeat.EnsureSuccessStatusCode();
            Assert.Equal(files[0], (await repeat.Content.ReadFromJsonAsync<PresentationUpload>())!.File);
        }
        using (var asset = await admin.GetAsync($"{imagesUrl}/{files[0]}"))
        {
            asset.EnsureSuccessStatusCode();
            Assert.Equal("image/gif", asset.Content.Headers.ContentType?.MediaType);
            Assert.Equal(requests[0].Bytes, await asset.Content.ReadAsByteArrayAsync());
        }

        var request = new EventUpsertRequest("Event presentation", "", start, start.AddHours(8),
            "Course", true, "Published", null, null, banner, null, null, null, null,
            PresentationFiles: files, TvBannerTransition: "Slide");
        var create = await admin.PostAsJsonAsync("/api/events", request);
        create.EnsureSuccessStatusCode();
        var created = (await create.Content.ReadFromJsonAsync<EventDto>())!;
        var url = $"/api/events/{created.Id}";
        Assert.Equal(banner, created.BannerImage);
        Assert.Equal(files, created.PresentationFiles);
        var browse = (await admin.GetFromJsonAsync<List<EventDto>>("/api/events/browse"))!;
        Assert.Null(browse.Single(e => e.Id == created.Id).PresentationFiles);

        var full = (await admin.GetFromJsonAsync<OfflineBundleDto>(url + "/offline-bundle?photos=true"))!;
        Assert.Equal(banner, full.Event.BannerImage);
        Assert.Equal("Slide", full.Event.TvBannerTransition);
        Assert.Equal(files, full.PresentationFiles);

        // An older editor can omit Presentation fields without clearing a presentation.
        var legacy = await admin.PutAsJsonAsync(url, request with { PresentationFiles = null, TvBannerTransition = null });
        legacy.EnsureSuccessStatusCode();
        var retained = (await legacy.Content.ReadFromJsonAsync<EventDto>())!;
        Assert.Equal(files, retained.PresentationFiles);
        Assert.Equal("Slide", retained.TvBannerTransition);

        var reversed = files.AsEnumerable().Reverse().ToList();
        var reorder = await admin.PutAsJsonAsync(url, request with { PresentationFiles = reversed, TvBannerTransition = "None" });
        reorder.EnsureSuccessStatusCode();
        var updated = (await admin.GetFromJsonAsync<OfflineBundleDto>(url + "/offline-bundle"))!;
        Assert.Equal(full.BannerVersion, updated.BannerVersion);
        Assert.Equal(reversed, updated.PresentationFiles);
        Assert.Equal("None", updated.Event.TvBannerTransition);

        var noBanner = await admin.PutAsJsonAsync(url, request with { BannerImage = null });
        noBanner.EnsureSuccessStatusCode();
        Assert.Equal(files, (await noBanner.Content.ReadFromJsonAsync<EventDto>())!.PresentationFiles);

        var clear = await admin.PutAsJsonAsync(url, request with { PresentationFiles = [] });
        clear.EnsureSuccessStatusCode();
        Assert.Empty((await clear.Content.ReadFromJsonAsync<EventDto>())!.PresentationFiles!);
        using var scope = api.Services.CreateScope();
        var revision = await scope.ServiceProvider.GetRequiredService<AppDbContext>().Events
            .Where(e => e.Id == created.Id).Select(e => e.InviteSequence).SingleAsync();
        Assert.Equal(0, revision);
    }

    [Fact]
    public async Task Default_check_in_image_can_be_saved_and_cleared_independently_of_the_slideshow()
    {
        using var admin = await api.AdminAsync();
        var start = DateTime.Today.AddDays(2);
        using var image = new ByteArrayContent(Convert.FromHexString(
            "47494638396101000100800000FF000000FF0021FF0B4E45545343415045322E30030100000021F90400280000002C000000000100010000020244010021F90400280000002C00000000010001000002024C01003B"));
        using var upload = await admin.PostAsync("/api/events/presentation-images", image);
        upload.EnsureSuccessStatusCode();
        var file = (await upload.Content.ReadFromJsonAsync<PresentationUpload>())!.File;

        var request = new EventUpsertRequest("Check-in background", "", start, start.AddHours(8),
            "Course", true, "Published", null, null, null, null, null, null, null,
            PresentationFiles: [file], DefaultCheckInImageFile: file);
        using var create = await admin.PostAsJsonAsync("/api/events", request);
        create.EnsureSuccessStatusCode();
        var created = (await create.Content.ReadFromJsonAsync<EventDto>())!;
        var url = $"/api/events/{created.Id}";
        Assert.Equal(file, created.DefaultCheckInImageFile);
        Assert.Equal(file, (await admin.GetFromJsonAsync<EventDto>(url))!.DefaultCheckInImageFile);
        var browse = (await admin.GetFromJsonAsync<List<EventDto>>("/api/events/browse"))!;
        Assert.Null(browse.Single(e => e.Id == created.Id).DefaultCheckInImageFile);

        using var bundle = await admin.GetAsync(url + "/offline-bundle");
        bundle.EnsureSuccessStatusCode();
        Assert.Equal(file, (await bundle.Content.ReadFromJsonAsync<OfflineBundleDto>())!.Event.DefaultCheckInImageFile);
        using var invalid = await admin.PutAsJsonAsync(url, request with { DefaultCheckInImageFile = "missing.png" });
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);

        using var legacy = await admin.PutAsJsonAsync(url, request with { DefaultCheckInImageFile = null });
        legacy.EnsureSuccessStatusCode();
        Assert.Equal(file, (await legacy.Content.ReadFromJsonAsync<EventDto>())!.DefaultCheckInImageFile);

        using var remove = await admin.PutAsJsonAsync(url, request with { DefaultCheckInImageFile = "" });
        remove.EnsureSuccessStatusCode();
        var cleared = (await remove.Content.ReadFromJsonAsync<EventDto>())!;
        Assert.Null(cleared.DefaultCheckInImageFile);
        Assert.Equal(new[] { file }, cleared.PresentationFiles);
        using var refresh = new HttpRequestMessage(HttpMethod.Get, url + "/offline-bundle");
        refresh.Headers.IfNoneMatch.Add(bundle.Headers.ETag!);
        using var refreshed = await admin.SendAsync(refresh);
        refreshed.EnsureSuccessStatusCode();
        Assert.Null((await refreshed.Content.ReadFromJsonAsync<OfflineBundleDto>())!.Event.DefaultCheckInImageFile);
    }

    [Fact]
    public async Task Presentation_rejects_non_images_invalid_paths_and_unknown_transitions()
    {
        using var admin = await api.AdminAsync();
        using var upload = await admin.PostAsync("/api/events/presentation-images", new ByteArrayContent([1, 2, 3]));
        Assert.Equal(HttpStatusCode.BadRequest, upload.StatusCode);
        var start = DateTime.Today.AddDays(2);
        var request = new EventUpsertRequest("Event presentation", "", start, start.AddHours(8),
            "Course", true, "Published", null, null, null, null, null, null, null);
        var missing = await admin.PostAsJsonAsync("/api/events",
            request with { PresentationFiles = ["missing.gif"] });
        Assert.Equal(HttpStatusCode.BadRequest, missing.StatusCode);
        Assert.Contains("could not be found", await missing.Content.ReadAsStringAsync());
        var unknown = await admin.PostAsJsonAsync("/api/events",
            request with { TvBannerTransition = "Zoom" });
        Assert.Equal(HttpStatusCode.BadRequest, unknown.StatusCode);
        Assert.Contains("TV banner transition", await unknown.Content.ReadAsStringAsync());
    }

    private sealed record PresentationUpload(string File);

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
