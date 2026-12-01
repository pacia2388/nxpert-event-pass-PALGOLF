using System.Text.Json;
using EventRegistration.Api.Services;

namespace EventRegistration.Api.Tests;

/// <summary>Stands in for the face engine in the API tests: a random face per photo, never a duplicate.</summary>
public sealed class RandomFaceEngine : IFaceEngine
{
    public Task<FaceEmbedResult> EmbedAsync(string photo, CancellationToken ct = default)
    {
        var v = new float[512];
        for (var i = 0; i < v.Length; i++) v[i] = (float)(Random.Shared.NextDouble() - 0.5);
        var norm = (float)Math.Sqrt(v.Sum(x => x * x));
        var unit = v.Select(x => x / norm).ToArray();
        return Task.FromResult(new FaceEmbedResult(FaceEmbedStatus.Ok, unit, 0.4, [unit, unit, unit, unit], Model));
    }

    public const string Model = "test-model";
    public Task<string?> ModelAsync(CancellationToken ct = default) => Task.FromResult<string?>(Model);
}

// The duplicate-face check: ArcFace only, and only while the face engine answers.
public class FaceMatcherTests
{
    private const string NewPhoto = "data:image/jpeg;base64,bmV3";
    private const double Threshold = 0.4;

    private static readonly float[] Me = Unit(1, 0);
    private static float[] Unit(double x, double y)
    {
        var v = new float[512];
        v[0] = (float)x;
        v[1] = (float)y;
        return v;
    }
    // A unit vector whose similarity to Me is `similarity`.
    private static float[] At(double similarity) => Unit(similarity, Math.Sqrt(1 - similarity * similarity));

    // Embeds NewPhoto as Me and any other photo by the vector registered for it (none = no face).
    private sealed class FakeEngine(Dictionary<string, float[]>? photos = null, bool down = false) : IFaceEngine
    {
        public List<string> Asked { get; } = [];
        public Task<FaceEmbedResult> EmbedAsync(string photo, CancellationToken ct = default)
        {
            Asked.Add(photo);
            if (down) return Task.FromResult(new FaceEmbedResult(FaceEmbedStatus.Unavailable));
            var v = photo == NewPhoto ? Me : photos?.GetValueOrDefault(photo);
            return Task.FromResult(v is null
                ? new FaceEmbedResult(FaceEmbedStatus.NoFace)
                : new FaceEmbedResult(FaceEmbedStatus.Ok, v, Threshold, [v, v, v, v], Model));
        }

        public Task<string?> ModelAsync(CancellationToken ct = default) => Task.FromResult<string?>(down ? null : Model);
    }

    private const string Model = "w600k_r50";
    private static string Data(float[] v, string model = Model) =>
        new FaceEmbeddingData(model, Threshold, 3, v, [v, v, v, v]).ToJson();

    private static FaceMatcher.Candidate Stored(string name, double similarity) =>
        new(name, Data(At(similarity)), () => Task.FromResult<string?>(null), _ => Task.CompletedTask);

    [Fact]
    public async Task A_face_below_the_threshold_is_new()
    {
        var check = await FaceMatcher.CheckAsync(NewPhoto, [Stored("Someone Else", 0.3)], new FakeEngine());
        Assert.Null(check.Duplicate);
        Assert.Null(check.Error);
    }

    [Fact]
    public async Task The_closest_face_at_or_above_the_threshold_is_the_duplicate()
    {
        var check = await FaceMatcher.CheckAsync(NewPhoto,
            [Stored("Close", 0.5), Stored("Closest", 0.9), Stored("Far", 0.1)], new FakeEngine());
        Assert.Equal("Closest", check.Duplicate);
    }

    [Fact]
    public async Task A_face_not_stored_yet_is_worked_out_from_its_photo_and_saved()
    {
        string? saved = null;
        var engine = new FakeEngine(new() { ["old"] = At(0.8) });
        var c = new FaceMatcher.Candidate("Old Member", null, () => Task.FromResult<string?>("old"),
            v => { saved = v; return Task.CompletedTask; });

        var check = await FaceMatcher.CheckAsync(NewPhoto, [c], engine);

        Assert.Equal("Old Member", check.Duplicate);
        Assert.Contains("old", engine.Asked);
        var data = FaceEmbeddingData.Parse(saved)!;
        Assert.Equal(512, data.Embedding.Length);
        Assert.Equal(4, data.Templates.Count);
        Assert.Equal(Model, data.Model);
    }

    [Fact]
    public async Task A_stored_photo_without_a_face_is_skipped_and_marked()
    {
        string? saved = null;
        var c = new FaceMatcher.Candidate("No Face", null, () => Task.FromResult<string?>("blank"),
            v => { saved = v; return Task.CompletedTask; });
        var check = await FaceMatcher.CheckAsync(NewPhoto, [c], new FakeEngine());
        Assert.Null(check.Duplicate);
        Assert.Null(check.Error);
        Assert.Equal(FaceMatcher.NoFace, saved);
    }

    [Fact]
    public async Task A_face_marked_as_no_face_is_not_sent_to_the_engine_again()
    {
        var engine = new FakeEngine();
        var c = new FaceMatcher.Candidate("No Face", FaceMatcher.NoFace, () => Task.FromResult<string?>("blank"), _ => Task.CompletedTask);
        await FaceMatcher.CheckAsync(NewPhoto, [c], engine);
        Assert.DoesNotContain("blank", engine.Asked);
    }

    [Fact]
    public async Task The_check_hands_back_the_new_face_vector_to_store()
    {
        var check = await FaceMatcher.CheckAsync(NewPhoto, [], new FakeEngine());
        var data = FaceEmbeddingData.Parse(check.Embedding)!;
        Assert.Equal(Me, data.Embedding);
        Assert.Equal(4, data.Templates.Count);
    }

    [Fact]
    public async Task The_engine_being_down_blocks_the_registration()
    {
        var check = await FaceMatcher.CheckAsync(NewPhoto, [Stored("Anyone", 0.1)], new FakeEngine(down: true));
        Assert.Equal(503, check.Status);
        Assert.NotNull(check.Error);
    }

    [Fact]
    public async Task No_face_in_the_new_photo_is_refused()
    {
        var check = await FaceMatcher.CheckAsync("data:image/jpeg;base64,Ymxhbms=", [], new FakeEngine());
        Assert.Equal(400, check.Status);
    }

    [Fact]
    public async Task A_missing_face_photo_is_refused_without_asking_the_engine()
    {
        var engine = new FakeEngine();
        var check = await FaceMatcher.CheckAsync(null, [Stored("Anyone", 0.9)], engine);
        Assert.Equal(400, check.Status);
        Assert.Empty(engine.Asked);
    }

    [Fact]
    public async Task A_vector_from_another_model_is_not_compared()
    {
        var other = new FaceMatcher.Candidate("Old Model", Data(At(0.9), "other-model"),
            () => Task.FromResult<string?>(null), _ => Task.CompletedTask);
        Assert.Null((await FaceMatcher.CheckAsync(NewPhoto, [other], new FakeEngine())).Duplicate);
    }

    [Theory]
    [InlineData("other-model")] // the engine's model changed
    [InlineData(null)]          // a bare vector from before the templates
    public async Task Stale_face_data_is_worked_out_again_from_the_photo(string? model)
    {
        string? saved = null;
        var stale = model is null ? JsonSerializer.Serialize(At(0.9)) : Data(At(0.9), model);
        var c = new FaceMatcher.Candidate("Stale", stale, () => Task.FromResult<string?>("old"),
            v => { saved = v; return Task.CompletedTask; });

        var check = await FaceMatcher.CheckAsync(NewPhoto, [c], new FakeEngine(new() { ["old"] = At(0.8) }));

        Assert.Equal("Stale", check.Duplicate);
        Assert.Equal(Model, FaceEmbeddingData.Parse(saved)!.Model);
    }
}
