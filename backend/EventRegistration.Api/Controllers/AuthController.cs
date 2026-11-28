using EventRegistration.Api.Data;
using EventRegistration.Api.Models;
using EventRegistration.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace EventRegistration.Api.Controllers;

[ApiController]
[Route("api/auth")]
public class AuthController : ControllerBase
{
    private readonly AppDbContext _db;
    private readonly JwtService _jwt;
    private readonly EmailService _email;
    private readonly IConfiguration _config;
    private readonly NotificationService _notify;
    private readonly PasswordSetupService _passwordSetup;
    private readonly UserFieldCatalog _userFields;

    public AuthController(AppDbContext db, JwtService jwt, EmailService email, IConfiguration config,
        NotificationService notify, PasswordSetupService passwordSetup, UserFieldCatalog userFields)
    {
        _db = db;
        _jwt = jwt;
        _email = email;
        _config = config;
        _notify = notify;
        _passwordSetup = passwordSetup;
        _userFields = userFields;
    }

    private bool RequireVerification => _config.GetValue("App:RequireEmailVerification", false);

    [HttpPost("login")]
    public async Task<ActionResult<AuthResponse>> Login(LoginRequest req)
    {
        // The identifier may be an email address or a username.
        var id = req.Email.Trim().ToLowerInvariant();
        var user = await _db.Users.FirstOrDefaultAsync(u => u.Email == id || u.Username == id);
        // Deactivated and passwordless accounts fail with the same generic message.
        if (user is null || user.DeactivatedAt is not null || string.IsNullOrEmpty(user.PasswordHash)
            || !PasswordHasher.Verify(req.Password, user.PasswordHash))
            return Unauthorized(new { message = "Invalid username/email or password." });

        return Ok(AuthFor(user));
    }

    [HttpPost("register")]
    public async Task<ActionResult<AuthResponse>> Register(RegisterRequest req)
    {
        var email = req.Email.Trim().ToLowerInvariant();
        if (ValidateRegistration(req, email) is { } error)
            return BadRequest(new { message = error });

        if (await _db.Users.AnyAsync(u => u.Email == email))
            return Conflict(new { message = "An account with that email already exists." });

        var photoError = ValidatePhoto(req.Photo);
        if (photoError is not null) return BadRequest(new { message = photoError });
        var gender = _userFields.CleanGender(req.Gender, out var genderError);
        if (genderError is not null) return BadRequest(new { message = genderError });

        // Compose the display name: "First M. Last" (middle initial optional).
        var firstName = req.FirstName.Trim();
        var lastName = req.LastName.Trim();
        var middleInitial = (req.MiddleInitial ?? "").Trim().TrimEnd('.');
        var nameParts = new List<string> { firstName };
        if (middleInitial.Length > 0) nameParts.Add(middleInitial + ".");
        nameParts.Add(lastName);

        var (signUpPhone, signUpPhoneError) = await PhoneNumber.ValidateAsync(_db, req.Phone);
        if (signUpPhoneError is not null) return BadRequest(new { message = signUpPhoneError });

        var user = new User
        {
            FirstName = firstName,
            MiddleInitial = middleInitial.Length > 0 ? middleInitial : null,
            LastName = lastName,
            SenateNo = req.SenateNo.Trim(),
            Level = req.Level!.Trim(),
            PhotoUrl = string.IsNullOrEmpty(req.Photo) ? null : req.Photo,
            FullName = string.Join(" ", nameParts),
            Email = email,
            Username = await UsernameHelper.UniqueAsync(_db, UsernameHelper.Base(firstName, lastName, null)),
            PasswordHash = PasswordHasher.Hash(req.Password),
            Role = Roles.Participant,
            Phone = signUpPhone,
            Organization = req.Organization,
            Birthdate = req.Birthdate,
            Gender = gender,
            CompanyId = 1,
            EmailVerified = !RequireVerification,
            EmailVerificationToken = RequireVerification ? Guid.NewGuid() : null,
        };
        _db.Users.Add(user);
        await UsernameHelper.SaveNewUserAsync(_db, user, UsernameHelper.Base(firstName, lastName, null));

        if (RequireVerification)
            await SendVerificationEmailAsync(user);

        return Ok(AuthFor(user));
    }

    // Profile checks shared by public sign-up and the team registration link.
    private static string? ValidateRegistration(RegisterRequest req, string email)
    {
        if (string.IsNullOrWhiteSpace(req.FirstName) || string.IsNullOrWhiteSpace(req.LastName))
            return "First and last name are required.";
        if (string.IsNullOrWhiteSpace(req.SenateNo))
            return "ID No. is required.";
        if (string.IsNullOrWhiteSpace(req.Level))
            return "Designation is required.";
        if (string.IsNullOrWhiteSpace(email) || string.IsNullOrWhiteSpace(req.Password))
            return "Email and password are required.";
        if (BirthdateRules.Validate(req.Birthdate) is { } birthdateError)
            return birthdateError;
        return PasswordRules.Validate(req.Password, email);
    }

    // ---- Team registration link: a Captain created the account; the member completes it ----

    // Valid, unused, unexpired link → the team member row (with its user), else null.
    private Task<TeamMember?> FindTeamRegistrationAsync(Guid token) =>
        _db.TeamMembers.Include(m => m.User)
            .FirstOrDefaultAsync(m => m.RegistrationToken == token && m.RegistrationTokenExpiresAt > DateTime.UtcNow);

    private const string TeamLinkInvalid = "This registration link is invalid, expired or already used.";

    [HttpGet("team-registration/{token:guid}")]
    public async Task<ActionResult<TeamRegistrationPrefill>> TeamRegistration(Guid token)
    {
        var m = await FindTeamRegistrationAsync(token);
        if (m is null) return NotFound(new { message = TeamLinkInvalid });
        var u = m.User!;
        return Ok(new TeamRegistrationPrefill(u.FirstName ?? "", u.MiddleInitial, u.LastName ?? "", u.Email));
    }

    // Completes the existing account: profile fields and a new password. The email comes from the
    // account, never from the request; the role is untouched. The link is single-use.
    [HttpPost("team-registration/{token:guid}")]
    public async Task<ActionResult<AuthResponse>> CompleteTeamRegistration(Guid token, RegisterRequest req)
    {
        var m = await FindTeamRegistrationAsync(token);
        if (m is null) return NotFound(new { message = TeamLinkInvalid });
        var u = m.User!;

        if (ValidateRegistration(req, u.Email) is { } error)
            return BadRequest(new { message = error });
        var photoError = ValidatePhoto(req.Photo);
        if (photoError is not null) return BadRequest(new { message = photoError });
        var gender = _userFields.CleanGender(req.Gender, out var genderError);
        if (genderError is not null) return BadRequest(new { message = genderError });

        var first = req.FirstName.Trim();
        var last = req.LastName.Trim();
        var mi = (req.MiddleInitial ?? "").Trim().TrimEnd('.');
        u.FirstName = first;
        u.MiddleInitial = mi.Length > 0 ? mi : null;
        u.LastName = last;
        u.FullName = UserAccountHelper.ComposeFullName(first, mi, last);
        u.SenateNo = req.SenateNo.Trim();
        u.Level = req.Level!.Trim();
        u.Birthdate = req.Birthdate;
        if (_userFields.GenderEnabled) u.Gender = gender;
        if (!string.IsNullOrWhiteSpace(req.Phone))
        {
            var (invitePhone, invitePhoneError) = await PhoneNumber.ValidateAsync(_db, req.Phone);
            if (invitePhoneError is not null) return BadRequest(new { message = invitePhoneError });
            u.Phone = invitePhone;
        }
        u.Organization = string.IsNullOrWhiteSpace(req.Organization) ? u.Organization : req.Organization.Trim();
        if (!string.IsNullOrEmpty(req.Photo)) u.PhotoUrl = req.Photo;
        u.PasswordHash = PasswordHasher.Hash(req.Password);
        u.EmailVerified = true; // the link arrived at this address
        m.RegistrationToken = null;
        m.RegistrationTokenExpiresAt = null;
        await _db.SaveChangesAsync();
        return Ok(AuthFor(u));
    }

    // ---- Self-service profile: any signed-in user views/edits their own account ----
    [HttpGet("me")]
    [Authorize]
    public async Task<ActionResult<ProfileDto>> Me()
    {
        var u = await _db.Users.FindAsync(this.UserId());
        if (u is null) return NotFound();
        return Ok(new ProfileDto(
            u.Id, u.FirstName, u.MiddleInitial, u.LastName, u.SenateNo, u.Level,
            u.Email, u.Organization, u.Phone, u.NotificationChannel, u.PhotoUrl, u.Role,
            !string.IsNullOrEmpty(u.FaceDescriptor), u.Birthdate,
            _userFields.DepartmentEnabled ? u.Department : null,
            _userFields.JobRoleEnabled ? u.JobRole : null,
            _userFields.GenderEnabled ? u.Gender : null));
    }

    [HttpPut("me")]
    [Authorize]
    public async Task<ActionResult<AuthResponse>> UpdateMe(ProfileUpdateRequest req)
    {
        var u = await _db.Users.FindAsync(this.UserId());
        if (u is null) return NotFound();

        if (string.IsNullOrWhiteSpace(req.FirstName) || string.IsNullOrWhiteSpace(req.LastName))
            return BadRequest(new { message = "First and last name are required." });

        if (BirthdateRules.Validate(req.Birthdate) is { } birthdateError)
            return BadRequest(new { message = birthdateError });

        var photoError = ValidatePhoto(req.Photo) ?? ValidatePhoto(req.FacePhoto) ?? ValidateFace(req.Face);
        if (photoError is not null) return BadRequest(new { message = photoError });

        if (!string.IsNullOrEmpty(req.Face))
        {
            var owner = await FaceMatcher.FindDuplicateOwnerAsync(_db, req.Face, u.Id);
            if (owner is not null)
                return Conflict(new { message = $"This face is already registered to another member ({owner})." });
        }

        // Notification channel: Viber delivery uses the phone number, so it's required for Viber.
        var (phone, phoneError) = await PhoneNumber.ValidateAsync(_db, req.Phone);
        if (phoneError is not null) return BadRequest(new { message = phoneError });
        var department = _userFields.CleanDepartment(req.Department, out var departmentError);
        if (departmentError is not null) return BadRequest(new { message = departmentError });
        var jobRole = _userFields.CleanJobRole(req.JobRole, out var jobRoleError);
        if (jobRoleError is not null) return BadRequest(new { message = jobRoleError });
        var gender = _userFields.CleanGender(req.Gender, out var genderError);
        if (genderError is not null) return BadRequest(new { message = genderError });
        var channel = string.IsNullOrWhiteSpace(req.NotificationChannel)
            ? NotificationChannels.Email : req.NotificationChannel.Trim();
        if (!NotificationChannels.IsValid(channel))
            return BadRequest(new { message = "Notification channel must be Email or Viber." });
        if (channel == NotificationChannels.Viber && phone is null)
            return BadRequest(new { message = "A phone number is required when notifications are sent by mobile." });

        // Optional password change — requires the correct current password.
        if (!string.IsNullOrWhiteSpace(req.NewPassword))
        {
            if (PasswordRules.Validate(req.NewPassword, u.Email) is { } passwordError)
                return BadRequest(new { message = passwordError });
            if (string.IsNullOrEmpty(req.CurrentPassword) ||
                !PasswordHasher.Verify(req.CurrentPassword, u.PasswordHash))
                return BadRequest(new { message = "Your current password is incorrect." });
            u.PasswordHash = PasswordHasher.Hash(req.NewPassword);
        }

        var first = req.FirstName.Trim();
        var last = req.LastName.Trim();
        var mi = (req.MiddleInitial ?? "").Trim().TrimEnd('.');
        var parts = new List<string> { first };
        if (mi.Length > 0) parts.Add(mi + ".");
        parts.Add(last);

        u.FirstName = first;
        u.MiddleInitial = mi.Length > 0 ? mi : null;
        u.LastName = last;
        u.FullName = string.Join(" ", parts);
        u.SenateNo = string.IsNullOrWhiteSpace(req.SenateNo) ? null : req.SenateNo.Trim();
        u.Level = string.IsNullOrWhiteSpace(req.Level) ? null : req.Level.Trim();
        u.Organization = string.IsNullOrWhiteSpace(req.Organization) ? null : req.Organization.Trim();
        // A disabled field keeps whatever is stored, so turning it off never wipes data.
        if (_userFields.DepartmentEnabled) u.Department = department;
        if (_userFields.JobRoleEnabled) u.JobRole = jobRole;
        if (_userFields.GenderEnabled) u.Gender = gender;
        u.Phone = phone;
        u.NotificationChannel = channel;
        u.Birthdate = req.Birthdate;
        var photoChanged = false;
        if (req.Photo is not null) // null = leave unchanged; "" = clear
        {
            var photo = req.Photo.Length == 0 ? null : req.Photo;
            photoChanged = photo != u.PhotoUrl;
            u.PhotoUrl = photo;
        }
        if (req.Face is not null) // null = leave unchanged; "" = clear the face registration
            u.FaceDescriptor = req.Face.Length == 0 ? null : req.Face;
        // The face capture is stored apart from the display photo; clearing the face removes both.
        var facePhotoChanged = req.FacePhoto is not null || req.Face == "";
        if (facePhotoChanged)
            u.FacePhoto = req.Face == "" || req.FacePhoto == "" ? null : req.FacePhoto;

        await _db.SaveChangesAsync();
        if (photoChanged || facePhotoChanged) await _notify.UserPhotoChangedAsync(u.Id);
        // Return a fresh auth response so the client updates its stored session (name/photo).
        return Ok(AuthFor(u));
    }

    // ---- Password setup (links for admin-created / imported accounts, and forgot password) ----

    // Checks a single-use link before the page asks for a password.
    [HttpGet("set-password/{token}")]
    public async Task<ActionResult<SetPasswordInfoDto>> SetPasswordInfo(string token)
    {
        var hash = PasswordSetupService.HashToken(token);
        var user = hash is null ? null : await _db.Users.AsNoTracking().FirstOrDefaultAsync(u =>
            u.PasswordSetupTokenHash == hash && u.PasswordSetupTokenExpiresAt > DateTime.UtcNow
            && u.DeactivatedAt == null);
        return Ok(user is null
            ? new SetPasswordInfoDto(false, null, null)
            : new SetPasswordInfoDto(true, user.FullName, user.Email));
    }

    // Sets the password, marks the email verified and signs the user in. The link is single-use.
    [HttpPost("set-password/{token}")]
    [EnableRateLimiting("auth-set-password")]
    public async Task<ActionResult<AuthResponse>> SetPassword(string token, SetPasswordRequest req)
    {
        var hash = PasswordSetupService.HashToken(token);
        var user = hash is null ? null : await _db.Users.FirstOrDefaultAsync(u =>
            u.PasswordSetupTokenHash == hash && u.PasswordSetupTokenExpiresAt > DateTime.UtcNow);
        if (user is null || user.DeactivatedAt is not null)
            return BadRequest(new { message = "This link is invalid or has expired. Ask an admin to send a new one." });
        if (PasswordRules.Validate(req.Password, user.Email) is { } passwordError)
            return BadRequest(new { message = passwordError });

        user.PasswordHash = PasswordHasher.Hash(req.Password!);
        user.EmailVerified = true;
        user.PasswordSetupTokenHash = null;
        user.PasswordSetupTokenExpiresAt = null;
        await _db.SaveChangesAsync();
        return Ok(AuthFor(user));
    }

    // Always the same answer, whether or not the account exists (no user enumeration).
    [HttpPost("forgot-password")]
    [EnableRateLimiting("auth-forgot-password")]
    public async Task<IActionResult> ForgotPassword(ForgotPasswordRequest req)
    {
        const string reply = "If that email has an account, we've sent it a link to set a new password.";
        var email = (req.Email ?? "").Trim().ToLowerInvariant();
        var user = email.Length == 0 ? null : await _db.Users.FirstOrDefaultAsync(u =>
            u.Email == email && u.DeactivatedAt == null);
        // The visitor typed an email address: the link goes there, never to the account's phone.
        if (user is not null) await _passwordSetup.IssueAsync(user, emailOnly: true);
        return Ok(new { message = reply });
    }

    // ---- Invite magic-link: who an invitation is for. Never signs the visitor in ----
    [HttpPost("invite/{token}")]
    public async Task<ActionResult<InviteResolveResult>> ResolveInvite(string token)
    {
        if (!Guid.TryParse(token, out var t))
            return NotFound(new { message = "Invitation not found." });

        var invite = await _db.Invitations.Include(i => i.Event).FirstOrDefaultAsync(i => i.Token == t);
        if (invite is null) return NotFound(new { message = "Invitation not found." });

        var slug = invite.Event?.PublicSlug ?? "";
        var registered = await _db.Users.AnyAsync(u => u.Email == invite.Email);
        return Ok(new InviteResolveResult(registered, invite.Email, slug));
    }

    // ---- Email verification (only active when App:RequireEmailVerification = true) ----
    [HttpPost("verify")]
    public async Task<ActionResult<VerifyEmailResult>> Verify([FromBody] TokenBody body)
    {
        if (!Guid.TryParse(body.Token, out var token))
            return Ok(new VerifyEmailResult(false, "Invalid verification link."));

        var user = await _db.Users.FirstOrDefaultAsync(u => u.EmailVerificationToken == token);
        if (user is null)
        {
            // Token already consumed (or bogus). Treat an already-verified state as success.
            return Ok(new VerifyEmailResult(true, "Your email is already verified. You can sign in."));
        }

        user.EmailVerified = true;
        user.EmailVerificationToken = null;
        await _db.SaveChangesAsync();
        return Ok(new VerifyEmailResult(true, "Email verified — you're all set!"));
    }

    [HttpPost("resend-verification")]
    [Authorize]
    public async Task<IActionResult> ResendVerification()
    {
        var user = await _db.Users.FindAsync(this.UserId());
        if (user is null) return NotFound();
        if (user.EmailVerified) return Ok(new { message = "Your email is already verified." });

        user.EmailVerificationToken ??= Guid.NewGuid();
        await _db.SaveChangesAsync();
        await SendVerificationEmailAsync(user);
        return Ok(new { message = "Verification email sent." });
    }

    private async Task SendVerificationEmailAsync(User user)
    {
        var frontendBase = _config["App:FrontendBaseUrl"]?.TrimEnd('/') ?? "http://localhost:4200";
        var link = $"{frontendBase}/verify/{user.EmailVerificationToken}";
        await _email.SendAsync(user.Email, "Confirm your email", EmailTemplates.Verification(user, link));
    }

    private AuthResponse AuthFor(User user) => new(
        _jwt.CreateToken(user), user.Id, user.FullName, user.Email, user.Role,
        user.EmailVerified, RequireVerification, user.SenateNo,
        user.FirstName, user.MiddleInitial, user.LastName, user.Level, user.PhotoUrl,
        user.CanConfirmRegistrations, user.Username);

    // Profile photo must be an image data URL within a sane size cap (matches the client downscale).
    private static string? ValidatePhoto(string? photo)
    {
        if (string.IsNullOrEmpty(photo)) return null;
        if (!photo.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase))
            return "The photo must be an image.";
        if (photo.Length > 2_000_000) return "The photo is too large (about 1.5 MB max).";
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

    public record TokenBody(string Token);
}
