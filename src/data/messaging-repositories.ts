import type {
  ActionItem,
  AgendaItem,
  Announcement,
  AnnouncementAccess,
  AnnouncementReminder,
  Attachment,
  ChannelPolicy,
  ConversationAccess,
  ConversationDetail,
  ConversationInvitation,
  SentConversationInvitation,
  EmailOffer,
  ConversationSummary,
  ConversationTab,
  Decision,
  ForwardTarget,
  LookupResult,
  MeetingDetail,
  MeetingSummary,
  MeetingInvitation,
  RestorableAdmission,
  MeetingTab,
  Message,
  MessagePage,
  MessagingEvent,
  MessagingNotice,
  ModerationReport,
  MessagingSettings,
  Minutes,
  MsgPerson,
  MsgSource,
  MsgSourceKind,
  NewAnnouncementInput,
  NewChannelInput,
  NewConversationInput,
  NewMeetingInput,
  Participant,
  ReportReason,
  Rsvp,
  SearchFilters,
  SearchHit,
  SendInput,
} from "./messaging-domain";
import type { SharedRepository } from "./shared/shared-repository";

/*
 * Messages & Meetings repositories (spec names: conversationRepo, messageRepo,
 * receiptRepo/presenceRepo (folded into reads), searchRepo, channelRepo,
 * messageSettingsRepo, blockRepo, muteRepo, reportRepo, meetingRepo,
 * minutesRepo, announcementRepo). Every call acts as ONE signed-in user; the
 * implementation enforces permissions and visibility, the UI only renders
 * what it gets. Commands carry idempotent client op ids where they create.
 */

export class MessagingError extends Error {
  constructor(
    readonly code:
      | "not-found"
      | "forbidden"
      | "window-expired"
      | "policy"
      | "blocked"
      | "removed"
      | "too-large"
      | "too-long"
      | "invalid"
      | "unavailable",
    message?: string,
  ) {
    super(message ?? code);
    this.name = "MessagingError";
  }
}

export interface ConversationRepository {
  /** The inbox, or (archived) only my archived, non-hidden conversations. */
  list(tab: ConversationTab, options?: { archived?: boolean }): Promise<ConversationSummary[]>;
  /** Detail when the actor is a current member; "removed" / "not-found" otherwise (no data). */
  get(id: string): Promise<ConversationDetail | { access: Exclude<ConversationAccess, "member"> }>;
  participants(id: string): Promise<Participant[]>;
  create(input: NewConversationInput): Promise<string>;
  lookup(query: string): Promise<LookupResult>;
  markRead(id: string): Promise<void>;
  mute(id: string, muted: boolean): Promise<void>;
  /** My own archive flag; other members are unaffected. */
  archive(id: string, archived: boolean): Promise<void>;
  /**
   * Delete for me: hides the conversation and its history for me only. A new
   * incoming message brings the thread back without the hidden history.
   */
  deleteForMe(id: string): Promise<void>;
  leave(id: string): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  addPeople(id: string, personIds: string[]): Promise<void>;
  removePerson(id: string, personId: string): Promise<void>;
  updateSettings(id: string, patch: { linkPreviews?: boolean; newcomerHistory?: "from-join" | "full"; collapseBlocked?: boolean }): Promise<void>;
  /** `linkPreviews` here is the conversation default (managers); the personal choice goes through `updateSettings`. */
  updatePolicy(id: string, patch: Partial<Pick<ChannelPolicy, "authorDeleteForEveryone" | "newcomerHistory" | "membersCanPin">> & { linkPreviews?: boolean }): Promise<void>;
  report(id: string, reason: ReportReason): Promise<void>;
  /** SEC-6: conversation + message reports for the conversation's moderators (others are refused). Open first, newest first. */
  reports(id: string): Promise<ModerationReport[]>;
  /** Resolve once with the report's revision; a message report needs a resolution note. */
  resolveReport(id: string, report: ModerationReport, resolution: string): Promise<void>;
  /** Total unread, unmuted conversations (header badge). */
  unreadCount(): Promise<number>;
  /** Unread mentions in a workspace's channels (rail badge). */
  workspaceMentions(workspaceId: string): Promise<number>;
  /** Pending invitations addressed to me (expired / revoked ones are not served). */
  invitations(): Promise<ConversationInvitation[]>;
  /** Accept (joins; resolves the conversation id) or decline; a stale / revoked invitation rejects. */
  respondInvitation(invitation: ConversationInvitation, accept: boolean): Promise<string>;
  /** Admins: offer the conversation to an exact email (same answer for every address). */
  inviteByEmail(conversationId: string, email: string): Promise<EmailOffer>;
  /** Before it is claimed; afterwards the claimed invitation follows the usual rules. */
  revokeEmailOffer(conversationId: string, offer: EmailOffer): Promise<EmailOffer>;
  /** The offer's current state as the server holds it (after a reload or a claim). */
  emailOfferStatus(conversationId: string, offer: EmailOffer): Promise<EmailOffer>;
  /** Admins: the conversation's outstanding in-app invitations (persistent server ledger, newest first). */
  sentInvitations(conversationId: string): Promise<SentConversationInvitation[]>;
  revokeInvitation(conversationId: string, invitation: SentConversationInvitation): Promise<void>;
  /** The signed-in recipient turns the email link into their pending invitation (grants nothing yet). */
  claimEmailInvitation(invitationId: string, proof: string): Promise<ConversationInvitation>;
  /** Messaging notices for the bell (newest first). */
  notices(): Promise<MessagingNotice[]>;
  readNotice(notice: MessagingNotice): Promise<void>;
}

export interface MessageRepository {
  page(conversationId: string): Promise<MessagePage>;
  thread(conversationId: string, parentId: string): Promise<{ parent: Message; replies: Message[] }>;
  send(conversationId: string, input: SendInput): Promise<Message>;
  /** Live only: a failed send was discarded; cancels the server rows its staged attachments created (best effort). */
  releaseAttachments?(conversationId: string, attachments: readonly Attachment[]): Promise<void>;
  edit(messageId: string, body: string): Promise<Message>;
  deleteForEveryone(messageId: string): Promise<void>;
  deleteForMe(messageId: string): Promise<void>;
  moderate(messageId: string): Promise<void>;
  react(messageId: string, emoji: string): Promise<void>;
  pin(messageId: string, pinned: boolean): Promise<void>;
  pinned(conversationId: string): Promise<Message[]>;
  media(conversationId: string): Promise<{ message: Message; attachment: Attachment }[]>;
  forwardTargets(messageId: string): Promise<ForwardTarget[]>;
  forward(messageId: string, targetId: string, clientOpId: string): Promise<void>;
  report(messageId: string, reason: ReportReason): Promise<void>;
  search(query: string, filters: SearchFilters): Promise<SearchHit[]>;
  /** Mock upload with progress (0..1); enforces server limits. */
  upload(file: { name: string; bytes: number; mime: string; kind: Attachment["kind"]; durationSec?: number; url?: string }, onProgress?: (p: number) => void): Promise<Attachment>;
}

export interface ChannelRepository {
  list(workspaceId: string): Promise<ConversationSummary[]>;
  create(input: NewChannelInput): Promise<string>;
  /** Workspace defaults and whether the actor may create channels there. */
  workspace(workspaceId: string): Promise<{ source: MsgSource; canCreate: boolean; defaults: ChannelPolicy; members: MsgPerson[] } | null>;
}

export interface MessagingSettingsRepository {
  get(): Promise<MessagingSettings>;
  set(patch: Partial<MessagingSettings>): Promise<MessagingSettings>;
  blocked(): Promise<MsgPerson[]>;
  block(personId: string): Promise<void>;
  unblock(personId: string): Promise<void>;
}

export interface MeetingRepository {
  list(tab: MeetingTab): Promise<MeetingSummary[]>;
  /** Meetings shown in a source calendar between two instants (busy-only for non-invitees when allowed). */
  forCalendar(source: MsgSource, from: string, to: string, withBusy?: boolean): Promise<(MeetingSummary & { busyOnly: boolean })[]>;
  get(id: string): Promise<MeetingDetail | null>;
  /** OD-15: pending invitations not yet in `list` (live; the mock lists invited meetings directly → none). */
  invitations(): Promise<MeetingInvitation[]>;
  /** Meetings of mine whose admission must be restored (after their source was archived + restored). Never restored automatically. */
  restorableAdmissions(): Promise<RestorableAdmission[]>;
  /** Restores my admission with the `memberRevision` read from `restorableAdmissions` (409 → MessagingError("invalid","Changed elsewhere"), 404 → "not-found"). */
  restoreAdmission(meetingId: string, memberRevision: number): Promise<void>;
  /** Organisers: offer the meeting to an exact email (same answer for every address). */
  inviteByEmail(meetingId: string, email: string): Promise<EmailOffer>;
  revokeEmailOffer(meetingId: string, offer: EmailOffer): Promise<EmailOffer>;
  emailOfferStatus(meetingId: string, offer: EmailOffer): Promise<EmailOffer>;
  /** The signed-in recipient claims the email link: a pending invitation to RSVP to (grants nothing yet). */
  claimEmailInvitation(invitationId: string, proof: string): Promise<MeetingInvitation>;
  create(input: NewMeetingInput): Promise<string>;
  update(id: string, patch: Partial<Pick<MeetingDetail, "title" | "start" | "end" | "link" | "description">>): Promise<void>;
  rsvp(id: string, rsvp: Exclude<Rsvp, "none">): Promise<void>;
  /**
   * Adds an accepted agenda entry. `operationId` (stable per user operation, reused on retry) fixes the entry id and the idempotency keys.
   * Resolves with what happened to the planned minutes: "applied", "none" (not requested) or "locked" (minutes under review/final: entry added, minutes NOT stored).
   */
  addAgenda(id: string, title: string, minutes: number, operationId?: string): Promise<void | { minutes: "applied" | "none" | "locked" }>;
  toggleAgenda(id: string, itemId: string): Promise<void>;
  /** OD-16: propose an agenda entry (text); the organiser accepts or rejects it. */
  proposeAgenda(id: string, text: string): Promise<void>;
  decideAgenda(id: string, itemId: string, accept: boolean): Promise<void>;
  saveNotes(id: string, notes: string): Promise<void>;
  /** `blob`: the picked file (live uploads its bytes; the mock keeps name + size only). */
  attach(id: string, file: { name: string; bytes: number; linked: boolean; blob?: Blob }): Promise<void>;
  /** The private bytes of a READY file, authorised by the server (no storage URL is exposed). */
  download(id: string, fileId: string): Promise<{ blob: Blob; name: string }>;
  /** People the actor may invite for a source. */
  invitable(source: MsgSource): Promise<MsgPerson[]>;
  /** Sources the actor may create meetings in. */
  /** Sources I may organise in, plus work sources that could not be read now (shown, with retry). */
  sources(): Promise<{ sources: MsgSource[]; unavailable: MsgSource[] }>;
}

export interface MinutesRepository {
  get(meetingId: string): Promise<Minutes | null>;
  save(meetingId: string, patch: { summary?: string; decisions?: Decision[]; actionItems?: ActionItem[] }): Promise<void>;
  submit(meetingId: string, reviewerIds: string[]): Promise<void>;
  /** `comment`: the review reason (the live API requires one). */
  approve(meetingId: string, comment?: string): Promise<void>;
  requestChanges(meetingId: string, comment: string): Promise<void>;
  finalize(meetingId: string): Promise<void>;
  /** Pulls the in-review / approved version back to Draft (`can.withdraw`); never a final version. */
  withdraw(meetingId: string): Promise<void>;
  /** Records the task the caller created in the source workspace (explicit "Make task" only). */
  linkTask(meetingId: string, itemId: string, task: NonNullable<ActionItem["task"]>): Promise<void>;
}

export interface AnnouncementRepository {
  /** `kind`: the workspace kind (live reads `/announcements/scopes/{kind}/{scopeId}`). */
  list(workspaceId: string, kind?: MsgSourceKind): Promise<Announcement[]>;
  access(workspaceId: string, kind?: MsgSourceKind): Promise<AnnouncementAccess>;
  publish(input: NewAnnouncementInput): Promise<string>;
  ack(id: string): Promise<void>;
  remind(id: string): Promise<void>;
  /** "Please read" reminders addressed to me (bell). */
  reminders(): Promise<AnnouncementReminder[]>;
  readReminder(id: string): Promise<void>;
}

export interface MessagingRepository {
  me: MsgPerson;
  conversations: ConversationRepository;
  messages: MessageRepository;
  channels: ChannelRepository;
  settings: MessagingSettingsRepository;
  meetings: MeetingRepository;
  minutes: MinutesRepository;
  announcements: AnnouncementRepository;
  /** P08 (SH-1…SH-6) operations; live adapter only — absent in Mock Mode, where the controls are not offered. */
  shared?: SharedRepository;
  /** Simulated live stream (mock only). Returns the unsubscribe function. */
  subscribe(listener: (event: MessagingEvent) => void): () => void;
}

export type { AgendaItem, Message, Rsvp };
