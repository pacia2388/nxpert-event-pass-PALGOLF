using EventRegistration.Api.Models;
using EventRegistration.Api.Services.Theming;

namespace EventRegistration.Api.Services;

public static class EmailTemplates
{
    // The active theme's colours (the theme file; PALGOLF blue by default).
    private static string Accent => ThemeStore.Current.Theme.Colors.Primary;
    private static string Tint => ThemeStore.Current.Theme.Colors.TintSoft;

    // The theme's header logo, when it has one.
    private static string HeaderLogo() =>
        ThemeStore.Current.Theme.Logos.Header is { } logo
            ? $@"<img src=""{E(ThemeStore.LogoUrl(logo))}"" alt="""" height=""36"" style=""display:block;height:36px;margin:0 0 10px"" />"
            : "";

    // Text typed by people (names, titles, venues) shown as text, never as markup.
    private static string E(string? text) => System.Net.WebUtility.HtmlEncode(text ?? "");

    // Organizer-typed text (e.g. an event description) as safe HTML laid out exactly as typed:
    // line breaks → <br>, blank lines kept, and indentation / runs of spaces → &nbsp; — so bullets
    // and indented lines survive clients that ignore white-space:pre-wrap (Outlook desktop).
    private static string MultilineText(string? text)
    {
        var lines = (text ?? "").Replace("\r\n", "\n").Replace("\r", "\n").TrimEnd().Split('\n');
        return string.Join("<br />", lines.Select(line =>
        {
            var expanded = line.Replace("\t", "    ");
            var indent = expanded.Length - expanded.TrimStart(' ').Length;
            var body = System.Net.WebUtility.HtmlEncode(expanded[indent..]);
            // Keep inner runs of spaces (e.g. aligned columns): every 2nd space becomes &nbsp;.
            body = System.Text.RegularExpressions.Regex.Replace(body, "  +",
                m => string.Concat(Enumerable.Repeat(" &nbsp;", m.Length / 2)) + (m.Length % 2 == 1 ? " " : ""));
            return string.Concat(Enumerable.Repeat("&nbsp;", indent)) + body;
        }));
    }

    // "Starts:" and "Ends:" on separate lines — the same wording the web app's schedule uses.
    private static string WhenLines(DateTime start, DateTime end) =>
        $@"<p style=""margin:4px 0""><strong>Starts:</strong> {ScheduleText.When(start)}</p>
           <p style=""margin:4px 0""><strong>Ends:</strong> {ScheduleText.When(end)}</p>";

    private static string Shell(string title, string inner) => $@"
<div style=""font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;
     border:1px solid #e0e0e0;border-radius:12px;overflow:hidden"">
  <div style=""background:{Accent};color:#fff;padding:20px 28px"">
    {HeaderLogo()}
    <h1 style=""margin:0;font-size:20px"">{title}</h1>
  </div>
  <div style=""padding:28px;color:#333;font-size:15px;line-height:1.55"">
    {inner}
  </div>
  <div style=""padding:16px 28px;background:#fafafa;color:#999;font-size:12px;border-top:1px solid #eee"">
    {System.Net.WebUtility.HtmlEncode(Branding.AppName)} · this is an automated message
  </div>
</div>";

    public static string Invitation(Event ev, string registerUrl) => Shell(
        "You're invited!",
        $@"<p>You have been invited to:</p>
           <h2 style=""margin:8px 0;color:{Accent}"">{System.Net.WebUtility.HtmlEncode(ev.Title)}</h2>
           {WhenLines(ev.StartsAt, ev.EndsAt)}
           <p style=""margin:4px 0""><strong>Where:</strong> {ev.Format switch
        {
            EventFormats.Online => "Online meeting — the join link is sent once your registration is confirmed",
            EventFormats.Hybrid => $"{System.Net.WebUtility.HtmlEncode(ev.Venue)} · also online (join link sent once confirmed)",
            _ => System.Net.WebUtility.HtmlEncode(ev.Venue),
        }}</p>
           {(string.IsNullOrWhiteSpace(ev.Description) ? "" : $@"
           <div style=""margin:18px 0 8px;padding:14px 16px;background:{Tint};border-left:3px solid {Accent};
                border-radius:6px;line-height:1.6;color:#333"">{MultilineText(ev.Description)}</div>")}
           <p style=""text-align:center;margin:28px 0"">
             <a href=""{registerUrl}"" style=""background:{Accent};color:#fff;text-decoration:none;
                padding:12px 28px;border-radius:8px;display:inline-block;font-weight:600"">
                Register now</a>
           </p>
           <p style=""color:#888;font-size:13px"">Or paste this link: {registerUrl}</p>");

    // Captain asks a member to complete the account the Captain created for them.
    public static string TeamRegistrationNotice(string memberName, string teamName, string leadName,
        string registerUrl, int validDays) => Shell(
        "Complete your registration",
        $@"<p>Hi {System.Net.WebUtility.HtmlEncode(memberName)},</p>
           <p>{System.Net.WebUtility.HtmlEncode(leadName)} added you to the team
              <strong>{System.Net.WebUtility.HtmlEncode(teamName)}</strong>.
              Please complete your registration and set your own password.</p>
           <p style=""text-align:center;margin:28px 0"">
             <a href=""{registerUrl}"" style=""background:{Accent};color:#fff;text-decoration:none;
                padding:12px 28px;border-radius:8px;display:inline-block;font-weight:600"">
                Register now</a>
           </p>
           <p style=""color:#888;font-size:13px"">Or paste this link: {registerUrl}</p>
           <p style=""color:#888;font-size:13px"">This link works once and expires in {validDays} days.</p>");

    public static string Verification(User user, string verifyUrl) => Shell(
        "Confirm your email",
        $@"<p>Hi {user.FullName},</p>
           <p>Thanks for signing up. Please confirm your email address to activate your account.</p>
           <p style=""text-align:center;margin:28px 0"">
             <a href=""{verifyUrl}"" style=""background:{Accent};color:#fff;text-decoration:none;
                padding:12px 28px;border-radius:8px;display:inline-block;font-weight:600"">
                Confirm email</a>
           </p>
           <p style=""color:#888;font-size:13px"">Or paste this link: {verifyUrl}</p>");

    // Registration confirmed. In-person events show the QR entry pass; online events show the
    // meeting join button instead; hybrid events show both. `meetingUrl` is set for Online/Hybrid.
    public static string Confirmation(string title, DateTime startsAt, DateTime endsAt, string venue, string attendeeName,
        string? editUrl = null, string? meetingUrl = null, bool showPass = true) => Shell(
        "Registration confirmed",
        $@"<p>Hi {E(attendeeName)},</p>
           <p>Good news — your registration for <strong>{E(title)}</strong> has been
              <strong>confirmed</strong>.{(showPass
                ? " Your entry pass is below; present this QR code at the door for check-in."
                : " Use the button below to join the online meeting.")}</p>
           {WhenLines(startsAt, endsAt)}
           <p style=""margin:4px 0""><strong>Where:</strong> {(showPass ? E(venue) : "Online")}{(showPass && meetingUrl is not null ? " · or join online" : "")}</p>
           {(meetingUrl is null ? "" : JoinBlock(meetingUrl))}
           {(showPass ? @"<div style=""text-align:center;margin:24px 0"">
             <img src=""cid:qrcode"" alt=""Your entry QR code"" width=""220"" height=""220""
                  style=""border:8px solid #fff;border-radius:12px;box-shadow:0 2px 10px rgba(0,0,0,.12)"" />
           </div>" : "")}
           {(string.IsNullOrWhiteSpace(editUrl) ? "" : $@"<p style=""text-align:center;margin:8px 0 0"">
             Need to update your details? <a href=""{editUrl}"" style=""color:{Accent};font-weight:600"">Edit your response</a>.</p>")}
           <p style=""text-align:center;color:#888;font-size:13px"">{(showPass ? "Keep this email handy on event day." : "Keep this email handy for the meeting link.")}</p>");

    // Online meeting call-to-action + note about the attached calendar invite.
    private static string JoinBlock(string meetingUrl)
    {
        var url = System.Net.WebUtility.HtmlEncode(meetingUrl);
        return $@"<div style=""text-align:center;margin:24px 0 8px"">
             <a href=""{url}"" style=""background:{Accent};color:#fff;text-decoration:none;
                padding:12px 28px;border-radius:8px;display:inline-block;font-weight:600"">
                Join online meeting</a>
           </div>
           <p style=""text-align:center;color:#888;font-size:13px;margin:0 0 4px"">
             A calendar invite is attached — open it to add the meeting to your calendar.<br />
             Or paste this link: <a href=""{url}"" style=""color:{Accent}"">{url}</a></p>";
    }

    // The online meeting changed (time, title or link): the attached invite updates the calendar entry.
    public static string MeetingUpdated(string title, DateTime startsAt, DateTime endsAt, string attendeeName, string meetingUrl) => Shell(
        "Meeting details updated",
        $@"<p>Hi {E(attendeeName)},</p>
           <p>The online meeting details for <strong>{E(title)}</strong> have changed. The attached
              invite updates the entry in your calendar.</p>
           {WhenLines(startsAt, endsAt)}
           {JoinBlock(meetingUrl)}");

    // Online meeting withdrawn: the attached CANCEL removes it from the calendar.
    public static string MeetingCancelled(string title, DateTime startsAt, DateTime endsAt, string attendeeName, MeetingCancelReason reason) => Shell(
        reason switch
        {
            MeetingCancelReason.EventCancelled => "Event cancelled",
            MeetingCancelReason.NowInPerson => "Online meeting removed",
            _ => "Registration cancelled",
        },
        $@"<p>Hi {E(attendeeName)},</p>
           <p>{reason switch
        {
            MeetingCancelReason.EventCancelled => $"<strong>{E(title)}</strong> has been cancelled.",
            MeetingCancelReason.NowInPerson =>
                $"<strong>{E(title)}</strong> will now be held <strong>in person only</strong> — your registration still stands.",
            _ => $"Your registration for <strong>{E(title)}</strong> has been cancelled.",
        }}
              The online meeting below has been removed; the attached update takes it off your calendar.</p>
           {WhenLines(startsAt, endsAt)}
           <p style=""color:#888;font-size:13px"">If you think this is a mistake, please contact the event organizer.</p>");

    // "Here's your edit link" email (the public-page recovery / re-send flow).
    public static string EditLink(string eventTitle, string attendeeName, string editUrl) => Shell(
        "Edit your registration",
        $@"<p>Hi {attendeeName},</p>
           <p>Use the link below to review or update your response for
              <strong>{eventTitle}</strong>.</p>
           <p style=""text-align:center;margin:24px 0"">
             <a href=""{editUrl}"" style=""background:{Accent};color:#fff;text-decoration:none;
                padding:12px 22px;border-radius:8px;font-weight:600;display:inline-block"">Edit your response</a>
           </p>
           <p style=""color:#888;font-size:13px"">If you didn't request this, you can ignore this email.</p>");

    // The one-time link to rate an event after it ended.
    public static string FeedbackRequest(string eventTitle, string name, string feedbackUrl) => Shell(
        "How was the event?",
        $@"<p>Hi {E(name)},</p>
           <p>Thank you for joining <strong>{E(eventTitle)}</strong>. The organizer would like your
              feedback — it takes a minute.</p>
           <p style=""text-align:center;margin:28px 0"">
             <a href=""{E(feedbackUrl)}"" style=""background:{Accent};color:#fff;text-decoration:none;
                padding:12px 28px;border-radius:8px;display:inline-block;font-weight:600"">
                Give feedback</a>
           </p>
           <p style=""color:#888;font-size:13px"">Or paste this link: {E(feedbackUrl)}</p>
           <p style=""color:#888;font-size:13px"">This link is only for you; open it again to change your answer.</p>");

    // A nomination ballot: the link is personal, so a second visit edits the same answer.
    public static string NominationInvite(string title, string name, string url) => Shell(
        "Your nomination ballot",
        $@"<p>Hi {E(name)},</p>
           <p>You are invited to vote in <strong>{E(title)}</strong>.</p>
           <p style=""text-align:center;margin:28px 0"">
             <a href=""{E(url)}"" style=""background:{Accent};color:#fff;text-decoration:none;
                padding:12px 28px;border-radius:8px;display:inline-block;font-weight:600"">
                Vote now</a>
           </p>
           <p style=""color:#888;font-size:13px"">Or paste this link: {E(url)}</p>
           <p style=""color:#888;font-size:13px"">This link is only for you; open it again to change your vote while voting is open.</p>");

    // Single-use link to choose a password for an account someone else created.
    public static string PasswordSetup(string name, string setUrl, int validHours) => Shell(
        "Set your password",
        $@"<p>Hi {E(name)},</p>
           <p>An account has been created for you. Choose your password to sign in.</p>
           <p style=""text-align:center;margin:28px 0"">
             <a href=""{E(setUrl)}"" style=""background:{Accent};color:#fff;text-decoration:none;
                padding:12px 28px;border-radius:8px;display:inline-block;font-weight:600"">
                Set your password</a>
           </p>
           <p style=""color:#888;font-size:13px"">Or paste this link: {E(setUrl)}</p>
           <p style=""color:#888;font-size:13px"">This link works once and expires in {validHours} hours.</p>");

    // Organizer broadcast sent by email when Viber could not reach the registrant.
    public static string Broadcast(string eventTitle, string message) => Shell(
        System.Net.WebUtility.HtmlEncode(eventTitle),
        $@"<p>{MultilineText(message)}</p>
           <p style=""color:#888;font-size:13px"">You are receiving this because you registered for this event.</p>");

    // Kit-claimed notice. When claimedBy is null the kit was self-claimed (generic wording);
    // otherwise it names the person who collected it on the registrant's behalf.
    public static string KitClaimed(string eventTitle, string attendeeName, string? claimedBy) => Shell(
        "Event kit claimed",
        $@"<p>Hi {attendeeName},</p>
           {(string.IsNullOrWhiteSpace(claimedBy)
              ? $@"<p>This is to confirm that your kit for <strong>{eventTitle}</strong> has already been
                     <strong>claimed</strong>.</p>"
              : $@"<p>This is to let you know that your kit for <strong>{eventTitle}</strong> has been
                     <strong>claimed by {claimedBy}</strong>.</p>")}
           <p style=""color:#888;font-size:13px"">If this wasn't expected, please contact the event organizer.</p>");

    // One meal-stub ticket, following the printed design: the whole ticket is the stub colour, a
    // white body holds the event banner + QR (with control number) + "MEAL STUB" and a coloured
    // "VALID ON …" bar; the tear-off tab shows the denomination vertically. validityText is the
    // upper-cased date (e.g. "OCTOBER 09, 2026").
    public static string MealStubCard(
        string? bannerCid, string eventTitle, string validityText, decimal denomination,
        string color, string qrCid, string controlShort)
    {
        var banner = bannerCid is not null
            ? $@"<img src=""cid:{bannerCid}"" alt=""{eventTitle}"" width=""150""
                   style=""max-height:60px;object-fit:contain;display:block"" />"
            : $@"<div style=""font-weight:800;font-size:15px;color:#111;line-height:1.2"">{eventTitle}</div>";
        return $@"
<table role=""presentation"" cellpadding=""0"" cellspacing=""0""
       style=""border-collapse:separate;margin:14px auto;width:420px;background:{color};border-radius:16px"">
  <tr>
    <!-- Main body -->
    <td style=""padding:12px;vertical-align:middle"">
      <table role=""presentation"" width=""100%"" cellpadding=""0"" cellspacing=""0""
             style=""background:#ffffff;border-radius:12px"">
        <tr>
          <td style=""padding:14px 16px 0 16px"">
            <table role=""presentation"" width=""100%"" cellpadding=""0"" cellspacing=""0""><tr>
              <td style=""vertical-align:middle"">{banner}</td>
              <td style=""text-align:center;vertical-align:middle;width:120px"">
                <img src=""cid:{qrCid}"" alt=""Meal stub QR"" width=""96"" height=""96"" style=""display:block;margin:0 auto"" />
                <div style=""font-size:11px;color:#333;letter-spacing:1px;margin-top:2px"">{controlShort}</div>
              </td>
            </tr></table>
            <div style=""font-weight:900;font-size:30px;letter-spacing:1px;color:#111;margin:6px 0 12px"">MEAL STUB</div>
          </td>
        </tr>
        <tr>
          <td style=""padding:0"">
            <div style=""background:{color};color:#ffffff;font-weight:800;font-size:15px;
                        padding:9px 16px;border-radius:0 0 12px 12px"">VALID ON {validityText}</div>
          </td>
        </tr>
      </table>
    </td>
    <!-- Tear-off tab: denomination, vertical -->
    <td style=""width:72px;color:#ffffff;text-align:center;vertical-align:middle;border-left:2px dashed rgba(255,255,255,0.85)"">
      <div style=""display:inline-block;transform:rotate(-90deg);white-space:nowrap;font-weight:900;font-size:24px"">
        &#8369; {denomination:0.00}
      </div>
    </td>
  </tr>
</table>";
    }

    public static string Pass(Event ev, string attendeeName) => Shell(
        "Your Event Pass",
        $@"<p>Hi {E(attendeeName)},</p>
           <p>You're registered for <strong>{E(ev.Title)}</strong>. Present this QR code at the door for check-in.</p>
           {WhenLines(ev.StartsAt, ev.EndsAt)}
           <p style=""margin:4px 0""><strong>Where:</strong> {E(ev.Venue)}</p>
           <div style=""text-align:center;margin:24px 0"">
             <img src=""cid:qrcode"" alt=""Your entry QR code"" width=""220"" height=""220""
                  style=""border:8px solid #fff;border-radius:12px;box-shadow:0 2px 10px rgba(0,0,0,.12)"" />
           </div>
           <p style=""text-align:center;color:#888;font-size:13px"">Keep this email handy on event day.</p>");
}
