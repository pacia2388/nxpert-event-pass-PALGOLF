using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using EventRegistration.Api.Models;
using EventRegistration.Api.Services;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace EventRegistration.Api.Tests;

[Collection("api")]
public class OfflineFaceModelsTests(ApiFixture api)
{
    private const string ModelKey = "model-test-key";

    [Fact]
    public async Task Model_routes_require_a_confirmer_and_forward_only_the_server_credential()
    {
        var ct = TestContext.Current.CancellationToken;
        var requestedPaths = new List<string>();
        using var host = api.WithWebHostBuilder(builder =>
        {
            builder.UseSetting("FaceEngine:BaseUrl", "https://engine.example");
            builder.UseSetting("FaceEngine:ApiKey", ModelKey);
            builder.ConfigureTestServices(services => services.AddHttpClient(FaceEngineClient.ModelsClientName)
                .ConfigurePrimaryHttpMessageHandler(() => new ModelHandler(requestedPaths)));
        });
        using var client = host.CreateClient();
        using var anonymous = await client.GetAsync("/api/face-models", ct);
        Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);

        using var admin = await api.AdminAsync();
        var member = await api.CreateUserAsync(admin, Roles.Participant);
        using var participant = await api.SignInAsync(member.Email, ApiFixture.UserPassword);
        client.DefaultRequestHeaders.Authorization = participant.DefaultRequestHeaders.Authorization;
        using var forbidden = await client.GetAsync("/api/face-models/det_10g.onnx", ct);
        Assert.Equal(HttpStatusCode.Forbidden, forbidden.StatusCode);
        Assert.Empty(requestedPaths);

        client.DefaultRequestHeaders.Authorization = admin.DefaultRequestHeaders.Authorization;
        using var manifest = await client.GetAsync("/api/face-models", ct);
        Assert.Equal(HttpStatusCode.OK, manifest.StatusCode);
        Assert.Equal("application/json", manifest.Content.Headers.ContentType?.MediaType);
        Assert.Contains("w600k_r50", await manifest.Content.ReadAsStringAsync(ct));

        using var weights = await client.GetAsync("/api/face-models/det_10g.onnx?v=fixture", ct);
        Assert.Equal(HttpStatusCode.OK, weights.StatusCode);
        Assert.Equal("application/octet-stream", weights.Content.Headers.ContentType?.MediaType);
        Assert.Equal(new byte[] { 1, 2, 3 }, await weights.Content.ReadAsByteArrayAsync(ct));
        Assert.True(weights.Headers.CacheControl?.Private);
        Assert.Equal("\"fixture\"", weights.Headers.ETag?.Tag);
        using var invalid = await client.GetAsync("/api/face-models/settings.json", ct);
        Assert.Equal(HttpStatusCode.NotFound, invalid.StatusCode);
        Assert.Equal(new[] { "/api/v1/models", "/api/v1/models/det_10g.onnx" }, requestedPaths);
    }

    private sealed class ModelHandler(List<string> paths) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Assert.Equal(ModelKey, Assert.Single(request.Headers.GetValues(FaceEngineClient.KeyHeader)));
            Assert.Null(request.Headers.Authorization);
            var path = request.RequestUri!.AbsolutePath;
            paths.Add(path);
            var response = new HttpResponseMessage(HttpStatusCode.OK);
            if (path == "/api/v1/models")
                response.Content = JsonContent.Create(new { embedding_model = "w600k_r50" });
            else
            {
                response.Content = new ByteArrayContent([1, 2, 3]);
                response.Headers.ETag = new EntityTagHeaderValue("\"fixture\"");
            }
            return Task.FromResult(response);
        }
    }
}
