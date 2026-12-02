using System.Buffers.Binary;
using System.Net;
using System.Text;
using System.Xml;
using System.Xml.Linq;
using EventRegistration.Api.Data;
using EventRegistration.Api.Models;
using Microsoft.EntityFrameworkCore;
using MimeKit;

namespace EventRegistration.Api.Services;

public record InvitationMessage(List<string> To, List<string> Cc, string Subject,
    string Html, Dictionary<string, InlineEmailImage> Images, string RegisterUrl, string EditableBody);

public class InvitationMessageBuilder(AppDbContext db, IConfiguration config, MailImageOptions limits)
{
    public static string? Address(string? input)
    {
        var value = (input ?? "").Trim();
        if (value.Length > 256 || value.Contains('\r') || value.Contains('\n')) return null;
        if (!System.Text.RegularExpressions.Regex.IsMatch(value, @"^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$")) return null;
        return MailboxAddress.TryParse(value, out var mailbox) &&
            string.Equals(mailbox.Address, value, StringComparison.OrdinalIgnoreCase) && value.Contains('@')
            ? mailbox.Address.ToLowerInvariant() : null;
    }

    // {{schedule_day}} in the body (inserted by the composer) is replaced with the send day at delivery time.
    private static readonly System.Text.RegularExpressions.Regex ScheduleDayPattern = new(@"\{\{\s*schedule_day\s*\}\}",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant,
        TimeSpan.FromSeconds(1));

    // Philippine date of the send, e.g. "Friday, October 30, 2026". The body is already HTML-encoded.
    public static string InjectScheduleDay(string html, DateTimeOffset sendAt) =>
        ScheduleDayPattern.Replace(html, WebUtility.HtmlEncode(sendAt.ToOffset(TimeSpan.FromHours(8))
            .ToString("dddd, MMMM d, yyyy", System.Globalization.CultureInfo.InvariantCulture)));

    // sendAt is set only when delivering; saved drafts keep the placeholder so each send fills its own day.
    public async Task<InvitationMessage> BuildAsync(Event ev, InvitationComposeRequest req, bool enforceRecipientEntryLimit = true,
        DateTimeOffset? sendAt = null)
    {
        if (enforceRecipientEntryLimit && (req.To?.Count ?? 0) + (req.Cc?.Count ?? 0) > 500)
            throw new ArgumentException("Use *@domain for every user of an email domain, or add at most 500 individual recipient entries.");
        async Task<List<string>> ExpandAsync(List<string>? values)
        {
            // Ordered de-dupe: recipients keep the order they were entered in.
            var result = new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var raw in values ?? new())
            {
                if (MailRecipients.IsDomainPattern(raw))
                    result.AddRange((await MailRecipients.DomainEmailsAsync(db, raw!)).Where(seen.Add));
                else
                {
                    var address = Address(raw) ?? throw new ArgumentException($"Invalid recipient: {raw}");
                    if (seen.Add(address)) result.Add(address);
                }
            }
            return result;
        }
        var to = await ExpandAsync(req.To);
        var cc = (await ExpandAsync(req.Cc)).Except(to, StringComparer.OrdinalIgnoreCase).ToList();
        if (to.Count == 0) throw new ArgumentException("Add at least one To recipient.");
        var subject = (req.Subject ?? "").Trim();
        if (subject.Length == 0 || subject.Length > 200 || subject.Contains('\r') || subject.Contains('\n'))
            throw new ArgumentException("Enter a subject of up to 200 characters, without line breaks.");
        var (body, images) = RenderBody(req.BodyHtml, limits);
        var frontend = config["App:FrontendBaseUrl"]?.TrimEnd('/') ?? "http://localhost:4200";
        var url = $"{frontend}/e/{Uri.EscapeDataString(ev.PublicSlug)}";
        // A composed message can have CC recipients: do not share personal magic-login tokens.
        var html = "<!doctype html><html><body style=\"font-family:Segoe UI,Arial,sans-serif;color:#202124\">" +
            "<div style=\"max-width:800px;margin:0 auto;font-size:15px;line-height:1.6\">" +
            (sendAt is null ? body : InjectScheduleDay(body, sendAt.Value)) + "</div>" +
            "<div style=\"margin-top:28px\">" + EmailTemplates.Invitation(ev, WebUtility.HtmlEncode(url)) + "</div></body></html>";
        // Persist allowlisted markup with image data URLs so drafts can be reopened and edited.
        return new InvitationMessage(to, cc, subject, html, images, url, EditableBody(body, images));
    }

    // Restore data URLs so the rendered body can be reopened in the editor.
    public static string EditableBody(string body, Dictionary<string, InlineEmailImage> images)
    {
        foreach (var image in images)
        {
            var data = Convert.ToBase64String(image.Value.Content);
            body = body.Replace($"src=\"cid:{image.Key}\"", $"src=\"data:image/{image.Value.MediaSubtype};base64,{data}\"");
        }
        return "<div>" + body + "</div>";
    }

    // Plain text of a sanitized body (Viber messages, list previews): one line per block.
    public static string PlainText(string? xhtml)
    {
        if (string.IsNullOrWhiteSpace(xhtml)) return "";
        XElement root;
        try
        {
            using var reader = XmlReader.Create(new StringReader(xhtml), new XmlReaderSettings
            {
                DtdProcessing = DtdProcessing.Prohibit,
                XmlResolver = null,
                MaxCharactersInDocument = 8_000_000,
            });
            root = XDocument.Load(reader).Root!;
        }
        catch (XmlException) { return ""; }
        var text = new StringBuilder();
        void Walk(XNode node)
        {
            if (node is XText t) { text.Append(t.Value); return; }
            if (node is not XElement el) return;
            var tag = el.Name.LocalName.ToLowerInvariant();
            if (tag == "br") { text.Append('\n'); return; }
            if (tag == "li") text.Append("• ");
            if (tag == "a")
            {
                // Viber/SMS have no hidden links: keep the address after the link text.
                var start = text.Length;
                foreach (var child in el.Nodes()) Walk(child);
                var label = text.ToString(start, text.Length - start).Trim();
                var href = el.Attribute("href")?.Value.Trim() ?? "";
                if (Uri.TryCreate(href, UriKind.Absolute, out var uri) && uri.Scheme is "http" or "https" or "mailto")
                {
                    var shown = uri.Scheme == "mailto" ? href["mailto:".Length..] : href;
                    if (label.Length == 0) text.Append(shown);
                    else if (!string.Equals(label, shown, StringComparison.OrdinalIgnoreCase)) text.Append($" ({shown})");
                }
                return;
            }
            foreach (var child in el.Nodes()) Walk(child);
            if (tag is "p" or "div" or "li" or "h1" or "h2" or "h3" or "blockquote") text.Append('\n');
        }
        Walk(root);
        var lines = text.ToString().Split('\n').Select(l => System.Text.RegularExpressions.Regex.Replace(l, @"[ \t ]+", " ").Trim());
        return System.Text.RegularExpressions.Regex.Replace(string.Join('\n', lines), @"\n{3,}", "\n\n").Trim();
    }

    // The same wording the web editor builds from the loaded limits.
    public static string ImageLimitMessage(MailImageOptions limits) =>
        $"Use up to {limits.MaxCount} images, at most {Megabytes(limits.MaxImageBytes)} MB each and " +
        $"{Megabytes(limits.MaxTotalBytes)} MB in total.";

    private static string Megabytes(int bytes) => (bytes / 1024.0 / 1024.0).ToString("0.#");

    // The editor sends serialized XHTML, not trusted HTML. Parse without DTDs or
    // external resources and rebuild supported formatting, safe links and inline images.
    // Limits default to the config class defaults; callers pass the configured options.
    public static (string Html, Dictionary<string, InlineEmailImage> Images) RenderBody(
        string? xhtml, MailImageOptions? options = null)
    {
        var limits = options ?? new MailImageOptions();
        if (string.IsNullOrWhiteSpace(xhtml)) return ("", new());
        if (xhtml.Length > 8_000_000) throw new ArgumentException("The message is too large. Use smaller images.");
        XDocument document;
        try
        {
            using var reader = XmlReader.Create(new StringReader(xhtml), new XmlReaderSettings
            {
                DtdProcessing = DtdProcessing.Prohibit,
                XmlResolver = null,
                MaxCharactersInDocument = 8_000_000,
            });
            document = XDocument.Load(reader, LoadOptions.PreserveWhitespace);
        }
        catch (XmlException) { throw new ArgumentException("The message formatting is invalid. Please paste the text again."); }
        if (document.Root is null || document.Descendants().Take(5001).Count() > 5000)
            throw new ArgumentException("The message has too much formatting.");
        var images = new Dictionary<string, InlineEmailImage>();
        var total = 0;
        var allowed = new HashSet<string> { "p", "div", "br", "b", "strong", "i", "em", "u", "s", "ul", "ol", "li", "blockquote", "span", "h1", "h2", "h3", "a" };
        string Render(XNode node, int depth)
        {
            if (depth > 30) throw new ArgumentException("The message formatting is nested too deeply.");
            if (node is XText text) return WebUtility.HtmlEncode(text.Value);
            if (node is not XElement el) return "";
            var tag = el.Name.LocalName.ToLowerInvariant();
            if (tag is "script" or "style" or "iframe" or "object" or "svg" or "form" or "input") return "";
            if (tag == "img")
            {
                var source = el.Attribute("src")?.Value ?? "";
                const string pngPrefix = "data:image/png;base64,";
                const string gifPrefix = "data:image/gif;base64,";
                var isGif = source.StartsWith(gifPrefix, StringComparison.OrdinalIgnoreCase);
                if (!isGif && !source.StartsWith(pngPrefix, StringComparison.OrdinalIgnoreCase))
                    throw new ArgumentException("Insert images using the image button or paste an image file.");
                var prefix = isGif ? gifPrefix : pngPrefix;
                if (images.Count >= limits.MaxCount)
                    throw new ArgumentException($"Use at most {limits.MaxCount} inline images.");
                byte[] bytes;
                try { bytes = Convert.FromBase64String(source[prefix.Length..]); }
                catch (FormatException) { throw new ArgumentException("An inline image could not be read."); }
                if (bytes.Length > limits.MaxImageBytes || (total += bytes.Length) > limits.MaxTotalBytes)
                    throw new ArgumentException(ImageLimitMessage(limits));
                var (width, height) = isGif ? GifInlineImage.Dimensions(bytes) : PngDimensions(bytes);
                if (width is 0 or > 4096 || height is 0 or > 4096 || (long)width * height > 16_000_000)
                    throw new ArgumentException("An inline image has unsupported dimensions.");
                var cid = "invitation-image-" + (images.Count + 1);
                images[cid] = new InlineEmailImage(bytes, isGif ? "gif" : "png");
                return $"<img src=\"cid:{cid}\" width=\"{Math.Min(width, 800u)}\" alt=\"{WebUtility.HtmlEncode(el.Attribute("alt")?.Value ?? "Invitation image")}\" style=\"max-width:100%;height:auto;display:block;margin:12px 0\" />";
            }
            var inner = string.Concat(el.Nodes().Select(n => Render(n, depth + 1)));
            if (!allowed.Contains(tag)) return inner;
            var attrs = "";
            if (tag == "a")
            {
                var href = el.Attribute("href")?.Value ?? "";
                if (!Uri.TryCreate(href, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https" or "mailto")) return inner;
                attrs += $" href=\"{WebUtility.HtmlEncode(uri.AbsoluteUri)}\"";
            }
            var styles = new List<string>();
            foreach (var style in (el.Attribute("style")?.Value ?? "").Split(';'))
            {
                var parts = style.Split(':', 2);
                if (parts.Length != 2) continue;
                var property = parts[0].Trim().ToLowerInvariant(); var value = parts[1].Trim().ToLowerInvariant();
                if ((property == "text-align" && value is "left" or "center" or "right") ||
                    (property == "font-weight" && value is "bold" or "400" or "600" or "700") ||
                    (property == "font-style" && value is "italic" or "normal") ||
                    (property == "text-decoration" && value is "underline" or "line-through") ||
                    (property == "color" && System.Text.RegularExpressions.Regex.IsMatch(value, "^#[0-9a-f]{3}([0-9a-f]{3})?$")))
                    styles.Add(property + ":" + value);
            }
            if (styles.Count > 0) attrs += " style=\"" + string.Join(';', styles) + "\"";
            return tag == "br" ? "<br />" : $"<{tag}{attrs}>{inner}</{tag}>";
        }
        var rendered = string.Concat(document.Root.Nodes().Select(n => Render(n, 0)));
        return (rendered, images);
    }

    private static (uint Width, uint Height) PngDimensions(ReadOnlySpan<byte> bytes)
    {
        ReadOnlySpan<byte> signature = [137, 80, 78, 71, 13, 10, 26, 10];
        if (bytes.Length < 33 || !bytes[..8].SequenceEqual(signature) ||
            !bytes.Slice(12, 4).SequenceEqual("IHDR"u8))
            throw new ArgumentException("An inline PNG could not be read.");
        var width = BinaryPrimitives.ReadUInt32BigEndian(bytes.Slice(16, 4));
        var height = BinaryPrimitives.ReadUInt32BigEndian(bytes.Slice(20, 4));
        return (width, height);
    }
}
