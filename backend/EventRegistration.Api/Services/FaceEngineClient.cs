using System.Net.Http.Headers;
using System.Text.Json;

namespace EventRegistration.Api.Services;

public enum FaceEmbedStatus { Ok, NoFace, Unavailable }

/// <summary>
/// An ArcFace embedding (L2-normalized, so cosine similarity is the dot product) and the similarity
/// at which the engine calls two faces the same person. Templates = the enrollment templates
/// check-in matches against (as taken, mirrored, darkened, low-res); Model = the engine's model.
/// </summary>
public record FaceEmbedResult(FaceEmbedStatus Status, float[]? Vector = null, double Threshold = 0,
    List<float[]>? Templates = null, string? Model = null, int TopK = 3);

/// <summary>The face recognition engine, as used by the duplicate-face check and the face data backfill.</summary>
public interface IFaceEngine
{
    Task<FaceEmbedResult> EmbedAsync(string photo, CancellationToken ct = default);

    /// <summary>The engine's embedding model name; null while it can't be reached.</summary>
    Task<string?> ModelAsync(CancellationToken ct = default);
}

/// <summary>
/// Calls the face recognition engine (facerog-engine, ArcFace) at <c>POST /api/v1/embed</c>.
/// Unavailable while <c>FaceEngine:BaseUrl</c> is empty or the engine can't be reached.
/// </summary>
public class FaceEngineClient(HttpClient http, IConfiguration config, ILogger<FaceEngineClient> log,
    IHttpClientFactory clients) : IFaceEngine
{
    public const string KeyHeader = "X-Face-Engine-Key";
    public const string ModelsClientName = "FaceEngineModels";

    public async Task<FaceEmbedResult> EmbedAsync(string photo, CancellationToken ct = default)
    {
        var baseUrl = config["FaceEngine:BaseUrl"];
        if (string.IsNullOrWhiteSpace(baseUrl)) return new(FaceEmbedStatus.Unavailable);
        // An unreadable photo has no face in it as far as the check is concerned.
        if (DecodeDataUrl(photo) is not { } image) return new(FaceEmbedStatus.NoFace);

        try
        {
            var content = new ByteArrayContent(image.Bytes);
            content.Headers.ContentType = new MediaTypeHeaderValue(image.Type);
            using var form = new MultipartFormDataContent { { content, "image", "face" } };
            using var res = await http.PostAsync($"{baseUrl.TrimEnd('/')}/api/v1/embed", form, ct);
            // 422 = no face found; 400 = not an image the engine can read.
            if ((int)res.StatusCode is 422 or 400) return new(FaceEmbedStatus.NoFace);
            if (!res.IsSuccessStatusCode)
            {
                log.LogWarning("Face engine embed returned {Status}", (int)res.StatusCode);
                return new(FaceEmbedStatus.Unavailable);
            }
            using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(ct));
            var root = doc.RootElement;
            var vector = root.GetProperty("embedding").EnumerateArray().Select(v => v.GetSingle()).ToArray();
            var templates = root.TryGetProperty("templates", out var t)
                ? t.EnumerateArray().Select(x => x.EnumerateArray().Select(v => v.GetSingle()).ToArray()).ToList()
                : [vector];
            return new(FaceEmbedStatus.Ok, vector, root.GetProperty("match_threshold").GetDouble(), templates,
                root.GetProperty("embedding_model").GetString(),
                root.TryGetProperty("top_k", out var k) ? k.GetInt32() : 3);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException
                                       or KeyNotFoundException or InvalidOperationException)
        {
            log.LogWarning(ex, "Face engine embed failed");
            return new(FaceEmbedStatus.Unavailable);
        }
    }

    public async Task<string?> ModelAsync(CancellationToken ct = default)
    {
        try
        {
            using var res = await OpenModelAsync(null, ct);
            if (res is null || !res.IsSuccessStatusCode) return null;
            using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(ct));
            return doc.RootElement.GetProperty("embedding_model").GetString();
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException
                                       or KeyNotFoundException or InvalidOperationException)
        {
            log.LogWarning(ex, "Face engine model lookup failed");
            return null;
        }
    }

    public async Task<HttpResponseMessage?> OpenModelAsync(string? file, CancellationToken ct)
    {
        var baseUrl = config["FaceEngine:BaseUrl"];
        var key = config["FaceEngine:ApiKey"];
        if (string.IsNullOrWhiteSpace(baseUrl) || string.IsNullOrWhiteSpace(key)) return null;

        var url = $"{baseUrl.TrimEnd('/')}/api/v1/models";
        if (file is not null) url += "/" + Uri.EscapeDataString(file);
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.Add(KeyHeader, key);
        return await clients.CreateClient(ModelsClientName)
            .SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
    }

    // Photos are stored as "data:image/png;base64,...". The engine accepts jpeg/png/webp/bmp.
    internal static (byte[] Bytes, string Type)? DecodeDataUrl(string? dataUrl)
    {
        if (dataUrl is null || !dataUrl.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) return null;
        var semicolon = dataUrl.IndexOf(';');
        var comma = dataUrl.IndexOf(',');
        if (semicolon < 0 || comma < semicolon) return null;
        try
        {
            return (Convert.FromBase64String(dataUrl[(comma + 1)..]), dataUrl[5..semicolon].ToLowerInvariant());
        }
        catch (FormatException)
        {
            return null;
        }
    }
}
