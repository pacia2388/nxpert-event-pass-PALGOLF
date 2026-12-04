import { Injectable, inject } from '@angular/core';
import {
  HttpClient,
  HttpContext,
  HttpHeaders,
  HttpParams,
  HttpResponse,
} from '@angular/common/http';
import { Observable } from 'rxjs';
import { API_BASE } from './config';
import { SKIP_ERROR_TOAST } from './error.interceptor';
import { CalendarEvent } from './calendar.util';
import {
  AdminUserUpsert,
  AppSettingsDto,
  PhoneCountry,
  MobileProvider,
  AuthResponse,
  AttendeeDto,
  EventAttendanceSummary,
  CheckInOptions,
  CheckInImageAttendee,
  CheckInImageSettings,
  InvitationMessageRequest,
  InvitationMessageResult,
  InvitationEmail,
  CheckInResult,
  Voucher,
  ClaimKitResult,
  ConfirmResult,
  CancelRegistrationsResult,
  ContactDto,
  DashboardSummary,
  EventChapterBreakdown,
  EventSubEventBreakdown,
  MealBoardDto,
  MealScanResult,
  MealScanTally,
  MealStubBoardDto,
  MealStubDetailDto,
  MealStubScanResult,
  StubIdsResult,
  RedeemMealDayResult,
  RedeemMealsResult,
  RedeemStubsResult,
  UnredeemMealDayResult,
  UnredeemMealsResult,
  UnredeemStubsResult,
  EventDto,
  EventFeedbackSummary,
  FeedbackCampaign,
  PublicFeedback,
  PublicFeedbackAnswer,
  EventUpsert,
  FeedbackDto,
  ManualCheckInResult,
  OfflineBundle,
  UnclaimKitResult,
  OfflineRegSyncResult,
  ProfileDto,
  ProfileUpdate,
  PublicRegistrationForm,
  RegisterResult,
  RegistrationDto,
  RegistrationFormDto,
  SyncCheckInResult,
  TeamDetailDto,
  TeamDto,
  TeamMemberAddResult,
  TeamMemberCreate,
  TeamCandidate,
  TeamRegistrationNoticeResult,
  TeamRegistrationPrefill,
  TeamUpsert,
  UserDto,
  UserImportRow,
  UserImportResult,
  InboxMailDto,
  MailPlanDto,
  MailPlanOptions,
  MailPlanRecipientDto,
  MailPlanSaveRequest,
  MailPlanSendDto,
  MailLimits,
  Activity,
  ActivityKind,
  ActivityListItem,
  ActivityParticipant,
  ActivityUpdate,
  ExternalParticipantRequest,
  NominationLive,
  NominationResultPlace,
  ParticipantAddResult,
  PublicNomination,
  RaffleDraw,
  RafflePrize,
  RaffleSpinResult,
} from './models';

/** Viber broadcast outcome: numbers reached by Viber, registrants emailed instead, numbers not reached. */
export interface ViberBroadcastResult {
  sent: number;
  emailed: number;
  failed: number;
  message: string;
}
@Injectable({ providedIn: 'root' })
export class ApiService {
  private http = inject(HttpClient);

  private url(path: string) {
    return `${API_BASE}${path}`;
  }

  // ---- Events ----
  listEvents(): Observable<EventDto[]> {
    return this.http.get<EventDto[]>(this.url('/api/events'));
  }
  getEvent(id: number): Observable<EventDto> {
    return this.http.get<EventDto>(this.url(`/api/events/${id}`));
  }
  // Events overlapping [from, to) (yyyy-MM-dd, Philippine time, at most 93 days) for the calendar.
  calendar(from: string, to: string): Observable<{ timeZone: string; events: CalendarEvent[] }> {
    return this.http.get<{ timeZone: string; events: CalendarEvent[] }>(this.url('/api/calendar'), {
      params: { from, to },
    });
  }
  getPublicEvent(slug: string): Observable<EventDto> {
    return this.http.get<EventDto>(this.url(`/api/events/public/${slug}`));
  }
  uploadPresentationImage(image: File): Observable<{ file: string }> {
    return this.http.post<{ file: string }>(this.url('/api/events/presentation-images'), image);
  }
  getPresentationImage(file: string): Observable<Blob> {
    return this.http.get(this.url('/api/events/presentation-images/' + encodeURIComponent(file)), {
      responseType: 'blob',
      context: new HttpContext().set(SKIP_ERROR_TOAST, true),
    });
  }
  browseEvents(): Observable<EventDto[]> {
    return this.http.get<EventDto[]>(this.url('/api/events/browse'));
  }
  // ---- Offline ----
  /**
   * The event's local bundle. since = the saved copy's generatedAt (changes only); etag = the
   * saved copy's version (unchanged → 304, an error here); photos = photos inline. No error toast:
   * it runs in the background and a failure keeps the saved copy.
   */
  getOfflineBundle(
    eventId: number,
    opts: { since?: string | null; etag?: string | null; photos?: boolean } = {},
  ): Observable<HttpResponse<OfflineBundle>> {
    let params = new HttpParams();
    if (opts.since) params = params.set('since', opts.since);
    if (opts.photos) params = params.set('photos', 'true');
    const headers = opts.etag ? new HttpHeaders({ 'If-None-Match': opts.etag }) : undefined;
    return this.http.get<OfflineBundle>(this.url(`/api/events/${eventId}/offline-bundle`), {
      params,
      headers,
      observe: 'response',
      context: new HttpContext().set(SKIP_ERROR_TOAST, true),
    });
  }
  /** Bundle photos by key ("u{userId}", "g{token}", "banner"); at most 100 per call. */
  getOfflinePhotos(eventId: number, keys: string[]): Observable<Record<string, string>> {
    let params = new HttpParams();
    for (const k of keys) params = params.append('keys', k);
    return this.http.get<Record<string, string>>(
      this.url(`/api/events/${eventId}/offline-photos`),
      {
        params,
        context: new HttpContext().set(SKIP_ERROR_TOAST, true),
      },
    );
  }
  syncCheckIns(items: { token: string; checkedInAt: string }[]): Observable<SyncCheckInResult> {
    return this.http.post<SyncCheckInResult>(this.url('/api/checkin/sync'), { items });
  }
  syncOfflineRegistrations(
    slug: string,
    items: {
      fullName: string;
      senateNo?: string | null;
      email: string | null;
      phone: string | null;
      notificationChannel: string;
      sessionIds: number[];
      responses: Record<string, string>;
      registeredAt: string;
      facePhoto?: string | null;
      displayPicture?: string | null;
    }[],
  ): Observable<OfflineRegSyncResult> {
    return this.http.post<OfflineRegSyncResult>(this.url('/api/registrations/offline-sync'), {
      slug,
      items,
    });
  }
  createEvent(body: EventUpsert): Observable<EventDto> {
    return this.http.post<EventDto>(this.url('/api/events'), body);
  }
  updateEvent(id: number, body: EventUpsert): Observable<EventDto> {
    return this.http.put<EventDto>(this.url(`/api/events/${id}`), body);
  }
  deleteEvent(id: number): Observable<void> {
    return this.http.delete<void>(this.url(`/api/events/${id}`));
  }
  closeEvent(id: number): Observable<EventDto> {
    return this.http.post<EventDto>(this.url(`/api/events/${id}/close`), {});
  }
  reopenEvent(id: number): Observable<EventDto> {
    return this.http.post<EventDto>(this.url(`/api/events/${id}/reopen`), {});
  }
  viberRecipientCount(eventId: number): Observable<{ count: number }> {
    return this.http.get<{ count: number }>(this.url(`/api/events/${eventId}/viber-recipients`));
  }
  viberBroadcast(
    eventId: number,
    message: string,
    fallbackToEmail: boolean,
    broadcastId: string,
  ): Observable<ViberBroadcastResult> {
    return this.http.post<ViberBroadcastResult>(
      this.url(`/api/events/${eventId}/viber-broadcast`),
      { message, fallbackToEmail, broadcastId },
    );
  }

  // ---- Registrations ----
  myRegistrations(): Observable<RegistrationDto[]> {
    return this.http.get<RegistrationDto[]>(this.url('/api/registrations/mine'));
  }
  registerForEvent(
    eventId: number,
    sessionIds: number[] = [],
    responses: Record<string, string> = {},
  ): Observable<RegisterResult> {
    return this.http.post<RegisterResult>(this.url('/api/registrations'), {
      eventId,
      sessionIds,
      responses,
    });
  }
  guestRegister(
    slug: string,
    body: {
      fullName: string;
      senateNo?: string | null;
      email?: string | null;
      phone?: string | null;
      notificationChannel?: string | null;
      sessionIds?: number[];
      responses?: Record<string, string>;
      facePhoto?: string | null;
      displayPicture?: string | null;
    },
  ): Observable<RegisterResult> {
    return this.http.post<RegisterResult>(this.url(`/api/registrations/guest/${slug}`), body);
  }
  getRegistrationForm(registrationId: number): Observable<RegistrationFormDto> {
    return this.http.get<RegistrationFormDto>(
      this.url(`/api/registrations/${registrationId}/form`),
    );
  }
  updateRegistrationResponses(
    registrationId: number,
    responses: Record<string, string>,
  ): Observable<{ message: string }> {
    return this.http.put<{ message: string }>(
      this.url(`/api/registrations/${registrationId}/responses`),
      { responses },
    );
  }
  resendPass(registrationId: number): Observable<{ message: string }> {
    return this.http.post<{ message: string }>(
      this.url(`/api/registrations/${registrationId}/resend-pass`),
      {},
    );
  }
  // ---- Public (token magic-link) response editing — no account needed ----
  getPublicRegistration(token: string): Observable<PublicRegistrationForm> {
    return this.http.get<PublicRegistrationForm>(this.url(`/api/registrations/public/${token}`));
  }
  // `identity` (guests only) also updates the registrant's name / email / mobile.
  updatePublicResponses(
    token: string,
    responses: Record<string, string>,
    identity?: { fullName: string; email: string; phone: string },
  ): Observable<{ message: string }> {
    return this.http.put<{ message: string }>(
      this.url(`/api/registrations/public/${token}/responses`),
      { responses, ...identity },
    );
  }
  // Public recovery: email/Viber the registrant their edit link for this event.
  requestEditLink(slug: string, contact: string): Observable<{ message: string }> {
    return this.http.post<{ message: string }>(
      this.url(`/api/registrations/public/${slug}/edit-link`),
      { contact },
    );
  }
  // Public recovery (ID No. + registered name): returns the edit token on a verified match.
  resolveEditToken(slug: string, senateNo: string, name: string): Observable<{ token: string }> {
    return this.http.post<{ token: string }>(
      this.url(`/api/registrations/public/${slug}/edit-token`),
      { senateNo, name },
    );
  }
  cancelRegistration(registrationId: number): Observable<void> {
    return this.http.delete<void>(this.url(`/api/registrations/${registrationId}`));
  }

  // ---- Self-service profile ----
  getMyProfile(): Observable<ProfileDto> {
    return this.http.get<ProfileDto>(this.url('/api/auth/me'));
  }
  updateMyProfile(body: ProfileUpdate): Observable<AuthResponse> {
    return this.http.put<AuthResponse>(this.url('/api/auth/me'), body);
  }

  // ---- Feedback ----
  myFeedback(eventId: number): Observable<FeedbackDto | null> {
    return this.http.get<FeedbackDto | null>(this.url(`/api/events/${eventId}/feedback/mine`));
  }
  submitFeedback(
    eventId: number,
    rating: number,
    comment: string | null,
    isAnonymous = false,
  ): Observable<FeedbackDto> {
    return this.http.post<FeedbackDto>(this.url(`/api/events/${eventId}/feedback`), {
      rating,
      comment,
      isAnonymous,
    });
  }
  feedbackSummary(eventId: number): Observable<EventFeedbackSummary> {
    return this.http.get<EventFeedbackSummary>(this.url(`/api/events/${eventId}/feedback`));
  }
  updateFeedbackAutomation(eventId: number, enabled: boolean): Observable<FeedbackCampaign> {
    return this.http.put<FeedbackCampaign>(this.url(`/api/events/${eventId}/feedback/automation`), {
      enabled,
    });
  }
  retryFeedbackAutomation(eventId: number): Observable<{ sent: number }> {
    return this.http.post<{ sent: number }>(
      this.url(`/api/events/${eventId}/feedback/automation/retry`),
      {},
    );
  }
  // Sends the feedback link again to confirmed registrants who have not answered yet.
  sendFeedbackLinks(eventId: number): Observable<{ sent: number }> {
    return this.http.post<{ sent: number }>(
      this.url(`/api/events/${eventId}/feedback/automation/send`),
      {},
    );
  }
  // Public one-time feedback link (no sign-in).
  publicFeedback(token: string): Observable<PublicFeedback> {
    return this.http.get<PublicFeedback>(this.url(`/api/feedback/${encodeURIComponent(token)}`));
  }
  submitPublicFeedback(
    token: string,
    answer: PublicFeedbackAnswer,
  ): Observable<{ message: string }> {
    return this.http.post<{ message: string }>(
      this.url(`/api/feedback/${encodeURIComponent(token)}`),
      answer,
    );
  }

  // ---- Dashboard ----
  dashboard(): Observable<DashboardSummary> {
    return this.http.get<DashboardSummary>(this.url('/api/dashboard/summary'));
  }
  chapterBreakdown(eventId: number): Observable<EventChapterBreakdown> {
    return this.http.get<EventChapterBreakdown>(
      this.url(`/api/dashboard/chapter-breakdown?eventId=${eventId}`),
    );
  }
  subEventBreakdown(eventId: number): Observable<EventSubEventBreakdown> {
    return this.http.get<EventSubEventBreakdown>(
      this.url(`/api/dashboard/subevent-breakdown?eventId=${eventId}`),
    );
  }

  // ---- Contacts + invitations ----
  listContacts(): Observable<ContactDto[]> {
    return this.http.get<ContactDto[]>(this.url('/api/contacts'));
  }
  // Composed invitation with To / CC and inline images; errors are explained by the composer.
  sendInvitationMessage(
    eventId: number,
    message: InvitationMessageRequest,
    files: File[] = [],
  ): Observable<InvitationMessageResult> {
    return this.http.post<InvitationMessageResult>(
      this.url(`/api/events/${eventId}/invitations/compose`),
      mailForm(message, files),
      {
        context: new HttpContext().set(SKIP_ERROR_TOAST, true),
      },
    );
  }
  invitationEmailHistory(eventId: number): Observable<InvitationEmail[]> {
    return this.http.get<InvitationEmail[]>(this.url(`/api/events/${eventId}/invitations/emails`), {
      context: new HttpContext().set(SKIP_ERROR_TOAST, true),
    });
  }
  invitationEmail(eventId: number, id: number): Observable<InvitationEmail> {
    return this.http.get<InvitationEmail>(
      this.url(`/api/events/${eventId}/invitations/emails/${id}`),
      {
        context: new HttpContext().set(SKIP_ERROR_TOAST, true),
      },
    );
  }
  updateInvitationEmail(
    eventId: number,
    id: number,
    message: InvitationMessageRequest & { version: string },
    files: File[] = [],
    keepAttachments: string[] = [],
  ): Observable<InvitationMessageResult> {
    return this.http.put<InvitationMessageResult>(
      this.url(`/api/events/${eventId}/invitations/emails/${id}`),
      mailForm({ ...message, keepAttachments }, files),
      {
        context: new HttpContext().set(SKIP_ERROR_TOAST, true),
      },
    );
  }
  cancelInvitationEmail(eventId: number, id: number, version: string): Observable<void> {
    return this.http.post<void>(
      this.url(`/api/events/${eventId}/invitations/emails/${id}/cancel`),
      { version },
      {
        context: new HttpContext().set(SKIP_ERROR_TOAST, true),
      },
    );
  }
  // Pasted web image whose site blocks the browser from reading it; the API copies it (admins).
  pastedImage(url: string): Observable<Blob> {
    return this.http.post(
      this.url('/api/pasted-images'),
      { url },
      {
        responseType: 'blob',
        context: new HttpContext().set(SKIP_ERROR_TOAST, true),
      },
    );
  }
  // ---- Mail planner (admins) ----
  mailPlans(): Observable<MailPlanDto[]> {
    return this.http.get<MailPlanDto[]>(this.url('/api/mail-plans'));
  }
  mailPlan(id: number): Observable<MailPlanDto> {
    return this.http.get<MailPlanDto>(this.url(`/api/mail-plans/${id}`));
  }
  mailPlanOptions(): Observable<MailPlanOptions> {
    return this.http.get<MailPlanOptions>(this.url('/api/mail-plans/options'));
  }
  saveMailEventName(name: string): Observable<{ name: string }> {
    return this.http.post<{ name: string }>(this.url('/api/mail-plans/event-names'), { name });
  }
  saveMailCc(email: string): Observable<{ email: string }> {
    return this.http.post<{ email: string }>(this.url('/api/mail-plans/saved-cc'), { email });
  }
  forgetMailCc(email: string): Observable<void> {
    return this.http.delete<void>(this.url('/api/mail-plans/saved-cc'), { params: { email } });
  }
  // Validation errors are shown by the plan dialog, which stays open.
  createMailPlan(plan: MailPlanSaveRequest, files: File[] = []): Observable<MailPlanDto> {
    return this.http.post<MailPlanDto>(this.url('/api/mail-plans'), mailForm(plan, files), {
      context: new HttpContext().set(SKIP_ERROR_TOAST, true),
    });
  }
  updateMailPlan(
    id: number,
    plan: MailPlanSaveRequest,
    files: File[] = [],
  ): Observable<MailPlanDto> {
    return this.http.put<MailPlanDto>(this.url(`/api/mail-plans/${id}`), mailForm(plan, files), {
      context: new HttpContext().set(SKIP_ERROR_TOAST, true),
    });
  }
  // Expands *@domain to the active users of that domain (receiver chips).
  expandMailDomain(pattern: string): Observable<string[]> {
    return this.http.get<string[]>(this.url('/api/mail-plans/expand'), { params: { pattern } });
  }
  deleteMailPlan(id: number): Observable<void> {
    return this.http.delete<void>(this.url(`/api/mail-plans/${id}`));
  }
  mailPlanSendBody(sendId: number): Observable<{ bodyHtml: string }> {
    return this.http.get<{ bodyHtml: string }>(this.url(`/api/mail-plans/sends/${sendId}/body`));
  }
  mailPlanSendRecipients(
    sendId: number,
    channel: 'email' | 'viber',
  ): Observable<MailPlanRecipientDto[]> {
    return this.http.get<MailPlanRecipientDto[]>(
      this.url(`/api/mail-plans/sends/${sendId}/recipients/${channel}`),
    );
  }
  deleteMailPlanSend(sendId: number): Observable<{ planDeleted: boolean }> {
    return this.http.delete<{ planDeleted: boolean }>(this.url(`/api/mail-plans/sends/${sendId}`));
  }
  sendMailPlanNow(sendId: number): Observable<MailPlanSendDto> {
    return this.http.post<MailPlanSendDto>(
      this.url(`/api/mail-plans/sends/${sendId}/send-now`),
      {},
    );
  }
  retryMailPlanSend(sendId: number): Observable<MailPlanSendDto> {
    return this.http.post<MailPlanSendDto>(this.url(`/api/mail-plans/sends/${sendId}/retry`), {});
  }

  // ---- Mail planner inbox (every signed-in user) ----
  mailInbox(): Observable<InboxMailDto[]> {
    return this.http.get<InboxMailDto[]>(this.url('/api/mail-inbox'));
  }
  mailInboxBody(id: number): Observable<{ bodyHtml: string }> {
    return this.http.get<{ bodyHtml: string }>(this.url(`/api/mail-inbox/${id}/body`));
  }
  setMailReminder(id: number, remindAt: Date | null): Observable<InboxMailDto> {
    return this.http.put<InboxMailDto>(this.url(`/api/mail-inbox/${id}/reminder`), {
      remindAt: remindAt?.toISOString() ?? null,
    });
  }
  snoozeMailReminder(id: number): Observable<InboxMailDto> {
    return this.http.post<InboxMailDto>(this.url(`/api/mail-inbox/${id}/snooze`), {});
  }
  markMailDone(id: number): Observable<InboxMailDto> {
    return this.http.post<InboxMailDto>(this.url(`/api/mail-inbox/${id}/done`), {});
  }

  sendInvites(
    eventId: number,
    emails: string[],
  ): Observable<{ sent: number; registerUrl: string }> {
    return this.http.post<{ sent: number; registerUrl: string }>(
      this.url(`/api/events/${eventId}/invitations`),
      { emails },
    );
  }

  // ---- Attendance ----
  attendance(eventId: number): Observable<AttendeeDto[]> {
    return this.http.get<AttendeeDto[]>(this.url(`/api/events/${eventId}/attendance`));
  }
  checkInImageAttendees(
    eventId: number,
    registrationIds: number[],
  ): Observable<CheckInImageAttendee[]> {
    return this.http.post<CheckInImageAttendee[]>(
      this.url(`/api/events/${eventId}/attendance/check-in-images/selection`),
      { registrationIds },
    );
  }
  setAttendeeCheckInImage(
    eventId: number,
    registrationId: number,
    image: File,
  ): Observable<CheckInImageSettings> {
    return this.http.put<CheckInImageSettings>(
      this.url(`/api/events/${eventId}/attendance/${registrationId}/check-in-image`),
      image,
      { context: new HttpContext().set(SKIP_ERROR_TOAST, true) },
    );
  }
  removeAttendeeCheckInImage(
    eventId: number,
    registrationId: number,
  ): Observable<CheckInImageSettings> {
    return this.http.delete<CheckInImageSettings>(
      this.url(`/api/events/${eventId}/attendance/${registrationId}/check-in-image`),
      { context: new HttpContext().set(SKIP_ERROR_TOAST, true) },
    );
  }
  setAttendeeCheckInOverlay(
    eventId: number,
    registrationId: number,
    showOverlay: boolean,
  ): Observable<CheckInImageSettings> {
    return this.http.put<CheckInImageSettings>(
      this.url(`/api/events/${eventId}/attendance/${registrationId}/check-in-overlay`),
      { showOverlay },
      { context: new HttpContext().set(SKIP_ERROR_TOAST, true) },
    );
  }
  // Scanner totals; polled in the background, so failures are reported inline, not as toasts.
  attendanceSummary(eventId: number): Observable<EventAttendanceSummary> {
    return this.http.get<EventAttendanceSummary>(
      this.url(`/api/events/${eventId}/attendance/summary`),
      {
        context: new HttpContext().set(SKIP_ERROR_TOAST, true),
      },
    );
  }
  // Admin: soft-delete an attendee — the pass stops working, the registration history is kept.
  deleteAttendee(eventId: number, registrationId: number): Observable<void> {
    return this.http.delete<void>(this.url(`/api/events/${eventId}/attendance/${registrationId}`));
  }
  getAttendeePass(
    eventId: number,
    registrationId: number,
  ): Observable<{
    token: string;
    email: string | null;
    confirmedAt: string | null;
  }> {
    return this.http.get<{ token: string; email: string | null; confirmedAt: string | null }>(
      this.url(`/api/events/${eventId}/attendance/${registrationId}/pass`),
    );
  }
  // Re-email a confirmed attendee's pass to their registered address (ignores the Viber preference).
  resendAttendeePass(eventId: number, registrationId: number): Observable<{ message: string }> {
    return this.http.post<{ message: string }>(
      this.url(`/api/events/${eventId}/attendance/${registrationId}/resend-pass`),
      {},
    );
  }
  // Admin: remove pending registrations (confirmed / checked-in ones are skipped server-side).
  cancelRegistrations(
    eventId: number,
    registrationIds: number[],
  ): Observable<CancelRegistrationsResult> {
    return this.http.post<CancelRegistrationsResult>(
      this.url(`/api/events/${eventId}/attendance/cancel`),
      { registrationIds },
    );
  }

  confirmRegistrations(eventId: number, registrationIds: number[]): Observable<ConfirmResult> {
    return this.http.post<ConfirmResult>(this.url(`/api/events/${eventId}/attendance/confirm`), {
      registrationIds,
    });
  }
  manualCheckIn(eventId: number, registrationIds: number[]): Observable<ManualCheckInResult> {
    return this.http.post<ManualCheckInResult>(
      this.url(`/api/events/${eventId}/attendance/checkin`),
      {
        registrationIds,
      },
    );
  }
  claimKit(
    eventId: number,
    registrationIds: number[],
    claimedBy: string | null,
    selfClaimed: boolean,
  ): Observable<ClaimKitResult> {
    return this.http.post<ClaimKitResult>(this.url(`/api/events/${eventId}/attendance/claim-kit`), {
      registrationIds,
      claimedBy,
      selfClaimed,
    });
  }
  unclaimKit(eventId: number, registrationIds: number[]): Observable<UnclaimKitResult> {
    return this.http.post<UnclaimKitResult>(
      this.url(`/api/events/${eventId}/attendance/unclaim-kit`),
      {
        registrationIds,
      },
    );
  }
  redeemMeals(
    eventId: number,
    registrationIds: number[],
    redeemedBy: string | null,
    selfClaimed: boolean,
  ): Observable<RedeemMealsResult> {
    return this.http.post<RedeemMealsResult>(
      this.url(`/api/events/${eventId}/attendance/redeem-meals`),
      {
        registrationIds,
        redeemedBy,
        selfClaimed,
      },
    );
  }
  unredeemMeals(eventId: number, registrationIds: number[]): Observable<UnredeemMealsResult> {
    return this.http.post<UnredeemMealsResult>(
      this.url(`/api/events/${eventId}/attendance/unredeem-meals`),
      {
        registrationIds,
      },
    );
  }
  redeemMealByToken(token: string, day?: number | null): Observable<MealScanResult> {
    return this.http.post<MealScanResult>(this.url('/api/checkin/redeem-meals'), {
      token,
      day: day ?? null,
    });
  }
  mealBoard(eventId: number): Observable<MealBoardDto> {
    return this.http.get<MealBoardDto>(this.url(`/api/events/${eventId}/attendance/meal-board`));
  }
  redeemMealDay(
    eventId: number,
    registrationIds: number[],
    day: number,
    redeemedBy: string | null,
    selfClaimed: boolean,
  ): Observable<RedeemMealDayResult> {
    return this.http.post<RedeemMealDayResult>(
      this.url(`/api/events/${eventId}/attendance/redeem-meal-day`),
      {
        registrationIds,
        day,
        redeemedBy,
        selfClaimed,
      },
    );
  }
  unredeemMealDay(
    eventId: number,
    registrationIds: number[],
    day: number,
  ): Observable<UnredeemMealDayResult> {
    return this.http.post<UnredeemMealDayResult>(
      this.url(`/api/events/${eventId}/attendance/unredeem-meal-day`),
      {
        registrationIds,
        day,
      },
    );
  }
  // Individually-issued meal stubs. Redemption is open to merchants (meal-scan controller).
  redeemMealStub(code: string): Observable<MealStubScanResult> {
    return this.http.post<MealStubScanResult>(this.url('/api/meal-scan/redeem'), { code });
  }
  // The current merchant's all-time redemption tally (count + value), across all sessions.
  mealScanTally(): Observable<MealScanTally> {
    return this.http.get<MealScanTally>(this.url('/api/meal-scan/my-tally'));
  }
  mealStubBoard(eventId: number): Observable<MealStubBoardDto> {
    return this.http.get<MealStubBoardDto>(
      this.url(`/api/events/${eventId}/attendance/meal-stubs`),
    );
  }
  // Segregated per-stub list (each stub, with the merchant who redeemed it).
  mealStubList(eventId: number): Observable<MealStubDetailDto[]> {
    return this.http.get<MealStubDetailDto[]>(
      this.url(`/api/events/${eventId}/attendance/meal-stub-list`),
    );
  }
  redeemStubIds(
    eventId: number,
    stubIds: number[],
    redeemedBy: string | null,
    selfClaimed: boolean,
  ): Observable<StubIdsResult> {
    return this.http.post<StubIdsResult>(
      this.url(`/api/events/${eventId}/attendance/redeem-stub-ids`),
      {
        stubIds,
        redeemedBy,
        selfClaimed,
      },
    );
  }
  unredeemStubIds(eventId: number, stubIds: number[]): Observable<StubIdsResult> {
    return this.http.post<StubIdsResult>(
      this.url(`/api/events/${eventId}/attendance/unredeem-stub-ids`),
      {
        stubIds,
        redeemedBy: null,
        selfClaimed: false,
      },
    );
  }
  redeemStubs(
    eventId: number,
    registrationIds: number[],
    redeemedBy: string | null,
    selfClaimed: boolean,
  ): Observable<RedeemStubsResult> {
    return this.http.post<RedeemStubsResult>(
      this.url(`/api/events/${eventId}/attendance/redeem-stubs`),
      {
        registrationIds,
        redeemedBy,
        selfClaimed,
      },
    );
  }
  unredeemStubs(eventId: number, registrationIds: number[]): Observable<UnredeemStubsResult> {
    return this.http.post<UnredeemStubsResult>(
      this.url(`/api/events/${eventId}/attendance/unredeem-stubs`),
      {
        registrationIds,
      },
    );
  }
  exportUrl(eventId: number): string {
    return this.url(`/api/events/${eventId}/attendance/export`);
  }
  exportCsv(eventId: number): Observable<Blob> {
    return this.http.get(this.url(`/api/events/${eventId}/attendance/export`), {
      responseType: 'blob',
    });
  }

  // ---- App settings (admin) ----
  getSettings(): Observable<AppSettingsDto> {
    return this.http.get<AppSettingsDto>(this.url('/api/settings'));
  }
  updateSettings(ccEmails: string[], mobileProvider: MobileProvider): Observable<AppSettingsDto> {
    return this.http.put<AppSettingsDto>(this.url('/api/settings'), { ccEmails, mobileProvider });
  }
  // Inline-image limits of the message editors (admin).
  getMailLimits(): Observable<MailLimits> {
    return this.http.get<MailLimits>(this.url('/api/settings/mail-limits'));
  }
  // Public: which service carries mobile messages, for channel labels.
  getMobileChannel(): Observable<{ mobileProvider: MobileProvider }> {
    return this.http.get<{ mobileProvider: MobileProvider }>(
      this.url('/api/settings/mobile-channel'),
    );
  }

  // ---- Phone countries (list is public; add/remove admin) ----
  getPhoneCountries(): Observable<PhoneCountry[]> {
    return this.http.get<PhoneCountry[]>(this.url('/api/phone-countries'));
  }
  addPhoneCountry(countryCode: string): Observable<PhoneCountry> {
    return this.http.post<PhoneCountry>(this.url('/api/phone-countries'), { countryCode });
  }
  setPhoneCountryChannels(id: number, viber: boolean, sms: boolean): Observable<PhoneCountry> {
    return this.http.put<PhoneCountry>(this.url(`/api/phone-countries/${id}`), { viber, sms });
  }
  removePhoneCountry(id: number): Observable<void> {
    return this.http.delete<void>(this.url(`/api/phone-countries/${id}`));
  }

  // ---- Check-in ----
  checkIn(token: string, opts: CheckInOptions = {}): Observable<CheckInResult> {
    return this.http.post<CheckInResult>(this.url('/api/checkin'), { token, ...opts });
  }
  // Switch the event's verify-only mode (applies to every scanner of the event).
  setVerifyOnly(eventId: number, enabled: boolean): Observable<{ enabled: boolean }> {
    return this.http.put<{ enabled: boolean }>(
      this.url(`/api/checkin/events/${eventId}/verify-only`),
      {
        enabled,
      },
    );
  }
  // Facial recognition identified a user → check them in for this event.
  checkInUser(
    eventId: number,
    userId: number,
    opts: Omit<CheckInOptions, 'eventId'> = {},
  ): Observable<CheckInResult> {
    return this.http.post<CheckInResult>(this.url('/api/checkin/user'), {
      eventId,
      userId,
      ...opts,
    });
  }

  // ---- User master (admin) ----
  listUsers(): Observable<UserDto[]> {
    return this.http.get<UserDto[]>(this.url('/api/users'));
  }
  getUser(id: number): Observable<UserDto> {
    return this.http.get<UserDto>(this.url(`/api/users/${id}`));
  }
  createUser(body: AdminUserUpsert): Observable<UserDto> {
    return this.http.post<UserDto>(this.url('/api/users'), body);
  }
  // Bulk-create accounts from a spreadsheet upload (each account gets a set-password link).
  importUsers(rows: UserImportRow[]): Observable<UserImportResult> {
    return this.http.post<UserImportResult>(this.url('/api/users/import'), { rows });
  }
  updateUser(id: number, body: AdminUserUpsert): Observable<UserDto> {
    return this.http.put<UserDto>(this.url(`/api/users/${id}`), body);
  }
  deactivateUser(id: number): Observable<void> {
    return this.http.post<void>(this.url(`/api/users/${id}/deactivate`), {});
  }
  reactivateUser(id: number): Observable<void> {
    return this.http.post<void>(this.url(`/api/users/${id}/reactivate`), {});
  }
  /** Sends a fresh single-use set-password link to the user. */
  sendPasswordLink(id: number): Observable<{ message: string }> {
    return this.http.post<{ message: string }>(this.url(`/api/users/${id}/password-link`), {});
  }
  // ---- Teams (admin) ----
  listTeams(): Observable<TeamDto[]> {
    return this.http.get<TeamDto[]>(this.url('/api/teams'));
  }
  getTeam(id: number): Observable<TeamDetailDto> {
    return this.http.get<TeamDetailDto>(this.url(`/api/teams/${id}`));
  }
  createTeam(body: TeamUpsert): Observable<TeamDetailDto> {
    return this.http.post<TeamDetailDto>(this.url('/api/teams'), body);
  }
  updateTeam(id: number, body: TeamUpsert): Observable<TeamDetailDto> {
    return this.http.put<TeamDetailDto>(this.url(`/api/teams/${id}`), body);
  }
  deleteTeam(id: number): Observable<void> {
    return this.http.delete<void>(this.url(`/api/teams/${id}`));
  }
  addTeamMember(teamId: number, userId: number): Observable<TeamMemberAddResult> {
    return this.http.post<TeamMemberAddResult>(this.url(`/api/teams/${teamId}/members`), {
      userId,
    });
  }
  removeTeamMember(teamId: number, userId: number): Observable<void> {
    return this.http.delete<void>(this.url(`/api/teams/${teamId}/members/${userId}`));
  }

  // ---- Teams (Captain) ----
  // null when no team has been assigned to this Captain yet (204).
  getMyTeam(): Observable<TeamDetailDto | null> {
    return this.http.get<TeamDetailDto | null>(this.url('/api/teams/mine'));
  }
  addMyTeamMember(body: TeamMemberCreate): Observable<TeamMemberAddResult> {
    return this.http.post<TeamMemberAddResult>(this.url('/api/teams/mine/members'), body);
  }
  findTeamCandidates(email: string): Observable<TeamCandidate[]> {
    return this.http.get<TeamCandidate[]>(this.url('/api/teams/mine/candidates'), {
      params: { email },
    });
  }
  removeMyTeamMember(userId: number): Observable<void> {
    return this.http.delete<void>(this.url(`/api/teams/mine/members/${userId}`));
  }
  sendTeamRegistrationNotice(userIds: number[]): Observable<TeamRegistrationNoticeResult> {
    return this.http.post<TeamRegistrationNoticeResult>(
      this.url('/api/teams/mine/registration-notice'),
      { userIds },
    );
  }
  // Team registration link (anonymous): pre-fill, then complete the account the Captain created.
  getTeamRegistration(token: string): Observable<TeamRegistrationPrefill> {
    return this.http.get<TeamRegistrationPrefill>(
      this.url(`/api/auth/team-registration/${encodeURIComponent(token)}`),
    );
  }

  // ---- Vouchers (airline baggage, golf equipment) ----
  getMyVouchers(): Observable<Voucher[]> {
    return this.http.get<Voucher[]>(this.url('/api/vouchers'));
  }
  createVoucher(ticketNumber: string): Observable<Voucher> {
    return this.http.post<Voucher>(this.url('/api/vouchers'), { ticketNumber });
  }

  // ---- Activities (admin): raffles and nominations ----
  activities(kind: ActivityKind): Observable<ActivityListItem[]> {
    return this.http.get<ActivityListItem[]>(this.url(`/api/activities?kind=${kind}`));
  }
  activity(id: number): Observable<Activity> {
    return this.http.get<Activity>(this.url(`/api/activities/${id}`));
  }
  createActivity(kind: ActivityKind, title?: string): Observable<Activity> {
    return this.http.post<Activity>(this.url('/api/activities'), { kind, title: title ?? null });
  }
  updateActivity(id: number, body: ActivityUpdate): Observable<Activity> {
    return this.http.put<Activity>(this.url(`/api/activities/${id}`), body);
  }
  deleteActivity(id: number): Observable<void> {
    return this.http.delete<void>(this.url(`/api/activities/${id}`));
  }
  activityParticipants(id: number): Observable<ActivityParticipant[]> {
    return this.http.get<ActivityParticipant[]>(this.url(`/api/activities/${id}/participants`));
  }
  /** Participant id -> photo data URL, only for those that have one. */
  activityPhotos(id: number, options?: { quiet?: boolean }): Observable<Record<number, string>> {
    return this.http.get<Record<number, string>>(this.url(`/api/activities/${id}/photos`), {
      context: options?.quiet ? new HttpContext().set(SKIP_ERROR_TOAST, true) : undefined,
    });
  }
  addActivityParticipants(id: number, emails: string[]): Observable<ParticipantAddResult> {
    return this.http.post<ParticipantAddResult>(this.url(`/api/activities/${id}/participants`), {
      emails,
    });
  }
  addActivityParticipantsFromEvent(id: number, eventId: number): Observable<ParticipantAddResult> {
    return this.http.post<ParticipantAddResult>(
      this.url(`/api/activities/${id}/participants/from-event`),
      { eventId },
    );
  }
  addExternalParticipant(
    id: number,
    body: ExternalParticipantRequest,
  ): Observable<ActivityParticipant> {
    return this.http.post<ActivityParticipant>(
      this.url(`/api/activities/${id}/participants/external`),
      body,
    );
  }
  copyActivityParticipants(id: number, sourceId: number): Observable<ParticipantAddResult> {
    return this.http.post<ParticipantAddResult>(
      this.url(`/api/activities/${id}/participants/from-activity/${sourceId}`),
      {},
    );
  }
  /** Raffle +/-; 0 removes the person. */
  setParticipantEntries(id: number, participantId: number, entries: number): Observable<void> {
    return this.http.patch<void>(this.url(`/api/activities/${id}/participants/${participantId}`), {
      entries,
    });
  }
  removeActivityParticipant(id: number, participantId: number): Observable<void> {
    return this.http.delete<void>(this.url(`/api/activities/${id}/participants/${participantId}`));
  }
  addRafflePrize(id: number, name: string, quantity: number): Observable<RafflePrize> {
    return this.http.post<RafflePrize>(this.url(`/api/activities/${id}/prizes`), {
      name,
      quantity,
    });
  }
  updateRafflePrize(
    id: number,
    prizeId: number,
    name: string,
    quantity: number,
  ): Observable<RafflePrize> {
    return this.http.put<RafflePrize>(this.url(`/api/activities/${id}/prizes/${prizeId}`), {
      name,
      quantity,
    });
  }
  reorderRafflePrizes(id: number, prizeIds: number[]): Observable<Activity> {
    return this.http.put<Activity>(this.url(`/api/activities/${id}/prizes/order`), { prizeIds });
  }
  deleteRafflePrize(id: number, prizeId: number): Observable<void> {
    return this.http.delete<void>(this.url(`/api/activities/${id}/prizes/${prizeId}`));
  }
  spinRaffle(id: number, prizeId: number | null): Observable<RaffleSpinResult> {
    return this.http.post<RaffleSpinResult>(this.url(`/api/activities/${id}/spin`), { prizeId });
  }
  raffleDraws(id: number): Observable<RaffleDraw[]> {
    return this.http.get<RaffleDraw[]>(this.url(`/api/activities/${id}/draws`));
  }
  openNomination(id: number): Observable<Activity> {
    return this.http.post<Activity>(this.url(`/api/activities/${id}/open`), {});
  }
  closeNomination(id: number): Observable<Activity> {
    return this.http.post<Activity>(this.url(`/api/activities/${id}/close`), {});
  }
  sendNominationLinks(id: number): Observable<{ sent: number }> {
    return this.http.post<{ sent: number }>(this.url(`/api/activities/${id}/invites/send`), {});
  }
  resendNominationLink(id: number, participantId: number): Observable<{ sent: number }> {
    return this.http.post<{ sent: number }>(
      this.url(`/api/activities/${id}/invites/${participantId}/send`),
      {},
    );
  }
  nominationLive(id: number): Observable<NominationLive> {
    return this.http.get<NominationLive>(this.url(`/api/activities/${id}/live`));
  }
  nominationResults(id: number): Observable<NominationResultPlace[]> {
    return this.http.get<NominationResultPlace[]>(this.url(`/api/activities/${id}/results`));
  }
  // Public ballot (personal link, no sign-in).
  publicNomination(token: string): Observable<PublicNomination> {
    return this.http.get<PublicNomination>(
      this.url(`/api/nominations/${encodeURIComponent(token)}`),
    );
  }
  publicNominationPhotos(token: string, ids: number[] = []): Observable<Record<number, string>> {
    const query = ids.length ? `?ids=${ids.join(',')}` : '';
    return this.http.get<Record<number, string>>(
      this.url(`/api/nominations/${encodeURIComponent(token)}/photos${query}`),
    );
  }
  submitNomination(token: string, nomineeIds: number[]): Observable<{ message: string }> {
    return this.http.post<{ message: string }>(
      this.url(`/api/nominations/${encodeURIComponent(token)}`),
      { nomineeIds },
    );
  }
}

// Multipart compose/save request: a JSON payload part plus the chosen attachment files.
function mailForm(payload: unknown, files: File[]): FormData {
  const form = new FormData();
  // A text part (not a File): the API binds it as the JSON payload string.
  form.append('payload', JSON.stringify(payload));
  for (const file of files) form.append('files', file, file.name);
  return form;
}
