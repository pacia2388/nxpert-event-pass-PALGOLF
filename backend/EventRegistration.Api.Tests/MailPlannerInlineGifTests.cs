using EventRegistration.Api.Services;

namespace EventRegistration.Api.Tests;

public class MailPlannerInlineGifTests
{
    // Two one-pixel frames with different delays and an infinite loop.
    internal const string GifBase64 = "R0lGODlhAQABAIAAAAAAAP///yH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAQABAAACAkQBACH5BAAUAAAALAAAAAABAAEAAAICTAEAOw==";
    private const string PngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN4sAAAAASUVORK5CYII=";

    private static string Image(string subtype, string base64) =>
        $"<img src=\"data:image/{subtype};base64,{base64}\" />";

    [Fact]
    public void Gif_and_png_round_trip_with_their_original_mime_types_and_bytes()
    {
        var body = "<div><p>Countdown</p>" + Image("gif", GifBase64) + Image("png", PngBase64) + "</div>";
        var (html, images) = InvitationMessageBuilder.RenderBody(body);
        var reopened = InvitationMessageBuilder.EditableBody(html, images);
        Assert.Contains($"data:image/gif;base64,{GifBase64}", reopened);
        Assert.Contains($"data:image/png;base64,{PngBase64}", reopened);

        var (resaved, restored) = InvitationMessageBuilder.RenderBody(reopened);
        Assert.Equal(html, resaved);
        var gif = restored["invitation-image-1"];
        var png = restored["invitation-image-2"];
        Assert.Equal("gif", gif.MediaSubtype);
        Assert.Equal(Convert.FromBase64String(GifBase64), gif.Content);
        Assert.Equal("png", png.MediaSubtype);
        Assert.Equal(Convert.FromBase64String(PngBase64), png.Content);
    }

    [Fact]
    public void Gif_is_rejected_if_corrupt_mislabeled_or_outside_the_limits()
    {
        var bytes = Convert.FromBase64String(GifBase64);
        var truncated = Convert.ToBase64String(bytes[..^1]);
        var body = $"<div>{Image("gif", GifBase64)}</div>";
        Assert.Throws<ArgumentException>(() => InvitationMessageBuilder.RenderBody(
            $"<div>{Image("gif", truncated)}</div>"));
        Assert.Throws<ArgumentException>(() => InvitationMessageBuilder.RenderBody(
            $"<div>{Image("gif", PngBase64)}</div>"));
        Assert.Throws<ArgumentException>(() => InvitationMessageBuilder.RenderBody(body,
            new MailImageOptions { MaxImageBytes = bytes.Length - 1 }));
        Assert.Throws<ArgumentException>(() => InvitationMessageBuilder.RenderBody(
            "<div><img src=\"https://example.com/countdown.gif\" /></div>"));

        // The logical canvas is 4097 pixels wide.
        bytes[6] = 1;
        bytes[7] = 16;
        var tooWide = Convert.ToBase64String(bytes);
        var error = Assert.Throws<ArgumentException>(() => InvitationMessageBuilder.RenderBody(
            $"<div>{Image("gif", tooWide)}</div>"));
        Assert.Contains("unsupported dimensions", error.Message);
    }
}
