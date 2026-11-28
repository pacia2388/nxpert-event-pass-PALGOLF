using EventRegistration.Api.Data;
using EventRegistration.Api.Models;
using EventRegistration.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace EventRegistration.Api.Controllers;

// User master: admins create/manage accounts and grant the "confirm registrations" permission.
[ApiController]
[Route("api/users")]
[Authorize(Roles = Roles.Admin + "," + Roles.SuperAdmin)]
public class UsersController : ControllerBase
{
    private readonly AppDbContext _db;
    private readonly NotificationService _notify;
    private readonly PasswordSetupService _passwordSetup;
    private readonly UserFieldCatalog _userFields;

    public UsersController(AppDbContext db, NotificationService notify, PasswordSetupService passwordSetup,
        UserFieldCatalog userFields)
    {
        _db = db;
        _notify = notify;
        _passwordSetup = passwordSetup;
        _userFields = userFields;
    }

    private static readonly string[] AssignableRoles = { Roles.Admin, Roles.Participant, Roles.Merchant, Roles.Captain };

    // includePhoto is false for the list so the payload stays light — the photo (a base64
    // data URL) is only sent for single-user fetch/create/update responses.
    private UserDto ToDto(User u, bool includePhoto = false) => new(
        u.Id, u.FullName, u.FirstName, u.MiddleInitial, u.LastName, u.SenateNo, u.Level,
        u.Email, u.Username, u.Role, u.Organization, u.Phone, u.NotificationChannel,
        u.CanConfirmRegistrations, u.EmailVerified, u.CreatedAt,
        includePhoto ? u.PhotoUrl : null, !string.IsNullOrEmpty(u.FaceDescriptor), u.Birthdate,
        u.DeactivatedAt, TeamId: null,
        Department: _userFields.DepartmentEnabled ? u.Department : null,
        JobRole: _userFields.JobRoleEnabled ? u.JobRole : null,
        Gender: _userFields.GenderEnabled ? u.Gender : null);

    // Resolve the username: use the admin-supplied one (normalized, must be unique) or auto-generate
    // "<first-initial><lastname>" made unique. Returns an error message when a supplied name is taken.
    private async Task<(string? Username, string? Error)> ResolveUsername(
        string? requested, string firstName, string lastName, int? excludeUserId)
    {
        if (!string.IsNullOrWhiteSpace(requested))
        {
            var norm = UsernameHelper.Normalize(requested);
            if (norm.Length < 2)
                return (null, "Username must be at least 2 letters/digits.");
            if (await _db.Users.AnyAsync(u => u.Username == norm && (excludeUserId == null || u.Id != excludeUserId)))
                return (null, "That username is already taken.");
            return (norm, null);
        }
        var baseName = UsernameHelper.Base(firstName, lastName, null);
        return (await UsernameHelper.UniqueAsync(_db, baseName, excludeUserId), null);
    }

    // Resolve + validate the notification channel. Viber delivery uses the phone number, so a
    // phone is required when Viber is chosen. Returns an error message, or null when valid.
    private static string? ResolveChannel(string? requested, string? phone, out string channel)
    {
        channel = string.IsNullOrWhiteSpace(requested) ? NotificationChannels.Email : requested.Trim();
        if (!NotificationChannels.IsValid(channel))
            return "Notification channel must be Email, Viber, or Both.";
        if (NotificationChannels.UsesViber(channel) && string.IsNullOrWhiteSpace(phone))
            return "A phone number is required when notifications are sent by mobile.";
        return null;
    }

    // A face descriptor is a JSON array of exactly 128 finite floats.
    private static string? ValidateFace(string? face)
    {
        if (string.IsNullOrEmpty(face)) return null; // null/"" handled by caller (unchanged/clear)
        try
        {
            var arr = System.Text.Json.JsonSerializer.Deserialize<float[]>(face);
            if (arr is null || arr.Length != 128 || arr.Any(f => float.IsNaN(f) || float.IsInfinity(f)))
                return "The captured face data is invalid. Please re-capture.";
        }
        catch
        {
            return "The captured face data is invalid. Please re-capture.";
        }
        return null;
    }

    private static string ComposeFullName(string first, string? middle, string last) =>
        UserAccountHelper.ComposeFullName(first, middle, last);

    private static string? ValidatePhoto(string? photo)
    {
        if (string.IsNullOrEmpty(photo)) return null;
        if (!photo.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase))
            return "The photo must be an image.";
        if (photo.Length > 2_000_000) return "The photo is too large (about 1.5 MB max).";
        return null;
    }

    [HttpGet]
    public async Task<ActionResult<IEnumerable<UserDto>>> List()
    {
        var users = await _db.Users.OrderBy(u => u.FullName).ToListAsync();
        // A user is in at most one team (unique index on TeamMembers.UserId).
        var teamOf = await _db.TeamMembers.ToDictionaryAsync(m => m.UserId, m => (int?)m.TeamId);
        return Ok(users.Select(u => ToDto(u) with { TeamId = teamOf.GetValueOrDefault(u.Id) }));
    }

    [HttpGet("{id:int}")]
    public async Task<ActionResult<UserDto>> Get(int id)
    {
        var u = await _db.Users.FindAsync(id);
        return u is null ? NotFound() : Ok(ToDto(u, includePhoto: true));
    }

    [HttpPost]
    public async Task<ActionResult<UserDto>> Create(AdminUserUpsertRequest req)
    {
        var email = req.Email.Trim().ToLowerInvariant();
        if (string.IsNullOrWhiteSpace(req.FirstName) || string.IsNullOrWhiteSpace(req.LastName))
            return BadRequest(new { message = "First and last name are required." });
        if (string.IsNullOrWhiteSpace(email))
            return BadRequest(new { message = "Email is required." });
        // A blank password is allowed: the account is created passwordless and receives a link.
        if (!string.IsNullOrWhiteSpace(req.Password) && PasswordRules.Validate(req.Password, email) is { } createPasswordError)
            return BadRequest(new { message = createPasswordError });
        if (!AssignableRoles.Contains(req.Role))
            return BadRequest(new { message = "Invalid role." });
        if (BirthdateRules.Validate(req.Birthdate) is { } createBirthdateError)
            return BadRequest(new { message = createBirthdateError });
        if (await _db.Users.AnyAsync(u => u.Email == email))
            return Conflict(new { message = "An account with that email already exists." });

        var photoError = ValidatePhoto(req.Photo) ?? ValidatePhoto(req.FacePhoto) ?? ValidateFace(req.Face);
        if (photoError is not null) return BadRequest(new { message = photoError });

        var (phone, phoneError) = await PhoneNumber.ValidateAsync(_db, req.Phone);
        if (phoneError is not null) return BadRequest(new { message = phoneError });
        var channelError = ResolveChannel(req.NotificationChannel, phone, out var channel);
        if (channelError is not null) return BadRequest(new { message = channelError });
        var department = _userFields.CleanDepartment(req.Department, out var departmentError);
        if (departmentError is not null) return BadRequest(new { message = departmentError });
        var jobRole = _userFields.CleanJobRole(req.JobRole, out var jobRoleError);
        if (jobRoleError is not null) return BadRequest(new { message = jobRoleError });
        var gender = _userFields.CleanGender(req.Gender, out var genderError);
        if (genderError is not null) return BadRequest(new { message = genderError });

        if (!string.IsNullOrEmpty(req.Face))
        {
            var owner = await FaceMatcher.FindDuplicateOwnerAsync(_db, req.Face, 0);
            if (owner is not null)
                return Conflict(new { message = $"This face is already registered to {owner}." });
        }

        var (username, usernameError) = await ResolveUsername(req.Username, req.FirstName, req.LastName, null);
        if (usernameError is not null) return Conflict(new { message = usernameError });

        var user = new User
        {
            FirstName = req.FirstName.Trim(),
            MiddleInitial = string.IsNullOrWhiteSpace(req.MiddleInitial) ? null : req.MiddleInitial.Trim().TrimEnd('.'),
            LastName = req.LastName.Trim(),
            FullName = ComposeFullName(req.FirstName, req.MiddleInitial, req.LastName),
            SenateNo = string.IsNullOrWhiteSpace(req.SenateNo) ? null : req.SenateNo.Trim(),
            Level = string.IsNullOrWhiteSpace(req.Level) ? null : req.Level.Trim(),
            Email = email,
            Username = username!,
            PasswordHash = string.IsNullOrWhiteSpace(req.Password) ? "" : PasswordHasher.Hash(req.Password),
            Role = req.Role,
            Organization = string.IsNullOrWhiteSpace(req.Organization) ? null : req.Organization.Trim(),
            Department = department,
            JobRole = jobRole,
            Gender = gender,
            Phone = phone,
            NotificationChannel = channel,
            PhotoUrl = string.IsNullOrEmpty(req.Photo) ? null : req.Photo,
            FaceDescriptor = string.IsNullOrEmpty(req.Face) ? null : req.Face,
            FacePhoto = string.IsNullOrEmpty(req.Face) ? null : req.FacePhoto,
            Birthdate = req.Birthdate,
            CanConfirmRegistrations = req.CanConfirmRegistrations,
            CompanyId = 1,
            EmailVerified = true, // admin-created accounts are pre-verified
        };
        _db.Users.Add(user);
        if (string.IsNullOrWhiteSpace(req.Username))
            await UsernameHelper.SaveNewUserAsync(_db, user, UsernameHelper.Base(req.FirstName, req.LastName, null));
        else
            await _db.SaveChangesAsync();
        // No typed password: the account can only be used after following the emailed link.
        if (string.IsNullOrWhiteSpace(req.Password)) await _passwordSetup.IssueAsync(user);
        return Ok(ToDto(user, includePhoto: true));
    }

    private static bool IsValidEmail(string email) => UserAccountHelper.IsValidEmail(email);

    // Blank role → Participant; otherwise match an assignable role case-insensitively (null = invalid).
    private static string? ResolveImportRole(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return Roles.Participant;
        var r = raw.Trim();
        return AssignableRoles.FirstOrDefault(role => string.Equals(role, r, StringComparison.OrdinalIgnoreCase));
    }

    // ---- Bulk import: create many accounts from an uploaded spreadsheet. Every created account is
    // passwordless and gets a set-password link. Existing emails are skipped; malformed rows are
    // reported without aborting the run. ----
    [HttpPost("import")]
    public async Task<ActionResult<UserImportResult>> Import(UserImportRequest req)
    {
        var rows = req.Rows ?? new List<UserImportRow>();
        if (rows.Count == 0) return BadRequest(new { message = "No rows to import." });
        if (rows.Count > 5000) return BadRequest(new { message = "Too many rows — import at most 5000 at a time." });

        int created = 0, skipped = 0, failed = 0, linksQueued = 0;
        var errors = new List<UserImportError>();

        for (var i = 0; i < rows.Count; i++)
        {
            var row = rows[i];
            var line = i + 1; // 1-based data row (the client maps this back to the file)
            var first = (row.FirstName ?? "").Trim();
            var last = (row.LastName ?? "").Trim();
            var email = (row.Email ?? "").Trim().ToLowerInvariant();
            var label = string.Join(" ", new[] { first, last }.Where(s => s.Length > 0));
            if (label.Length == 0) label = email.Length > 0 ? email : $"Row {line}";

            if (first.Length == 0 || last.Length == 0)
            {
                errors.Add(new UserImportError(line, label, "First and last name are required."));
                failed++;
                continue;
            }
            if (email.Length == 0 || !IsValidEmail(email))
            {
                errors.Add(new UserImportError(line, label, "A valid email is required."));
                failed++;
                continue;
            }
            if (await _db.Users.AnyAsync(u => u.Email == email))
            {
                skipped++; // already exists — leave it untouched
                continue;
            }

            var birthdate = BirthdateRules.ParseCsv(row.Birthdate);
            var birthdateError = string.IsNullOrWhiteSpace(row.Birthdate)
                ? "Birthdate is required."
                : birthdate is null
                    ? $"Invalid birthdate '{row.Birthdate.Trim()}'. Use yyyy-MM-dd or M/d/yyyy."
                    : BirthdateRules.Validate(birthdate);
            if (birthdateError is not null)
            {
                errors.Add(new UserImportError(line, label, birthdateError));
                failed++;
                continue;
            }

            var role = ResolveImportRole(row.Role);
            if (role is null)
            {
                errors.Add(new UserImportError(line, label, $"Invalid role '{row.Role}'."));
                failed++;
                continue;
            }

            var phone = PhoneNumber.Normalize(row.Phone); // CSV: any country allowed
            if (phone is null && !string.IsNullOrWhiteSpace(row.Phone))
            {
                errors.Add(new UserImportError(line, label, PhoneNumber.InvalidMessage));
                failed++;
                continue;
            }
            var channelError = ResolveChannel(row.NotificationChannel, phone, out var channel);
            if (channelError is not null)
            {
                errors.Add(new UserImportError(line, label, channelError));
                failed++;
                continue;
            }

            var department = _userFields.CleanDepartment(row.Department, out var departmentError);
            if (departmentError is not null)
            {
                errors.Add(new UserImportError(line, label, departmentError));
                failed++;
                continue;
            }
            var jobRole = _userFields.CleanJobRole(row.JobRole, out var jobRoleError);
            if (jobRoleError is not null)
            {
                errors.Add(new UserImportError(line, label, jobRoleError));
                failed++;
                continue;
            }
            var gender = _userFields.CleanGender(row.Gender, out var genderError);
            if (genderError is not null)
            {
                errors.Add(new UserImportError(line, label, genderError));
                failed++;
                continue;
            }

            var (username, usernameError) = await ResolveUsername(row.Username, first, last, null);
            if (usernameError is not null)
            {
                errors.Add(new UserImportError(line, label, usernameError));
                failed++;
                continue;
            }

            var user = new User
            {
                FirstName = first,
                MiddleInitial = string.IsNullOrWhiteSpace(row.MiddleInitial) ? null : row.MiddleInitial.Trim().TrimEnd('.'),
                LastName = last,
                FullName = ComposeFullName(first, row.MiddleInitial, last),
                SenateNo = string.IsNullOrWhiteSpace(row.SenateNo) ? null : row.SenateNo.Trim(),
                Level = string.IsNullOrWhiteSpace(row.Level) ? null : row.Level.Trim(),
                Email = email,
                Username = username!,
                PasswordHash = "",
                Role = role,
                Organization = string.IsNullOrWhiteSpace(row.Organization) ? null : row.Organization.Trim(),
                Department = department,
                JobRole = jobRole,
                Gender = gender,
                Phone = phone,
                NotificationChannel = channel,
                Birthdate = birthdate,
                CanConfirmRegistrations = false,
                CompanyId = 1,
                EmailVerified = true, // admin-created accounts are pre-verified
                // The link goes out in the background (PasswordLinkQueue) so a large file never
                // times out the request; the marker survives a restart.
                PasswordLinkQueuedAt = DateTimeOffset.UtcNow,
            };

            _db.Users.Add(user);
            try
            {
                // Save per row so email/username uniqueness checks see prior inserts in this batch.
                await _db.SaveChangesAsync();
                created++;
            }
            catch
            {
                _db.Entry(user).State = EntityState.Detached;
                errors.Add(new UserImportError(line, label, "Could not save this row (possible duplicate)."));
                failed++;
                continue;
            }

            linksQueued++;
        }

        return Ok(new UserImportResult(created, skipped, failed, errors, linksQueued));
    }

    [HttpPut("{id:int}")]
    public async Task<ActionResult<UserDto>> Update(int id, AdminUserUpsertRequest req)
    {
        var user = await _db.Users.FindAsync(id);
        if (user is null) return NotFound();

        if (string.IsNullOrWhiteSpace(req.FirstName) || string.IsNullOrWhiteSpace(req.LastName))
            return BadRequest(new { message = "First and last name are required." });
        if (!AssignableRoles.Contains(req.Role) && req.Role != user.Role)
            return BadRequest(new { message = "Invalid role." });
        // A team's lead must stay a Captain, and a team's members must stay Participants.
        if (req.Role != user.Role)
        {
            if (await _db.Teams.AnyAsync(t => t.TeamLeadUserId == id))
                return Conflict(new { message = "This user leads a team. Reassign or delete the team before changing their role." });
            if (await _db.TeamMembers.AnyAsync(m => m.UserId == id))
                return Conflict(new { message = "This user is a team member. Remove them from the team before changing their role." });
        }

        var email = req.Email.Trim().ToLowerInvariant();
        if (email != user.Email && await _db.Users.AnyAsync(u => u.Email == email && u.Id != id))
            return Conflict(new { message = "An account with that email already exists." });
        if (BirthdateRules.Validate(req.Birthdate) is { } birthdateError)
            return BadRequest(new { message = birthdateError });

        var photoError = ValidatePhoto(req.Photo) ?? ValidatePhoto(req.FacePhoto) ?? ValidateFace(req.Face);
        if (photoError is not null) return BadRequest(new { message = photoError });

        if (!string.IsNullOrEmpty(req.Face))
        {
            var owner = await FaceMatcher.FindDuplicateOwnerAsync(_db, req.Face, id);
            if (owner is not null)
                return Conflict(new { message = $"This face is already registered to {owner}." });
        }

        var (phone, phoneError) = await PhoneNumber.ValidateAsync(_db, req.Phone);
        if (phoneError is not null) return BadRequest(new { message = phoneError });
        var channelError = ResolveChannel(req.NotificationChannel, phone, out var channel);
        if (channelError is not null) return BadRequest(new { message = channelError });
        var department = _userFields.CleanDepartment(req.Department, out var departmentError);
        if (departmentError is not null) return BadRequest(new { message = departmentError });
        var jobRole = _userFields.CleanJobRole(req.JobRole, out var jobRoleError);
        if (jobRoleError is not null) return BadRequest(new { message = jobRoleError });
        var gender = _userFields.CleanGender(req.Gender, out var genderError);
        if (genderError is not null) return BadRequest(new { message = genderError });

        // Username: a supplied value replaces it (validated unique); blank keeps the current one.
        if (!string.IsNullOrWhiteSpace(req.Username))
        {
            var (uname, uerr) = await ResolveUsername(req.Username, req.FirstName, req.LastName, id);
            if (uerr is not null) return Conflict(new { message = uerr });
            user.Username = uname!;
        }

        if (!string.IsNullOrWhiteSpace(req.Password))
        {
            if (PasswordRules.Validate(req.Password, email) is { } updatePasswordError)
                return BadRequest(new { message = updatePasswordError });
            user.PasswordHash = PasswordHasher.Hash(req.Password);
        }

        user.FirstName = req.FirstName.Trim();
        user.MiddleInitial = string.IsNullOrWhiteSpace(req.MiddleInitial) ? null : req.MiddleInitial.Trim().TrimEnd('.');
        user.LastName = req.LastName.Trim();
        user.FullName = ComposeFullName(req.FirstName, req.MiddleInitial, req.LastName);
        user.SenateNo = string.IsNullOrWhiteSpace(req.SenateNo) ? null : req.SenateNo.Trim();
        user.Level = string.IsNullOrWhiteSpace(req.Level) ? null : req.Level.Trim();
        user.Email = email;
        user.Role = req.Role;
        user.Organization = string.IsNullOrWhiteSpace(req.Organization) ? null : req.Organization.Trim();
        // A disabled field keeps whatever is stored, so turning it off never wipes data.
        if (_userFields.DepartmentEnabled) user.Department = department;
        if (_userFields.JobRoleEnabled) user.JobRole = jobRole;
        if (_userFields.GenderEnabled) user.Gender = gender;
        user.Phone = phone;
        user.NotificationChannel = channel;
        user.Birthdate = req.Birthdate;
        var photoChanged = false;
        if (req.Photo is not null) // null = leave unchanged; "" = clear
        {
            var photo = req.Photo.Length == 0 ? null : req.Photo;
            photoChanged = photo != user.PhotoUrl;
            user.PhotoUrl = photo;
        }
        if (req.Face is not null) // null = leave unchanged; "" = clear the face registration
            user.FaceDescriptor = req.Face.Length == 0 ? null : req.Face;
        // The face capture is stored apart from the display photo; clearing the face removes both.
        var facePhotoChanged = req.FacePhoto is not null || req.Face == "";
        if (facePhotoChanged)
            user.FacePhoto = req.Face == "" || req.FacePhoto == "" ? null : req.FacePhoto;
        user.CanConfirmRegistrations = req.CanConfirmRegistrations;
        await _db.SaveChangesAsync();
        if (photoChanged || facePhotoChanged) await _notify.UserPhotoChangedAsync(user.Id);
        return Ok(ToDto(user, includePhoto: true));
    }

    // ---- Registered face descriptors (for facial-recognition check-in) ----
    [HttpGet("face-descriptors")]
    public async Task<ActionResult<IEnumerable<FaceDescriptorDto>>> FaceDescriptors()
    {
        var rows = await _db.Users
            .Where(u => u.FaceDescriptor != null)
            .Select(u => new { u.Id, u.FullName, u.FaceDescriptor })
            .ToListAsync();

        var list = new List<FaceDescriptorDto>();
        foreach (var r in rows)
        {
            try
            {
                var d = System.Text.Json.JsonSerializer.Deserialize<float[]>(r.FaceDescriptor!);
                if (d is { Length: 128 }) list.Add(new FaceDescriptorDto(r.Id, r.FullName, d));
            }
            catch { /* skip malformed */ }
        }
        return Ok(list);
    }

    // ---- Deactivate / reactivate: the account keeps its registrations, team and passes, but can no
    // longer sign in and is skipped by every audience that sends messages. Replaces delete. ----

    [HttpPost("{id:int}/deactivate")]
    public async Task<IActionResult> Deactivate(int id)
    {
        if (id == this.UserId())
            return BadRequest(new { message = "You can't deactivate your own account." });

        var user = await _db.Users.FindAsync(id);
        if (user is null) return NotFound();
        if (user.DeactivatedAt is null)
        {
            user.DeactivatedAt = DateTime.UtcNow;
            user.PasswordSetupTokenHash = null;
            user.PasswordSetupTokenExpiresAt = null;
            await _db.SaveChangesAsync();
        }
        return NoContent();
    }

    [HttpPost("{id:int}/reactivate")]
    public async Task<IActionResult> Reactivate(int id)
    {
        var user = await _db.Users.FindAsync(id);
        if (user is null) return NotFound();
        if (user.DeactivatedAt is not null)
        {
            user.DeactivatedAt = null;
            await _db.SaveChangesAsync();
        }
        return NoContent();
    }

    // Sends a fresh single-use set-password link (e.g. the first one expired). Email only: the
    // admin picks the account, not a channel.
    [HttpPost("{id:int}/password-link")]
    public async Task<IActionResult> SendPasswordLink(int id)
    {
        var user = await _db.Users.FindAsync(id);
        if (user is null) return NotFound();
        if (user.DeactivatedAt is not null)
            return BadRequest(new { message = "Reactivate this account before sending it a password link." });
        await _passwordSetup.IssueAsync(user, emailOnly: true);
        return Ok(new { message = "Password link sent." });
    }
}
