namespace EventRegistration.Api.Models;

/// <summary>
/// Stand-in names for hidden nominees on the live board. The same (activity, place, nominee) always
/// gets the same alias, so it changes only when another nominee takes the place. Any alias that
/// matches a word of a name in the pool is skipped, so an alias is never mistaken for a real person.
/// </summary>
public static class NominationAliases
{
    public static readonly string[] Male =
    [
        "Atlas", "Bastian", "Caspian", "Dorian", "Elio", "Felix", "Gideon", "Hugo", "Ivo", "Jasper",
        "Kian", "Leon", "Magnus", "Nico", "Orion", "Pablo", "Quentin", "Rafael", "Silas", "Theo",
        "Ulric", "Viktor", "Wesley", "Xander", "Yuri", "Zane",
    ];

    public static readonly string[] Female =
    [
        "Aria", "Bianca", "Celeste", "Daphne", "Elena", "Freya", "Gemma", "Hazel", "Iris", "Juno",
        "Kiara", "Luna", "Maeve", "Nadia", "Olive", "Petra", "Quinn", "Rosa", "Sienna", "Thea",
        "Uma", "Vera", "Willa", "Xenia", "Yara", "Zara",
    ];

    private static readonly string[] Any = [.. Male, .. Female];

    /// <summary>A stable, non-negative seed (string/HashCode hashes change on every restart).</summary>
    public static int Seed(int activityId, int place, int nomineeId) =>
        (int)((((long)activityId * 7919 + place) * 104_729 + nomineeId) % int.MaxValue); // ids are positive

    /// <summary>
    /// Picks from the list for this gender (both lists when unknown), skipping reserved words and
    /// aliases already used on this board. Adds the result to <paramref name="used"/>.
    /// </summary>
    public static string Pick(string? gender, int seed, ISet<string> reserved, ISet<string> used)
    {
        var list = gender == Genders.Male ? Male : gender == Genders.Female ? Female : Any;
        for (var i = 0; i < list.Length; i++)
        {
            var alias = list[(seed + i) % list.Length];
            if (!reserved.Contains(alias) && used.Add(alias)) return alias;
        }
        // Every alias is taken (more places than names): number it.
        var fallback = $"Nominee {used.Count + 1}";
        used.Add(fallback);
        return fallback;
    }
}
