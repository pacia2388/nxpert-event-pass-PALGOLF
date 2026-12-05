using EventRegistration.Api.Models;
using Microsoft.EntityFrameworkCore;

namespace EventRegistration.Api.Data;

public class AppDbContext : DbContext
{
    public AppDbContext(DbContextOptions<AppDbContext> options) : base(options) { }

    public override int SaveChanges(bool acceptAllChangesOnSuccess)
    {
        StampChanges();
        return base.SaveChanges(acceptAllChangesOnSuccess);
    }

    public override Task<int> SaveChangesAsync(bool acceptAllChangesOnSuccess, CancellationToken ct = default)
    {
        StampChanges();
        return base.SaveChangesAsync(acceptAllChangesOnSuccess, ct);
    }

    // The face data is computed from the stored camera capture, so
    // a new photo or a removed face clears it until it's worked out again. UpdatedAt / FaceChangedAt
    // let the check-in pages and the face engine fetch only what changed.
    private void StampChanges()
    {
        var now = DateTime.UtcNow;
        foreach (var e in ChangeTracker.Entries<User>().Where(e => e.State is EntityState.Added or EntityState.Modified))
        {
            var displayPhotoChanged = e.State == EntityState.Added || e.Property(x => x.PhotoUrl).IsModified;
            if (displayPhotoChanged) e.Entity.DisplayPhotoChangedAt = now;
            var photo = e.State == EntityState.Added || e.Property(x => x.FacePhoto).IsModified;
            if (photo && e.State == EntityState.Modified && !e.Property(x => x.FaceEmbedding).IsModified)
                e.Entity.FaceEmbedding = null;
            if (photo || e.Property(x => x.FaceEmbedding).IsModified) e.Entity.FaceChangedAt = now;
            e.Entity.UpdatedAt = now;
        }
        foreach (var e in ChangeTracker.Entries<Registration>().Where(e => e.State is EntityState.Added or EntityState.Modified))
        {
            var displayPhotoChanged = e.State == EntityState.Added || e.Property(x => x.GuestPhoto).IsModified;
            if (displayPhotoChanged) e.Entity.DisplayPhotoChangedAt = now;
            var photo = e.State == EntityState.Added || e.Property(x => x.FacePhoto).IsModified;
            if (photo && e.State == EntityState.Modified && !e.Property(x => x.FaceEmbedding).IsModified)
                e.Entity.FaceEmbedding = null;
            if (photo || e.Property(x => x.FaceEmbedding).IsModified || e.Property(x => x.ConfirmedAt).IsModified)
                e.Entity.FaceChangedAt = now;
            e.Entity.UpdatedAt = now;
        }
        foreach (var e in ChangeTracker.Entries<Event>().Where(e => e.State is EntityState.Added or EntityState.Modified))
            e.Entity.UpdatedAt = now;
    }

    public DbSet<User> Users => Set<User>();
    public DbSet<Event> Events => Set<Event>();
    public DbSet<Invitation> Invitations => Set<Invitation>();
    public DbSet<InvitationEmail> InvitationEmails => Set<InvitationEmail>();
    public DbSet<EmailRetry> EmailRetries => Set<EmailRetry>();
    public DbSet<ViberMessage> ViberMessages => Set<ViberMessage>();
    public DbSet<PhoneCountry> PhoneCountries => Set<PhoneCountry>();
    public DbSet<Registration> Registrations => Set<Registration>();
    public DbSet<Feedback> Feedbacks => Set<Feedback>();
    public DbSet<EventFeedbackCampaign> EventFeedbackCampaigns => Set<EventFeedbackCampaign>();
    public DbSet<EventFeedbackRecipient> EventFeedbackRecipients => Set<EventFeedbackRecipient>();
    public DbSet<Session> Sessions => Set<Session>();
    public DbSet<Meal> Meals => Set<Meal>();
    public DbSet<MealRedemption> MealRedemptions => Set<MealRedemption>();
    public DbSet<MealStub> MealStubs => Set<MealStub>();
    public DbSet<AppSetting> AppSettings => Set<AppSetting>();
    public DbSet<MailPlan> MailPlans => Set<MailPlan>();
    public DbSet<MailPlanSend> MailPlanSends => Set<MailPlanSend>();
    public DbSet<MailPlanDelivery> MailPlanDeliveries => Set<MailPlanDelivery>();
    public DbSet<MailPlanEventName> MailPlanEventNames => Set<MailPlanEventName>();
    public DbSet<MailPlanSavedCc> MailPlanSavedCcs => Set<MailPlanSavedCc>();
    public DbSet<Team> Teams => Set<Team>();
    public DbSet<TeamMember> TeamMembers => Set<TeamMember>();
    public DbSet<Voucher> Vouchers => Set<Voucher>();
    public DbSet<Activity> Activities => Set<Activity>();
    public DbSet<ActivityParticipant> ActivityParticipants => Set<ActivityParticipant>();
    public DbSet<RafflePrize> RafflePrizes => Set<RafflePrize>();
    public DbSet<RaffleDraw> RaffleDraws => Set<RaffleDraw>();
    public DbSet<NominationVote> NominationVotes => Set<NominationVote>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.Entity<AppSetting>().HasKey(s => s.Key);

        b.Entity<User>().HasIndex(u => u.Email).IsUnique();
        b.Entity<User>().HasIndex(u => u.Username).IsUnique();
        b.Entity<User>().HasIndex(u => u.PasswordSetupTokenHash).IsUnique()
            .HasFilter("[PasswordSetupTokenHash] IS NOT NULL");

        b.Entity<Event>().HasIndex(e => e.PublicSlug).IsUnique();

        b.Entity<Voucher>().HasIndex(v => v.TicketNumber).IsUnique();
        b.Entity<Voucher>()
            .HasOne(v => v.User).WithMany()
            .HasForeignKey(v => v.UserId).OnDelete(DeleteBehavior.Cascade);

        b.Entity<Registration>().HasIndex(r => r.Token).IsUnique();
        // Soft-deleted registrations (and their meal stubs/redemptions) are hidden from every
        // query. Use IgnoreQueryFilters() where history must still count (e.g. delete guards).
        b.Entity<Registration>().HasQueryFilter(r => r.DeletedAt == null);
        b.Entity<MealStub>().HasQueryFilter(s => s.Registration!.DeletedAt == null);
        b.Entity<MealRedemption>().HasQueryFilter(m => m.Registration!.DeletedAt == null);
        b.Entity<Registration>().Property(r => r.ShowOverlay).HasDefaultValue(true);
        // One active account-registration per user per (event, session). SessionId is NULL for
        // event-level registrations; guests (UserId NULL) and deleted rows are exempt via the filter.
        b.Entity<Registration>().HasIndex(r => new { r.EventId, r.SessionId, r.UserId })
            .IsUnique().HasFilter("[UserId] IS NOT NULL AND [DeletedAt] IS NULL");
        // The unique index above is filtered (accounts only), so it can't serve whole-event reads.
        // This one backs the Attendance list / realtime row loads (WHERE EventId), the per-session
        // registered/checked-in counts (covered via the included columns), and the guest de-dup
        // lookup (EventId + SessionId + GuestSenateNo).
        b.Entity<Registration>().HasIndex(r => new { r.EventId, r.SessionId, r.GuestSenateNo })
            .IncludeProperties(r => new { r.ConfirmedAt, r.CheckedInAt })
            .HasDatabaseName("IX_Registrations_Event_Attendance");
        b.Entity<Registration>()
            .HasOne(r => r.Event).WithMany(e => e.Registrations)
            .HasForeignKey(r => r.EventId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<Registration>()
            .HasOne(r => r.User).WithMany(u => u.Registrations)
            .HasForeignKey(r => r.UserId).OnDelete(DeleteBehavior.Restrict);
        // Registration -> Session is NoAction to avoid multiple cascade paths (Event already
        // cascades to Registrations). Removing a session with registrations is handled in code.
        b.Entity<Registration>()
            .HasOne(r => r.Session).WithMany(s => s.Registrations)
            .HasForeignKey(r => r.SessionId).OnDelete(DeleteBehavior.NoAction);

        b.Entity<Session>()
            .HasOne(s => s.Event).WithMany(e => e.Sessions)
            .HasForeignKey(s => s.EventId).OnDelete(DeleteBehavior.Cascade);

        // Meal stubs belong to an event (cascade). They optionally reference a sub-event; that
        // link is NoAction to avoid multiple cascade paths — a session's meals are removed in code.
        b.Entity<Meal>()
            .HasOne(m => m.Event).WithMany(e => e.Meals)
            .HasForeignKey(m => m.EventId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<Meal>()
            .HasOne(m => m.Session).WithMany(s => s.Meals)
            .HasForeignKey(m => m.SessionId).OnDelete(DeleteBehavior.NoAction);

        // Per-day meal redemptions (event-level events): one row per registrant per day.
        b.Entity<MealRedemption>()
            .HasOne(mr => mr.Registration).WithMany(r => r.MealRedemptions)
            .HasForeignKey(mr => mr.RegistrationId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<MealRedemption>()
            .HasIndex(mr => new { mr.RegistrationId, mr.Day }).IsUnique();

        // Individually-issued meal stubs; each has a unique control number (its QR payload).
        b.Entity<MealStub>()
            .HasOne(ms => ms.Registration).WithMany(r => r.MealStubs)
            .HasForeignKey(ms => ms.RegistrationId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<MealStub>()
            .HasIndex(ms => ms.ControlNumber).IsUnique();

        b.Entity<Invitation>().HasIndex(i => i.Token).IsUnique();
        b.Entity<InvitationEmail>().HasIndex(i => new { i.Status, i.NextAttemptAt });
        b.Entity<EmailRetry>().HasIndex(r => new { r.Status, r.NextAttemptAt });
        b.Entity<EmailRetry>().HasIndex(r => new { r.RegistrationId, r.Kind });
        b.Entity<ViberMessage>().HasIndex(m => m.AcceptedAt);
        b.Entity<ViberMessage>().HasIndex(m => m.GroupId);
        // The webhook checks whether a saved email is already queued.
        b.Entity<EmailRetry>().HasIndex(r => r.EmailFile);

        b.Entity<PhoneCountry>().HasIndex(c => c.CountryCode).IsUnique();
        b.Entity<PhoneCountry>().HasData(new PhoneCountry { Id = 1, CountryCode = "63", Viber = true, Sms = true });
        b.Entity<InvitationEmail>().HasIndex(i => new { i.EventId, i.CreatedAt });
        b.Entity<InvitationEmail>().HasOne(i => i.Event).WithMany()
            .HasForeignKey(i => i.EventId).OnDelete(DeleteBehavior.Cascade);
        // Registration looks up the caller's invite by (event, email) on every submit.
        b.Entity<Invitation>().HasIndex(i => new { i.EventId, i.Email });
        b.Entity<Invitation>()
            .HasOne(i => i.Event).WithMany(e => e.Invitations)
            .HasForeignKey(i => i.EventId).OnDelete(DeleteBehavior.Cascade);

        // Mail planner: a plan outlives a deleted event (it keeps the typed event name).
        b.Entity<MailPlan>().HasOne(p => p.Event).WithMany()
            .HasForeignKey(p => p.EventId).OnDelete(DeleteBehavior.SetNull);
        b.Entity<MailPlanSend>().HasOne(s => s.Plan).WithMany(p => p.Sends)
            .HasForeignKey(s => s.PlanId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<MailPlanSend>().HasIndex(s => new { s.Status, s.NextAttemptAt });
        b.Entity<MailPlanDelivery>().HasOne(d => d.Send).WithMany(s => s.Deliveries)
            .HasForeignKey(d => d.SendId).OnDelete(DeleteBehavior.Cascade);
        // My Reminders reads a user's mails by address; the scheduler looks for due reminders.
        b.Entity<MailPlanDelivery>().HasIndex(d => d.Email);
        b.Entity<MailPlanDelivery>().HasIndex(d => new { d.SendId, d.Email }).IsUnique();
        b.Entity<MailPlanDelivery>().HasIndex(d => d.RemindAt).HasFilter("[RemindAt] IS NOT NULL AND [ReminderSentAt] IS NULL");
        b.Entity<MailPlanEventName>().HasIndex(n => n.Name).IsUnique();
        b.Entity<MailPlanSavedCc>().HasIndex(c => c.Email).IsUnique();

        // Teams: a Captain leads at most one team and a user is a member of at most one team (both
        // unique). Users are never cascade-deleted through a team; a team's members are.
        b.Entity<Team>().HasOne(t => t.TeamLead).WithMany()
            .HasForeignKey(t => t.TeamLeadUserId).OnDelete(DeleteBehavior.Restrict);
        b.Entity<Team>().HasIndex(t => t.TeamLeadUserId).IsUnique();
        b.Entity<Team>().Property(t => t.CreatedAt)
            .HasDefaultValueSql("GETUTCDATE()").ValueGeneratedOnAdd();
        b.Entity<TeamMember>().HasOne(m => m.Team).WithMany(t => t.Members)
            .HasForeignKey(m => m.TeamId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<TeamMember>().HasOne(m => m.User).WithMany()
            .HasForeignKey(m => m.UserId).OnDelete(DeleteBehavior.Restrict);
        b.Entity<TeamMember>().HasIndex(m => m.UserId).IsUnique();
        b.Entity<TeamMember>().HasIndex(m => m.RegistrationToken).IsUnique()
            .HasFilter("[RegistrationToken] IS NOT NULL");
        b.Entity<TeamMember>().Property(m => m.AddedAt)
            .HasDefaultValueSql("GETUTCDATE()").ValueGeneratedOnAdd();

        // One feedback per person per event (updatable). A feedback-link answer is keyed by its
        // recipient row instead, so guests and anonymous answers fit the same table.
        b.Entity<Feedback>().HasIndex(f => new { f.EventId, f.UserId }).IsUnique()
            .HasFilter("[UserId] IS NOT NULL");
        b.Entity<Feedback>().HasIndex(f => new { f.EventId, f.FeedbackRecipientId }).IsUnique()
            .HasFilter("[FeedbackRecipientId] IS NOT NULL");
        b.Entity<Feedback>().HasOne(f => f.User).WithMany()
            .HasForeignKey(f => f.UserId).OnDelete(DeleteBehavior.SetNull);
        b.Entity<Feedback>().HasOne(f => f.FeedbackRecipient).WithMany()
            .HasForeignKey(f => f.FeedbackRecipientId).OnDelete(DeleteBehavior.SetNull);

        // Feedback automation: one campaign per event, one frozen recipient per registration.
        b.Entity<EventFeedbackCampaign>().HasKey(c => c.EventId);
        b.Entity<EventFeedbackCampaign>().HasOne(c => c.Event).WithMany()
            .HasForeignKey(c => c.EventId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<EventFeedbackRecipient>().HasIndex(r => r.Token).IsUnique();
        b.Entity<EventFeedbackRecipient>().HasIndex(r => new { r.EventId, r.RegistrationId }).IsUnique();
        b.Entity<EventFeedbackRecipient>().HasOne(r => r.Event).WithMany()
            .HasForeignKey(r => r.EventId).OnDelete(DeleteBehavior.Cascade);
        // NoAction avoids a second cascade path from Event (which already cascades to registrations).
        b.Entity<EventFeedbackRecipient>().HasOne(r => r.Registration).WithMany()
            .HasForeignKey(r => r.RegistrationId).OnDelete(DeleteBehavior.NoAction);
        // Same soft-delete filter as the registration it belongs to.
        b.Entity<EventFeedbackRecipient>().HasQueryFilter(r => r.Registration!.DeletedAt == null);

        // All timestamps are generated by the database server (GETUTCDATE()) so
        // the DB clock is always the authoritative source — immune to app-server drift.
        b.Entity<Registration>()
            .Property(r => r.RegisteredAt)
            .HasDefaultValueSql("GETUTCDATE()")
            .ValueGeneratedOnAdd();

        b.Entity<User>()
            .Property(u => u.CreatedAt)
            .HasDefaultValueSql("GETUTCDATE()")
            .ValueGeneratedOnAdd();

        b.Entity<Event>()
            .Property(e => e.CreatedAt)
            .HasDefaultValueSql("GETUTCDATE()")
            .ValueGeneratedOnAdd();

        b.Entity<Invitation>()
            .Property(i => i.SentAt)
            .HasDefaultValueSql("GETUTCDATE()")
            .ValueGeneratedOnAdd();

        b.Entity<Feedback>()
            .Property(f => f.CreatedAt)
            .HasDefaultValueSql("GETUTCDATE()")
            .ValueGeneratedOnAdd();

        // Activities: everything cascades from the activity only. Links between its own rows are
        // NoAction (SQL Server refuses a second cascade path); removing a participant deletes its
        // votes in code. RaffleDraw keeps plain ParticipantId / PrizeId (no FK): it is a record.
        b.Entity<Activity>().Property(a => a.CreatedAt).HasDefaultValueSql("GETUTCDATE()").ValueGeneratedOnAdd();
        b.Entity<ActivityParticipant>().HasOne(p => p.Activity).WithMany(a => a.Participants)
            .HasForeignKey(p => p.ActivityId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<ActivityParticipant>().HasOne(p => p.User).WithMany()
            .HasForeignKey(p => p.UserId).OnDelete(DeleteBehavior.NoAction);
        b.Entity<ActivityParticipant>().HasIndex(p => new { p.ActivityId, p.Email }).IsUnique();
        b.Entity<ActivityParticipant>().HasIndex(p => p.Token).IsUnique();
        b.Entity<RafflePrize>().HasOne(p => p.Activity).WithMany(a => a.Prizes)
            .HasForeignKey(p => p.ActivityId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<RaffleDraw>().HasOne(d => d.Activity).WithMany()
            .HasForeignKey(d => d.ActivityId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<RaffleDraw>().HasIndex(d => new { d.ActivityId, d.DrawnAt });
        b.Entity<RaffleDraw>().Property(d => d.DrawnAt).HasDefaultValueSql("GETUTCDATE()").ValueGeneratedOnAdd();
        b.Entity<NominationVote>().HasOne(v => v.Activity).WithMany()
            .HasForeignKey(v => v.ActivityId).OnDelete(DeleteBehavior.Cascade);
        b.Entity<NominationVote>().HasOne<ActivityParticipant>().WithMany()
            .HasForeignKey(v => v.VoterParticipantId).OnDelete(DeleteBehavior.NoAction);
        b.Entity<NominationVote>().HasOne<ActivityParticipant>().WithMany()
            .HasForeignKey(v => v.NomineeParticipantId).OnDelete(DeleteBehavior.NoAction);
        b.Entity<NominationVote>().HasIndex(v => new { v.VoterParticipantId, v.NomineeParticipantId }).IsUnique();
        b.Entity<NominationVote>().HasIndex(v => new { v.ActivityId, v.NomineeParticipantId });
        b.Entity<NominationVote>().Property(v => v.CreatedAt).HasDefaultValueSql("GETUTCDATE()").ValueGeneratedOnAdd();
    }
}
