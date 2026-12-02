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

// The uploaded display photo and the face-recognition capture are separate: recognition uses
// FacePhoto, while the TV, pass and check-in result only ever show PhotoUrl / GuestPhoto.
[Collection("api")]
public class SeparateFacePhotoTests(ApiFixture api)
{
    private const string DisplayPhoto = "data:image/jpeg;base64,ZGlzcGxheQ==";
    private const string FacePhoto = "data:image/jpeg;base64,ZmFjZQ==";

    private static async Task<User> UserRow(ApiFixture api, int id)
    {
        using var scope = api.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Users.AsNoTracking().SingleAsync(u => u.Id == id);
    }

    [Fact]
    public async Task A_face_capture_does_not_change_the_display_photo()
    {
        var admin = await api.AdminAsync();
        var email = ApiFixture.NewEmail();
        var created = await admin.PostAsJsonAsync("/api/users", new
        {
            firstName = "Face",
            lastName = "Split",
            email,
            password = ApiFixture.UserPassword,
            role = "Participant",
            birthdate = "1990-05-01",
            canConfirmRegistrations = false,
            photo = DisplayPhoto,
        });
        created.EnsureSuccessStatusCode();
        var user = (await created.Content.ReadFromJsonAsync<UserBody>())!;
        var client = await api.SignInAsync(email, ApiFixture.UserPassword);

        var update = await client.PutAsJsonAsync("/api/auth/me", new
        {
            firstName = "Face",
            lastName = "Split",
            email,
            notificationChannel = "Email",
            birthdate = "1990-05-01",
            photo = (string?)null, // leave the uploaded photo as it is
            facePhoto = FacePhoto, // no face-api descriptor: the server works out the ArcFace data
        });

        Assert.Equal(HttpStatusCode.OK, update.StatusCode);
        var row = await UserRow(api, user.Id);
        Assert.Equal(DisplayPhoto, row.PhotoUrl);
        Assert.Equal(FacePhoto, row.FacePhoto);
        Assert.NotNull(FaceEmbeddingData.Parse(row.FaceEmbedding));
        Assert.True((await client.GetFromJsonAsync<ProfileBody>("/api/auth/me"))!.HasFace);

        // The profile response still carries only the uploaded display photo.
        var me = await client.GetFromJsonAsync<ProfileBody>("/api/auth/me");
        Assert.Equal(DisplayPhoto, me!.PhotoUrl);

        (await client.PutAsJsonAsync("/api/auth/me", new
        {
            firstName = "Face",
            lastName = "Split",
            email,
            notificationChannel = "Email",
            birthdate = "1990-05-01",
            photo = "data:image/jpeg;base64,bmV3",
        })).EnsureSuccessStatusCode();
        var afterUpload = await UserRow(api, user.Id);
        Assert.NotEqual(row.PhotoUrl, afterUpload.PhotoUrl);
        Assert.Equal(row.FaceEmbedding, afterUpload.FaceEmbedding);
        Assert.Equal(row.FaceChangedAt, afterUpload.FaceChangedAt);
    }

    [Fact]
    public async Task Withdrawing_the_face_clears_the_capture_and_keeps_the_display_photo()
    {
        var admin = await api.AdminAsync();
        var email = ApiFixture.NewEmail();
        var created = await admin.PostAsJsonAsync("/api/users", new
        {
            firstName = "Face",
            lastName = "Clear",
            email,
            password = ApiFixture.UserPassword,
            role = "Participant",
            birthdate = "1990-05-01",
            canConfirmRegistrations = false,
            photo = DisplayPhoto,
            facePhoto = FacePhoto,
        });
        created.EnsureSuccessStatusCode();
        var user = (await created.Content.ReadFromJsonAsync<UserBody>())!;
        var client = await api.SignInAsync(email, ApiFixture.UserPassword);

        var update = await client.PutAsJsonAsync("/api/auth/me", new
        {
            firstName = "Face",
            lastName = "Clear",
            email,
            notificationChannel = "Email",
            birthdate = "1990-05-01",
            face = "", // withdraw consent
        });

        Assert.Equal(HttpStatusCode.OK, update.StatusCode);
        var row = await UserRow(api, user.Id);
        Assert.Equal(DisplayPhoto, row.PhotoUrl);
        Assert.Null(row.FacePhoto);
        Assert.Null(row.FaceEmbedding);
    }

    [Fact]
    public async Task A_new_face_photo_replaces_the_face_data()
    {
        var admin = await api.AdminAsync();
        var email = ApiFixture.NewEmail();
        (await admin.PostAsJsonAsync("/api/users", new
        {
            firstName = "Face",
            lastName = "Again",
            email,
            password = ApiFixture.UserPassword,
            role = "Participant",
            birthdate = "1990-05-01",
            canConfirmRegistrations = false,
            facePhoto = FacePhoto,
        })).EnsureSuccessStatusCode();
        var client = await api.SignInAsync(email, ApiFixture.UserPassword);
        var id = (await client.GetFromJsonAsync<ProfileBody>("/api/auth/me"))!.Id;
        var before = await UserRow(api, id);

        (await client.PutAsJsonAsync("/api/auth/me", new
        {
            firstName = "Face",
            lastName = "Again",
            email,
            notificationChannel = "Email",
            birthdate = "1990-05-01",
            facePhoto = "data:image/jpeg;base64,bmV3ZmFjZQ==",
        })).EnsureSuccessStatusCode();

        var after = await UserRow(api, id);
        Assert.NotNull(FaceEmbeddingData.Parse(after.FaceEmbedding));
        Assert.NotEqual(before.FaceEmbedding, after.FaceEmbedding);
        Assert.True(after.FaceChangedAt > before.FaceChangedAt);
    }

    [Fact]
    public async Task The_face_gallery_prefers_the_capture_over_the_display_photo()
    {
        var admin = await api.AdminAsync();
        var ev = await api.CreateEventAsync(admin);
        var user = await api.CreateUserAsync(admin, "Participant");

        using (var scope = api.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var row = await db.Users.SingleAsync(u => u.Id == user.Id);
            row.PhotoUrl = DisplayPhoto;
            row.FacePhoto = FacePhoto;
            db.Registrations.Add(new Registration
            {
                EventId = ev.Id,
                UserId = user.Id,
                RegisteredAt = DateTime.Now,
                Token = Guid.NewGuid(),
                ConfirmedAt = DateTime.Now,
            });
            await db.SaveChangesAsync();
        }

        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["FaceEngine:ApiKey"] = "test-key",
        }).Build();
        using var check = api.Services.CreateScope();
        var controller = new FaceEngineController(
            check.ServiceProvider.GetRequiredService<AppDbContext>(), config)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext(),
            },
        };
        controller.Request.Headers[FaceEngineController.KeyHeader] = "test-key";

        var result = await controller.Gallery(ev.Id);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var items = Assert.IsAssignableFrom<IEnumerable<FaceEngineGalleryItem>>(ok.Value).ToList();
        var item = items.Single(i => i.PersonId == $"u{user.Id}");
        Assert.Equal(FacePhoto, item.Photo);

        // An uploaded picture alone does not establish a camera enrollment.
        var dbForCheck = check.ServiceProvider.GetRequiredService<AppDbContext>();
        var member = await dbForCheck.Users.SingleAsync(u => u.Id == user.Id);
        member.FacePhoto = null;
        var guest = new Registration
        {
            EventId = ev.Id,
            Token = Guid.NewGuid(),
            RegisteredAt = DateTime.Now,
            ConfirmedAt = DateTime.Now,
            GuestPhoto = DisplayPhoto,
        };
        dbForCheck.Registrations.Add(guest);
        await dbForCheck.SaveChangesAsync();
        var gallery = Assert.IsType<OkObjectResult>((await controller.Gallery(ev.Id)).Result);
        Assert.Empty(Assert.IsAssignableFrom<IEnumerable<FaceEngineGalleryItem>>(gallery.Value));
        Assert.IsType<NotFoundResult>(await controller.PersonPhoto(ev.Id, $"u{user.Id}"));
        Assert.IsType<NotFoundResult>(await controller.PersonPhoto(ev.Id, $"g{guest.Token}"));
        Assert.Empty(await FaceTemplates.ForEventAsync(dbForCheck, ev.Id, true, null, default));
        await FaceEmbeddingBackfill.RunBatchAsync(dbForCheck, new RandomFaceEngine(), RandomFaceEngine.Model,
            check.ServiceProvider.GetRequiredService<NotificationService>(), default);
        await dbForCheck.Entry(member).ReloadAsync();
        await dbForCheck.Entry(guest).ReloadAsync();
        Assert.Null(member.FaceEmbedding);
        Assert.Null(guest.FaceEmbedding);
    }

    [Fact]
    public async Task The_offline_bundle_carries_the_guest_display_photo()
    {
        var admin = await api.AdminAsync();
        var ev = await api.CreateEventAsync(admin);
        var email = ApiFixture.NewEmail();
        (await api.Anonymous().PostAsJsonAsync($"/api/registrations/guest/{ev.Slug}", new
        {
            fullName = "Guest Photo",
            email,
            phone = ApiFixture.NewPhone(),
            notificationChannel = "Email",
            senateNo = $"ID-{Guid.NewGuid():N}"[..10],
            facePhoto = FacePhoto,
            displayPicture = DisplayPhoto,
        })).EnsureSuccessStatusCode();

        var bundle = await admin.GetFromJsonAsync<OfflineBundleDto>($"/api/events/{ev.Id}/offline-bundle?photos=true");

        var reg = bundle!.Registrations.Single(r => r.GuestName == "Guest Photo");
        Assert.Equal(DisplayPhoto, reg.DisplayPicture);
        Assert.NotEqual(FacePhoto, reg.DisplayPicture);

        // Without photos=true only its version comes, and the photo is fetched by key.
        var light = await admin.GetFromJsonAsync<OfflineBundleDto>($"/api/events/{ev.Id}/offline-bundle");
        var lightReg = light!.Registrations.Single(r => r.GuestName == "Guest Photo");
        Assert.Null(lightReg.DisplayPicture);
        Assert.NotNull(lightReg.PhotoVersion);
        var photos = await admin.GetFromJsonAsync<Dictionary<string, string>>(
            $"/api/events/{ev.Id}/offline-photos?keys=g{lightReg.Token}");
        Assert.Equal(DisplayPhoto, photos![$"g{lightReg.Token}"]);
    }

    private sealed record ProfileBody(string? PhotoUrl, int Id = 0, bool HasFace = false);
}
