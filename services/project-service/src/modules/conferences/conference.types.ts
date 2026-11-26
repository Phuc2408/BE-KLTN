/**
 * Admin manages conferences/groups/assignments. Student groups attach projects
 * and submit PDF versions; assigned lecturers exchange comments and vote.
 * All current lecturers must approve the same PDF. These shapes
 * are what the frontend's `conference.type.ts` reads.
 */

/** Admin manages conferences; assigned lecturers review PDFs; members are students. */
export type ConferenceRole = 'admin' | 'advisor' | 'student';

/** `completed` = an assigned lecturer explicitly confirmed external submission. */
export type PaperStatus = 'draft' | 'submitted' | 'changes_requested' | 'approved' | 'completed';

export type PaperEventType =
  'created' | 'submitted' | 'changes_requested' | 'approved' | 'completed' | 'legacy_downloaded';

export type ReviewDecision = 'changes_requested' | 'approved';

export interface ConferencePerson {
  id: string;
  name: string;
  email: string;
}

export interface ConferenceReviewer {
  email: string;
  accountId: string | null;
  name: string;
}

export interface PaperReview {
  versionId: string;
  reviewer: ConferencePerson;
  decision: ReviewDecision;
  note: string;
  decidedAt: string;
  currentlyAssigned: boolean;
}

export interface ExternalSubmission {
  versionId: string;
  confirmedAt: string;
  confirmedBy: ConferencePerson;
}

export interface ConferenceDto {
  id: string;
  name: string;
  description: string;
  website: string;
  /** yyyy-mm-dd; submissions close at the end of that day. */
  deadline: string | null;
  maxPages: number | null;
  templateId: string;
  templateName: string;
  templateContent: string;
  /** Only Admin receives the join code. */
  inviteCode: string | null;
  advisor: ConferencePerson;
  createdBy: ConferencePerson;
  reviewers: ConferenceReviewer[];
  memberEmails: string[];
  createdAt: string;
}

export interface ConferenceSummaryDto extends ConferenceDto {
  paperCount: number;
  pendingCount: number;
  approvedCount: number;
  currentUserRole: ConferenceRole;
}

export interface ConferenceGroupDto {
  id: string;
  conferenceId: string;
  name: string;
  memberEmails: string[];
  /** Only Admin receives the join code. */
  inviteCode: string | null;
  createdAt: string;
}

export interface PaperVersionDto {
  id: string;
  number: number;
  fileName: string;
  size: number;
  pageCount: number | null;
  note: string;
  submittedAt: string;
  submittedBy: ConferencePerson;
}

export interface CommentAttachmentDto {
  id: string;
  name: string;
  mimeType: string;
  size: number;
}

export interface PdfTextSelection {
  quote: string;
  rects: { page: number; x: number; y: number; width: number; height: number }[];
}

export interface PaperCommentDto {
  id: string;
  versionId: string;
  /** Null coordinates identify feedback on the whole PDF version. */
  page: number | null;
  x: number | null;
  y: number | null;
  text: string;
  attachments: CommentAttachmentDto[];
  author: ConferencePerson;
  authorRole: ConferenceRole;
  createdAt: string;
  resolved: boolean;
  parentId: string | null;
  selection?: PdfTextSelection | null;
}

export interface PaperEventDto {
  id: string;
  type: PaperEventType;
  at: string;
  by: ConferencePerson;
  note: string;
  versionNumber: number | null;
}

export interface PaperDto {
  id: string;
  conferenceId: string;
  groupId: string;
  projectId: string;
  title: string;
  groupName: string;
  memberEmails: string[];
  status: PaperStatus;
  versions: PaperVersionDto[];
  comments: PaperCommentDto[];
  history: PaperEventDto[];
  approvedVersionId: string | null;
  reviews: PaperReview[];
  externalSubmissions: ExternalSubmission[];
  createdAt: string;
  updatedAt: string;
}

export interface ConferenceListResponseDto {
  conferences: ConferenceSummaryDto[];
}

export interface ConferenceDetailResponseDto {
  conference: ConferenceDto;
  /** Every group for the advisor; a student sees only their own. */
  groups: ConferenceGroupDto[];
  papers: PaperDto[];
  /** Students of the conference who are in no group yet. */
  ungroupedEmails: string[];
  currentUserRole: ConferenceRole;
}

export interface PaperDetailResponseDto {
  conference: ConferenceDto;
  paper: PaperDto;
  currentUserRole: ConferenceRole;
}

export interface PaperByProjectResponseDto {
  conference: ConferenceDto | null;
  paper: PaperDto | null;
  currentUserRole: ConferenceRole | null;
}

export interface PaperLinkDto {
  projectId: string;
  paperId: string;
  paperTitle: string;
  status: PaperStatus;
  conferenceId: string;
  conferenceName: string;
  groupName: string;
}

export interface PaperLinkListResponseDto {
  links: PaperLinkDto[];
}

export interface ConferenceInviteDto {
  conferenceId: string;
  name: string;
  advisorName: string;
  deadline: string | null;
  alreadyMember: boolean;
  /** Set when the link is a group's: joining also puts the caller in it. */
  groupName: string | null;
}

export interface NotificationDto {
  id: string;
  title: string;
  body: string;
  href: string;
  createdAt: string;
  read: boolean;
}

export interface NotificationListResponseDto {
  notifications: NotificationDto[];
}

// ---------------------------------------------------------------- rows

export interface ConferenceRow {
  id: string;
  name: string;
  description: string;
  website: string;
  deadline: string | null;
  maxPages: number | null;
  templateId: string;
  templateName: string;
  templateContent: string;
  inviteCode: string;
  advisorId: string;
  advisorName: string;
  advisorEmail: string;
  createdAt: Date;
  reviewers: ConferenceReviewer[];
}

export interface GroupRow {
  id: string;
  conferenceId: string;
  name: string;
  inviteCode: string;
  memberEmails: string[];
  createdAt: Date;
}

export interface PaperRow {
  id: string;
  conferenceId: string;
  groupId: string;
  projectId: string;
  title: string;
  groupName: string;
  memberEmails: string[];
  status: PaperStatus;
  approvedVersionId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConferenceSettings {
  name: string;
  description: string;
  website: string;
  deadline: string | null;
  maxPages: number | null;
  templateId: string;
  templateName: string;
  templateContent: string;
}
