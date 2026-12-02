using System.Buffers.Binary;

namespace EventRegistration.Api.Services;

internal static class GifInlineImage
{
    // Validate the block layout without decoding frames or changing the source bytes.
    public static (uint Width, uint Height) Dimensions(ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length < 13 ||
            (!bytes[..6].SequenceEqual("GIF87a"u8) && !bytes[..6].SequenceEqual("GIF89a"u8)))
            throw InvalidGif();

        var width = ReadDimension(bytes, 6);
        var height = ReadDimension(bytes, 8);
        var globalColors = ColorTableLength(bytes[10]);
        var offset = 13 + globalColors;
        var hasFrame = false;

        while (offset < bytes.Length)
        {
            var block = bytes[offset++];
            if (block == 0x3B && hasFrame && offset == bytes.Length)
                return (width, height);

            if (block == 0x21)
            {
                if (offset == bytes.Length) break;
                offset++; // Extension label.
                if (!SkipSubBlocks(bytes, ref offset)) break;
                continue;
            }

            if (block != 0x2C || bytes.Length - offset < 9) break;
            var left = ReadDimension(bytes, offset);
            var top = ReadDimension(bytes, offset + 2);
            var frameWidth = ReadDimension(bytes, offset + 4);
            var frameHeight = ReadDimension(bytes, offset + 6);
            var localColors = ColorTableLength(bytes[offset + 8]);
            if (frameWidth == 0 || frameHeight == 0 || left + frameWidth > width || top + frameHeight > height ||
                (globalColors == 0 && localColors == 0))
                break;

            offset += 9 + localColors;
            if (bytes.Length - offset < 2 || bytes[offset] is < 2 or > 8 || bytes[offset + 1] == 0)
                break;
            offset++; // LZW minimum code size.
            if (!SkipSubBlocks(bytes, ref offset)) break;
            hasFrame = true;
        }

        throw InvalidGif();
    }

    private static uint ReadDimension(ReadOnlySpan<byte> bytes, int offset) =>
        BinaryPrimitives.ReadUInt16LittleEndian(bytes.Slice(offset, 2));

    private static int ColorTableLength(byte flags) =>
        (flags & 0x80) == 0 ? 0 : 3 * (2 << (flags & 7));

    private static bool SkipSubBlocks(ReadOnlySpan<byte> bytes, ref int offset)
    {
        while (offset < bytes.Length)
        {
            var length = bytes[offset++];
            if (length == 0) return true;
            if (length > bytes.Length - offset) return false;
            offset += length;
        }
        return false;
    }

    private static ArgumentException InvalidGif() => new("An inline GIF could not be read.");
}
