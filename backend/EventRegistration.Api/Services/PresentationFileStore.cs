using System.Security.Cryptography;
using SkiaSharp;

namespace EventRegistration.Api.Services;

// Keep the original bytes (including animation) in a persistent directory outside the web root.
public sealed class PresentationFileStore(IConfiguration config, IWebHostEnvironment env)
{
    private readonly string _directory = Path.GetFullPath(
        string.IsNullOrWhiteSpace(config["App:PresentationFilesDir"])
            ? "presentation-files" : config["App:PresentationFilesDir"]!,
        env.ContentRootPath);

    public async Task<string?> SaveAsync(Stream body, CancellationToken cancellationToken)
    {
        Directory.CreateDirectory(_directory);
        var temporary = Path.Combine(_directory, $"{Guid.NewGuid():N}.upload");
        try
        {
            string name;
            await using (var file = new FileStream(temporary, FileMode.CreateNew, FileAccess.ReadWrite,
                FileShare.None, 81920, FileOptions.Asynchronous))
            {
                await body.CopyToAsync(file, cancellationToken);
                await file.FlushAsync(cancellationToken);
                file.Position = 0;
                string? extension;
                using (var codec = SKCodec.Create(new SKManagedStream(file, false)))
                {
                    extension = codec?.EncodedFormat switch
                    {
                        SKEncodedImageFormat.Jpeg => ".jpg",
                        SKEncodedImageFormat.Png => ".png",
                        SKEncodedImageFormat.Gif => ".gif",
                        SKEncodedImageFormat.Webp => ".webp",
                        SKEncodedImageFormat.Bmp => ".bmp",
                        SKEncodedImageFormat.Ico => ".ico",
                        _ => null,
                    };
                }
                if (extension is null) return null;
                file.Position = 0;
                name = Convert.ToHexString(await SHA256.HashDataAsync(file, cancellationToken)) + extension;
            }
            var destination = Path.Combine(_directory, name);
            try { File.Move(temporary, destination); }
            catch (IOException) when (File.Exists(destination)) { } // the same content is already stored
            return name;
        }
        finally
        {
            File.Delete(temporary);
        }
    }

    public bool Exists(string? name) => PathOf(name) is { } path && File.Exists(path);

    public (Stream Stream, string ContentType)? Open(string name)
    {
        if (PathOf(name) is not { } path || !File.Exists(path)) return null;
        return (File.OpenRead(path), ContentType(Path.GetExtension(name))!);
    }

    private string? PathOf(string? name) =>
        name is { Length: 68 or 69 } && name[..64].All(Uri.IsHexDigit) && ContentType(name[64..]) is not null
            ? Path.Combine(_directory, name)
            : null;

    private static string? ContentType(string extension) => extension switch
    {
        ".jpg" => "image/jpeg",
        ".png" => "image/png",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".bmp" => "image/bmp",
        ".ico" => "image/x-icon",
        _ => null,
    };
}
