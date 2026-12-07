import { EventCategory } from './event-category';
export interface AuthResponse {
  token: string;
  userId: number;
  fullName: string;
  email: string;
  username: string;
  role: 'Admin' | 'Participant' | 'SuperAdmin' | 'Merchant' | 'Captain';
  emailVerified: boolean;
  verificationRequired: boolean;
  senateNo: string | null;
  firstName: string | null;
  middleInitial: string | null;
  lastName: string | null;
  level: string | null;
  photoUrl: string | null;
  canConfirmRegistrations: boolean;
}

export interface UserDto {
  id: number;
  fullName: string;
  firstName: string | null;
  middleInitial: string | null;
  lastName: string | null;
  senateNo: string | null;
  level: string | null;
  email: string;
  username: string;
  role: 'Admin' | 'Participant' | 'SuperAdmin' | 'Merchant' | 'Captain';
  organization: string | null;
  phone: string | null;
  notificationChannel: NotificationChannel;
  canConfirmRegistrations: boolean;
  emailVerified: boolean;
  createdAt: string;
  photoUrl: string | null;
  hasFace: boolean;
  birthdate: string | null; // yyyy-MM-dd
  /** Set when the account was deactivated: it keeps its data but cannot sign in. */
  deactivatedAt?: string | null;
  /** The team this user is a member of; set on the users list only (null/absent = none). */
  teamId?: number | null;
  /** Optional install fields (user-fields.json); null while switched off. */
  department?: string | null;
  jobRole?: string | null;
  gender?: string | null;
}

// ---- Teams ----
// A name from categories.json, or '' when the installation has none. It sets the member cap
// (maxMembers comes from the server; the lead is not counted).
export type TeamCategory = string;

export interface TeamMemberDto {
  userId: number;
  fullName: string;
  email: string;
  addedAt: string;
  /** true once the "complete your registration" email was sent to this member. */
  notificationFlag: boolean;
  /** false while the account a Captain created is not yet completed by the member. */
  registered: boolean;
}
export interface TeamDto {
  id: number;
  description: string;
  category: TeamCategory;
  teamLeadUserId: number;
  teamLeadName: string;
  memberCount: number;
  maxMembers: number;
  createdAt: string;
}
export interface TeamDetailDto extends TeamDto {
  members: TeamMemberDto[];
}
export interface TeamUpsert {
  description: string;
  category: TeamCategory;
  teamLeadUserId: number;
}
// Captain: add a member by name + email. An unknown email creates a Participant account.
export interface TeamMemberCreate {
  firstName: string;
  middleInitial: string | null;
  lastName: string;
  email: string;
}
/** An existing Participant (in no team yet) suggested while a Captain types an email. */
export interface TeamCandidate {
  userId: number;
  firstName: string;
  middleInitial: string | null;
  lastName: string;
  email: string;
}
export interface TeamRegistrationNoticeResult {
  sent: number;
  failed: number;
  members: TeamMemberDto[];
}
/** Pre-fill for the register page opened from a team registration link. */
export interface TeamRegistrationPrefill {
  firstName: string;
  middleInitial: string | null;
  lastName: string;
  email: string;
}
// created = a new account was made (it signs in with the default temporary password).
export interface TeamMemberAddResult {
  member: TeamMemberDto;
  created: boolean;
}

// Where a member's entry pass + notifications are delivered. Viber/Both require a phone number.
export type NotificationChannel = 'Email' | 'Viber' | 'Both';

// ---- Realtime notifications (pushed over the SignalR hub) ----
// Pushed whenever Attendance rows change (registered, confirmed, checked in, kit/meal claimed,
// answers edited) or are cancelled, so an open grid patches itself in place. Rows are upserted
// by registrationId; removedIds are dropped.
export interface AttendeesChangedNotice {
  eventId: number;
  attendees: AttendeeDto[];
  removedIds: number[];
}

export interface FaceGalleryChangedNotice {
  eventId: number;
  newFaces?: number;
}

export interface NewRegistrationNotice {
  eventId: number;
  eventTitle: string;
  attendeeName: string;
  sessionTitle: string | null;
  count: number;
  isGuest: boolean;
  at: string;
}
export interface RegistrationApprovedNotice {
  registrationId: number;
  eventId: number;
  eventTitle: string;
  sessionTitle: string | null;
  at: string;
}
export interface KitClaimedNotice {
  registrationId: number;
  eventId: number;
  eventTitle: string;
  sessionTitle: string | null;
  claimedBy: string | null;
  at: string;
}
// A notification as held in the client's in-app notification list.
export interface AppNotification {
  id: string;
  kind: 'newRegistration' | 'registrationApproved' | 'kitClaimed';
  icon: string;
  title: string;
  body: string;
  at: string;
  read: boolean;
  link?: string;
}

export type TvBannerTransition = 'None' | 'Fade' | 'Slide';

// ---- Local bundle (mirrors the backend OfflineBundleDto) ----
export interface OfflineEvent {
  id: number;
  title: string;
  publicSlug: string;
  welcomeMessage: string | null;
  startsAt: string;
  endsAt: string;
  venue: string;
  status: string;
  isPublicLinkEnabled: boolean;
  bannerImage: string | null;
  presentationImages?: (string | null)[] | null;
  tvBannerTransition?: TvBannerTransition | null;
  defaultCheckInImageFile?: string | null;
  defaultCheckInImage?: string | null;
  verifyOnly?: boolean; // missing in bundles downloaded before verify-only existed
}
export interface OfflineSession {
  id: number;
  title: string;
  startsAt: string;
  endsAt: string;
  venue: string | null;
  capacity: number | null;
}
export interface OfflineMember {
  userId: number;
  fullName: string;
  level: string | null;
  senateNo: string | null;
  organization: string | null;
  photoUrl: string | null;
  photoVersion?: string | null; // changes with the photo; fetched by key when it does
}
export interface OfflineReg {
  token: string;
  userId: number | null;
  guestName: string | null;
  sessionId: number | null;
  confirmed: boolean;
  checkedInAt: string | null;
  displayPicture?: string | null; // the guest's display photo (never the face capture)
  photoVersion?: string | null; // a guest's display photo version
  checkInImageFile?: string | null;
  showOverlay?: boolean;
}
export interface OfflineBundle {
  event: OfflineEvent;
  sessions: OfflineSession[];
  members: OfflineMember[];
  registrations: OfflineReg[];
  formFields: FormFieldDef[];
  generatedAt: string;
  faceData?: OfflineFaceData | null; // null when nobody has face data yet
  // A changes-only answer: rows changed since `since`, plus every current registration token.
  since?: string | null;
  tokens?: string[] | null;
  bannerVersion?: string | null;
  presentationFiles?: string[] | null;
  checkInImages?: Record<string, string>;
  etag?: string | null; // kept with the saved copy, for the next refresh
}

// ArcFace face data for one event, from the templates saved with each face. personId:
// "u{userId}" or "g{token}". In a changes-only answer people / notReady are the changed ones and
// current lists everyone with a face; embeddingModel is null when nothing changed.
export interface OfflineFaceData {
  embeddingModel: string | null; // only usable with the same face engine model
  matchThreshold: number;
  topK: number;
  people: { personId: string; name: string; templates: number[][] }[];
  notReady?: string[];
  current?: string[];
}

// The face data as kept on this PC, so faces can be recognized when the engine is out of reach.
export interface OfflineFaceTemplates extends OfflineFaceData {
  downloadedAt: string;
}

export interface SyncCheckInResult {
  applied: number;
  alreadyChecked: number;
  notFound: number;
}
export interface OfflineRegSyncResult {
  created: number;
  skipped: number;
}
export interface QueuedCheckIn {
  eventId: number;
  token: string;
  checkedInAt: string;
}
export interface QueuedRegistration {
  slug: string;
  fullName: string;
  senateNo?: string | null;
  email: string | null;
  phone: string | null;
  notificationChannel: string;
  sessionIds: number[];
  responses: Record<string, string>;
  registeredAt: string;
  facePhoto?: string | null; // face capture data URL captured during offline registration
  displayPicture?: string | null; // profile photo data URL captured during offline registration
}

// ---- Bulk user import (spreadsheet upload) ----
export interface UserImportRow {
  firstName?: string | null;
  middleInitial?: string | null;
  lastName?: string | null;
  senateNo?: string | null;
  level?: string | null;
  email?: string | null;
  username?: string | null;
  organization?: string | null;
  phone?: string | null;
  role?: string | null;
  notificationChannel?: string | null;
  birthdate?: string | null;
  department?: string | null;
  jobRole?: string | null;
  gender?: string | null;
}
export interface UserImportError {
  row: number;
  name: string;
  message: string;
}
export interface UserImportResult {
  created: number;
  skipped: number;
  failed: number;
  errors: UserImportError[];
  /** Created accounts that were sent a set-password link. */
  linksQueued?: number;
}

export interface AdminUserUpsert {
  firstName: string;
  middleInitial?: string | null;
  lastName: string;
  username?: string | null;
  senateNo?: string | null;
  level?: string | null;
  email: string;
  password?: string | null;
  role: string;
  organization?: string | null;
  phone?: string | null;
  canConfirmRegistrations: boolean;
  photo?: string | null;
  facePhoto?: string | null; // the face capture; null = unchanged, "" = clear
  notificationChannel: NotificationChannel;
  birthdate: string | null; // yyyy-MM-dd
  department?: string | null;
  jobRole?: string | null;
  gender?: string | null;
}

export interface VerifyEmailResult {
  success: boolean;
  message: string;
}

export interface ProfileDto {
  id: number;
  firstName: string | null;
  middleInitial: string | null;
  lastName: string | null;
  senateNo: string | null;
  level: string | null;
  email: string;
  organization: string | null;
  phone: string | null;
  notificationChannel: NotificationChannel;
  photoUrl: string | null;
  role: string;
  hasFace: boolean;
  birthdate: string | null; // yyyy-MM-dd
  department?: string | null;
  jobRole?: string | null;
  gender?: string | null;
}

export interface ProfileUpdate {
  firstName: string;
  middleInitial?: string | null;
  lastName: string;
  senateNo?: string | null;
  level?: string | null;
  organization?: string | null;
  phone?: string | null;
  photo?: string | null;
  currentPassword?: string | null;
  newPassword?: string | null;
  notificationChannel: NotificationChannel;
  facePhoto?: string | null; // the face capture; null = unchanged, "" = clear
  birthdate: string | null; // yyyy-MM-dd
  department?: string | null;
  jobRole?: string | null;
  gender?: string | null;
}

export interface InviteResolveResult {
  registered: boolean;
  email: string;
  eventSlug: string;
}

/** A set-password link: whether it is still usable, and who it belongs to. */
export interface SetPasswordInfo {
  valid: boolean;
  name: string | null;
  email: string | null;
}

export type FieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'date'
  | 'time'
  | 'select'
  | 'multiselect'
  | 'radio'
  | 'checkbox'
  | 'image';

export interface FormFieldDef {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  options?: string[] | null;
  placeholder?: string | null;
  category?: string | null;
  // Conditional visibility: this field only shows (and is only required/collected) when the answer
  // to the field with key `showWhenField` equals `showWhenValue`. Null/absent = always shown.
  showWhenField?: string | null;
  showWhenValue?: string | null;
}

export interface ScheduleItem {
  day: string | null;
  time: string | null;
  activity: string;
}

export interface MealDto {
  id: number;
  name: string;
  denomination: number;
  quantity: number;
  color: string | null;
  day: number;
  validFrom: string;
  validTo: string;
}

export interface MealUpsert {
  id: number; // 0 for a new stub
  name: string;
  denomination: number;
  quantity: number;
  color: string | null;
  day: number;
  validFrom: string | null;
  validTo: string | null;
}

// How an event is attended. Online / Hybrid events carry a meeting link + calendar invite.
export type EventFormat = 'InPerson' | 'Online' | 'Hybrid';

export interface SessionDto {
  id: number;
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string;
  venue: string | null;
  capacity: number | null;
  registeredCount: number;
  checkedInCount: number;
  isFull: boolean;
  posterImage: string | null;
  meals: MealDto[];
  meetingUrl?: string | null; // admin responses only
}

export interface SessionUpsert {
  id: number; // 0 for a new sub-event
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string;
  venue: string | null;
  capacity: number | null;
  posterImage: string | null;
  meals: MealUpsert[];
  meetingUrl: string | null; // optional per-sub-event link (falls back to the event link)
}

export interface EventDto {
  id: number;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  venue: string;
  isPublicLinkEnabled: boolean;
  publicSlug: string;
  status: string;
  registeredCount: number;
  checkedInCount: number;
  capacity: number | null;
  isFull: boolean;
  formFields: FormFieldDef[];
  bannerImage: string | null;
  presentationFiles?: string[] | null;
  tvBannerTransition?: TvBannerTransition | null;
  defaultCheckInImageFile?: string | null;
  welcomeMessage: string | null;
  sessions: SessionDto[];
  registrationFees: string | null;
  schedule: ScheduleItem[];
  notifyOnKitClaim: boolean;
  meals: MealDto[]; // event-level (per-day) meal stubs (no-sub-event events)
  format: EventFormat;
  meetingUrl?: string | null; // admin responses only — never sent to public / browse callers
  verifyOnly: boolean; // scanners verify passes but record no check-ins
  category?: EventCategory | null; // who the event is for; null = everyone
  feedbackForm: boolean; // automatic post-event feedback form is on
}

/** One attachment of a composed email: kept inside the saved .eml. */
export interface MailAttachment {
  name: string;
  size: number;
}

/** Live progress of a composed invitation / mail-plan day, sent after each SMTP batch. */
export interface MailSendProgressNotice {
  source: 'invitation' | 'plan';
  id: number;
  sent: number;
  total: number;
  failed: number;
  done: boolean;
}

export interface ViberBroadcastProgressNotice {
  broadcastId: string | null;
  eventId: number;
  done: number;
  total: number;
  sent: number;
  emailed: number;
  failed: number;
}

export interface VerifyOnlyChangedNotice {
  eventId: number;
  enabled: boolean;
}

export interface EventUpsert {
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  venue: string;
  isPublicLinkEnabled: boolean;
  status: string;
  capacity: number | null;
  formFields: FormFieldDef[];
  bannerImage: string | null;
  presentationFiles?: string[] | null;
  tvBannerTransition?: TvBannerTransition | null;
  defaultCheckInImageFile?: string | null;
  welcomeMessage: string | null;
  sessions: SessionUpsert[];
  registrationFees: string | null;
  schedule: ScheduleItem[];
  notifyOnKitClaim: boolean;
  feedbackForm: boolean; // send every confirmed registrant a feedback link after the event
  meals: MealUpsert[]; // event-level (per-day) meal stubs
  format: EventFormat;
  meetingUrl: string | null;
  category: EventCategory | null;
}

export interface RegistrationDto {
  id: number;
  eventId: number;
  eventTitle: string;
  startsAt: string;
  endsAt: string;
  venue: string;
  token: string;
  registeredAt: string;
  confirmedAt: string | null;
  checkedInAt: string | null;
  sessionId: number | null;
  sessionTitle: string | null;
  sessionPosterImage: string | null;
  hasFormFields: boolean;
  format: EventFormat;
  meetingUrl: string | null; // join link, only once the registration is confirmed
}

export interface RegistrationFormDto {
  eventTitle: string;
  sessionTitle: string | null;
  formFields: FormFieldDef[];
  responses: Record<string, string>;
}

export interface RegisterResult {
  created: number;
  alreadyRegistered: number;
  eventTitle: string;
  attendeeName: string;
  // Registration token for the public "edit your response" link.
  editToken?: string | null;
}

// Public (token-scoped) registration form for the guest edit page.
export interface PublicRegistrationForm {
  // Guests may edit their name / email / mobile here; accounts edit them in their profile.
  canEditIdentity: boolean;
  email: string | null;
  phone: string | null;
  eventTitle: string;
  sessionTitle: string | null;
  eventSlug: string;
  attendeeName: string;
  formFields: FormFieldDef[];
  responses: Record<string, string>;
  editable: boolean;
  lockReason: string | null;
}

// Scanner options for a check-in: limit it to a sub-event, or only verify the pass.
export interface CheckInOptions {
  eventId?: number;
  sessionId?: number | null;
  verify?: boolean;
}

export interface CheckInResult {
  // 'error' is a client-only status the offline path uses when no bundle is cached; the API never returns it.
  // 'verified' answers a verify-only scan: the pass is confirmed, but no check-in was recorded.
  status:
    'valid' | 'verified' | 'already' | 'invalid' | 'unconfirmed' | 'notstarted' | 'ended' | 'error';
  fullName: string | null;
  eventTitle: string | null;
  checkedInAt: string | null;
  message: string | null;
  level: string | null;
  senateNo: string | null;
  organization: string | null;
  welcomeMessage: string | null;
  photoUrl: string | null;
  sessionTitle: string | null;
  checkInImageFile?: string | null;
  showOverlay?: boolean;
}

export interface CheckInImageSettings {
  checkInImageFile: string | null;
  showOverlay: boolean;
}

export interface CheckInImageAttendee extends CheckInImageSettings {
  registrationId: number;
  fullName: string;
  photoUrl: string | null;
}

export interface AttendeeDto {
  registrationId: number;
  // Pass delivery channel and pass token (optional: older API responses omit them).
  notificationChannel?: NotificationChannel;
  token?: string;
  fullName: string;
  email: string;
  organization: string | null;
  senateNo: string | null;
  phone: string | null;
  registeredAt: string;
  confirmedAt: string | null;
  checkedInAt: string | null;
  responses: Record<string, string> | null;
  sessionId: number | null;
  sessionTitle: string | null;
  checkInMethod: string | null;
  kitClaimedAt: string | null;
  kitClaimedBy: string | null;
  mealValue: number;
  mealCount: number;
  mealsRedeemedAt: string | null;
  mealsRedeemedBy: string | null;
}

// Shared scanner totals: distinct attendees checked in / registered, from the database.
export interface EventAttendanceSummary {
  eventId: number;
  checkedIn: number;
  registered: number;
  asOf: string;
}

export interface CancelRegistrationsResult {
  cancelled: number;
  notPending: number;
}

export interface ConfirmResult {
  confirmed: number;
  emailed: number;
  alreadyConfirmed: number;
  noEmail: number;
  // Of the sent passes, how many went by a backup channel; email retrying; every channel failed.
  fellBack?: number;
  retrying?: number;
  notSent?: number;
}

export interface ManualCheckInResult {
  checkedIn: number;
  alreadyCheckedIn: number;
  unconfirmed: number;
}

export interface ClaimKitResult {
  claimed: number;
  alreadyClaimed: number;
  notified: number;
}

export interface UnclaimKitResult {
  cleared: number;
}

export interface RedeemMealsResult {
  redeemed: number;
  alreadyRedeemed: number;
  noMeals: number;
  unconfirmed: number;
}

export interface UnredeemMealsResult {
  cleared: number;
}

export interface MealScanResult {
  status: string; // valid | already | invalid | unconfirmed | nomeals
  fullName: string | null;
  sessionTitle: string | null;
  value: number;
  count: number;
  message: string | null;
}

// Event-level (per-day) meal board.
export interface MealDayDto {
  day: number;
  value: number;
  count: number;
  stubs: MealDto[];
}

export interface MealBoardRow {
  registrationId: number;
  fullName: string;
  organization: string | null;
  email: string;
  registeredAt: string;
  confirmed: boolean;
  redeemedDays: number[];
}

export interface MealBoardDto {
  days: MealDayDto[];
  rows: MealBoardRow[];
}

export interface RedeemMealDayResult {
  redeemed: number;
  alreadyRedeemed: number;
  unconfirmed: number;
}

export interface UnredeemMealDayResult {
  cleared: number;
}

// Individually-issued meal stubs (control-number based).
export interface MealStubScanResult {
  status: string; // valid | already | invalid
  fullName: string | null;
  label: string | null;
  value: number;
  color: string | null;
  message: string | null;
}

// A merchant's all-time redemption tally (persists across sessions).
export interface MealScanTally {
  count: number;
  value: number;
}

export interface MealStubRow {
  registrationId: number;
  fullName: string;
  organization: string | null;
  email: string;
  confirmed: boolean;
  stubCount: number;
  redeemedCount: number;
  value: number;
  valueRedeemed: number;
}

export interface MealStubBoardDto {
  totalStubs: number;
  redeemedStubs: number;
  valueRedeemed: number;
  rows: MealStubRow[];
}

export interface RedeemStubsResult {
  redeemed: number;
  noStubs: number;
}

export interface UnredeemStubsResult {
  cleared: number;
}

// One issued stub, segregated per participant (shows which merchant redeemed it).
export interface MealStubDetailDto {
  stubId: number;
  registrationId: number;
  fullName: string;
  organization: string | null;
  day: number;
  name: string;
  denomination: number;
  color: string | null;
  controlNumber: string;
  redeemedAt: string | null;
  redeemedBy: string | null;
  redeemedMethod: string | null;
}

export interface StubIdsResult {
  affected: number;
}

// Composed event invitation (To / CC may hold "*@domain" = every user of that email domain).
export interface InvitationMessageRequest {
  to: string[];
  cc: string[];
  subject: string;
  bodyHtml: string;
  scheduledAt?: string | null;
}

export interface InvitationEmail {
  id: number;
  eventId: number;
  to: string[];
  cc: string[];
  subject: string;
  bodyHtml?: string;
  attachments?: MailAttachment[];
  status: 'Scheduled' | 'Sending' | 'Sent' | 'Queued' | 'Failed' | 'Cancelled';
  createdAt: string;
  updatedAt: string;
  scheduledAt: string | null;
  sentAt: string | null;
  lastAttemptAt: string | null;
  nextAttemptAt: string;
  attempts: number;
  lastError: string | null;
  version: string;
}

export interface InvitationMessageResult {
  id: number;
  status: InvitationEmail['status'];
  sent: number;
  queued: number; // saved to the server outbox because SMTP is off or failed
  recipientCount: number;
  registerUrl: string;
  message: string;
}

export interface ContactDto {
  id: number;
  fullName: string;
  email: string;
  organization: string | null;
}

// ---- Mail planner ----
export type MailKind = 'Reminder' | 'Announcement' | 'Follow-up';
export type MailChannel = 'Email' | 'Viber' | 'Both';
export type MailSendStatus = 'Scheduled' | 'Sending' | 'Sent' | 'Queued' | 'Failed';

export interface MailPlanRecipientDto {
  address: string;
  fullName: string | null;
}

export interface MailPlanSendDto {
  id: number;
  sendAt: string;
  subject: string;
  previewText: string;
  imageCount: number;
  // Only when one plan is opened for editing.
  bodyHtml: string | null;
  attachments: MailAttachment[];
  status: MailSendStatus;
  sentAt: string | null;
  recipientCount: number;
  emailSentCount: number;
  viberSentCount: number;
  lastError: string | null;
  attempts: number;
  nextAttemptAt: string;
}

export interface MailPlanDto {
  id: number;
  kind: MailKind;
  eventId: number | null;
  eventName: string | null;
  channel: MailChannel;
  draft: boolean;
  groupIds: string[];
  emails: string[];
  cc: string[];
  showReceivers: boolean;
  excludedEmails: string[];
  sendImmediately: boolean;
  sendAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: string;
  sends: MailPlanSendDto[];
}

export interface MailPlanSaveRequest {
  kind: MailKind;
  eventName: string | null;
  channel: MailChannel;
  draft: boolean;
  groupIds: string[];
  emails: string[];
  cc: string[];
  showReceivers?: boolean;
  excludedEmails?: string[];
  sendImmediately?: boolean;
  // id = an existing Scheduled day; bodyHtml is XHTML from the editor.
  sends: { id: number | null; sendAt: string; subject: string; bodyHtml: string }[];
  version: string | null;
  // Editing: attachments already on the plan to keep (by name). Omitted keeps them all.
  keepAttachments?: string[];
}

/** A saved receiver list, resolved from users, organizations, levels or event registrants. */
export interface MailAudienceGroup {
  id: string;
  name: string;
  icon: string;
  emails: string[];
}

export interface MailPlanOptions {
  events: string[];
  savedEvents: string[];
  groups: MailAudienceGroup[];
  // CC addresses saved for the CC dropdown.
  savedCc: string[];
}

/** A mail-plan mail the signed-in user received, with the reminder they set. */
export interface InboxMailDto {
  id: number;
  from: string;
  subject: string;
  previewText: string;
  imageCount: number;
  receivedAt: string;
  kind: MailKind;
  event: string | null;
  eventAt: string | null;
  venue: string | null;
  remindAt: string | null;
  snoozed: boolean;
  done: boolean;
}

export type MobileProvider = 'Viber' | 'Sms';

/** A country code users may save phones with, and the mobile channels that may send to it. */
export interface PhoneCountry {
  id: number;
  /** Digits only, no "+", e.g. "63". */
  countryCode: string;
  viber: boolean;
  sms: boolean;
}

/** One entry of public/country-codes.json: a country code (digits, no "+") and where it is used. */
export interface CountryCodeInfo {
  code: string;
  country: string;
}

export interface AppSettingsDto {
  ccEmails: string[];
  /** The channel in use: the admin's choice when both are set up, else the one that is. */
  mobileProvider: MobileProvider;
  viberReady: boolean;
  smsReady: boolean;
}

/** Inline-image limits of the message editors (server config Mail:InlineImages). */
export interface MailLimits {
  maxSourceBytes: number;
  maxImageBytes: number;
  maxTotalBytes: number;
  maxCount: number;
}

export interface FeedbackDto {
  id: number;
  eventId: number;
  fullName: string;
  rating: number;
  comment: string | null;
  createdAt: string;
  isAnonymous?: boolean;
  displayName?: string | null;
  organizationRating?: number | null;
  wentWell?: string | null;
  improve?: string | null;
}

/** The automatic post-event feedback switch and the frozen audience's counts. */
export interface FeedbackCampaign {
  enabled: boolean;
  prepared: boolean;
  pending: number;
  sent: number;
  failed: number;
  answered: number;
}

export interface EventFeedbackSummary {
  count: number;
  averageRating: number;
  items: FeedbackDto[];
  campaign?: FeedbackCampaign | null;
}

/** The public feedback link: the event and whether it was already answered. */
export interface PublicFeedback {
  eventId: number;
  eventTitle: string;
  startsAt: string;
  endsAt: string;
  alreadySubmitted: boolean;
}

export interface PublicFeedbackAnswer {
  rating: number;
  comment: string | null;
  isAnonymous: boolean;
  organizationRating: number | null;
  wentWell: string | null;
  improve: string | null;
}

export interface DashboardSummary {
  totalEvents: number;
  upcomingEvents: number;
  totalRegistrations: number;
  totalCheckedIn: number;
  checkInRate: number;
  recentEvents: EventDto[];
}

export interface ChapterCount {
  chapter: string;
  count: number;
  kitClaimed: number;
}

export interface EventChapterBreakdown {
  eventId: number;
  eventTitle: string;
  startsAt: string;
  totalRegistrations: number;
  totalKitClaimed: number;
  chapters: ChapterCount[];
}

export interface SubEventCount {
  sessionId: number;
  title: string;
  startsAt: string;
  count: number;
  capacity: number | null;
}

export interface EventSubEventBreakdown {
  eventId: number;
  eventTitle: string;
  totalRegistrations: number;
  subEvents: SubEventCount[];
}

/** Airline baggage voucher (golf equipment). voucherNo is e.g. "GV-000123". */
export interface Voucher {
  id: number;
  voucherNo: string;
  fullName: string;
  ticketNumber: string;
  createdAt: string;
}

// ---- Activities (admin): raffles and nominations ----
export type ActivityKind = 'Raffle' | 'Nomination';
export type ActivityStatus = 'Draft' | 'Open' | 'Closed';
export type Gender = 'Male' | 'Female';

export interface ActivityListItem {
  id: number;
  kind: ActivityKind;
  title: string;
  status: ActivityStatus;
  participantCount: number;
  createdAt: string;
}
export interface RafflePrize {
  id: number;
  name: string;
  quantity: number;
  awarded: number;
}
export interface Activity {
  id: number;
  kind: ActivityKind;
  title: string;
  status: ActivityStatus;
  wheelCount: number;
  maxPicks: number;
  places: number;
  createdAt: string;
  prizes: RafflePrize[];
}
export interface ActivityUpdate {
  title: string;
  wheelCount?: number;
  maxPicks?: number;
  places?: number;
}
/** One person in an activity's pool. Photos come separately (activityPhotos). */
export interface ActivityParticipant {
  id: number;
  userId: number | null;
  name: string;
  email: string;
  gender: Gender | null;
  hasPhoto: boolean;
  external: boolean;
  entries: number;
  inviteStatus: 'Pending' | 'Sending' | 'Sent' | 'Failed';
  sentAt: string | null;
  submittedAt: string | null;
  /** Raffle: won at least once; stays on the list (0 entries = off the wheel). */
  hasWon: boolean;
}
export interface ParticipantAddResult {
  added: number;
  skipped: number;
  notFound: string[];
}
export interface ExternalParticipantRequest {
  name: string;
  email: string;
  gender: Gender | null;
  photo: string | null;
}
export interface RaffleWinner {
  drawId: number;
  participantId: number | null;
  name: string;
  email: string;
  photoUrl: string | null;
  gender: Gender | null;
  wheelIndex: number;
  prizeName: string | null;
}
export interface RaffleSpinResult {
  spinId: string;
  winners: RaffleWinner[];
}
export interface RaffleDraw {
  id: number;
  spinId: string;
  wheelIndex: number;
  participantId: number | null;
  winnerName: string;
  winnerEmail: string;
  prizeName: string | null;
  drawnAt: string;
}
/** Live board place: the nominee is hidden behind an alias while voting is open. */
export interface NominationLivePlace {
  place: number;
  alias: string;
  gender: Gender | null;
  votes: number;
}
export interface NominationLive {
  status: ActivityStatus;
  submitted: number;
  total: number;
  places: NominationLivePlace[];
}
export interface NominationResultPlace {
  place: number;
  participantId: number;
  name: string;
  gender: Gender | null;
  photoUrl: string | null;
  votes: number;
}
/** The public ballot (personal link). Only open ballots include the voter email and nominees. */
export interface PublicNomination {
  title: string;
  status: ActivityStatus;
  maxPicks: number;
  nominees: { id: number; name: string; hasPhoto: boolean }[];
  myPicks: number[];
  submitted: boolean;
  voterEmail: string | null;
}
