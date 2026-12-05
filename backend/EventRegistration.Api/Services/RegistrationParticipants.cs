using EventRegistration.Api.Models;
using Microsoft.EntityFrameworkCore;

namespace EventRegistration.Api.Services;

internal static class RegistrationParticipants
{
    // A guest ID is meaningful only within the same event. Older rows without an ID stand alone.
    public static IQueryable<Registration> ForParticipant(this IQueryable<Registration> registrations,
        int eventId, int? userId, string? guestId, int? registrationId = null)
    {
        var eventRows = registrations.Where(r => r.EventId == eventId);
        if (userId is int accountId) return eventRows.Where(r => r.UserId == accountId);
        if (!string.IsNullOrWhiteSpace(guestId))
            return eventRows.Where(r => r.UserId == null && r.GuestSenateNo == guestId);
        return eventRows.Where(r => r.Id == registrationId);
    }

    public static (int? UserId, string? GuestId, int? RegistrationId) IdentityOf(
        int registrationId, int? userId, string? guestId)
    {
        if (userId is not null) return (userId, null, null);
        return string.IsNullOrWhiteSpace(guestId)
            ? (null, null, registrationId)
            : (null, guestId.Trim().ToUpperInvariant(), null);
    }

    public static async Task<CheckInImageSettingsDto> CheckInImageForAsync(
        this IQueryable<Registration> registrations, int eventId, int? userId, string? guestId) =>
        await registrations.ForParticipant(eventId, userId, guestId)
            .OrderBy(r => r.Id)
            .Select(r => new CheckInImageSettingsDto(r.CheckInImageFile, r.ShowOverlay))
            .FirstOrDefaultAsync() ?? new(null, true);
}
