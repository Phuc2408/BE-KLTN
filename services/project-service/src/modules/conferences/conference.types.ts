/**
 * Conference review workflow: an advisor opens a conference, students form
 * groups, each group attaches LaTeX projects as papers and submits PDF
 * versions, and the advisor comments on them and approves one. These shapes
 * are what the frontend's `conference.type.ts` reads.
 */

/** The conference creator is its advisor; everyone they add is a student. */
export type ConferenceRole = 'advisor' | 'student';

/** `completed` = approved, and the advisor has downloaded the final PDF. */
export type PaperStatus = 'draft' | 'submitted' | 'changes_requested' | 'approved' | 'completed';

export type PaperEventType =
  'created' | 'submitted' | 'changes_requested' | 'approved' | 'completed';

export type ReviewDecision = 'changes_requested' | 'approved';

export interface ConferencePerson {
  id: string;
  name: string;
  email: string;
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
  /** Only the advisor gets the join code. */
  inviteCode: string | null;
  advisor: ConferencePerson;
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
  /** Only the advisor gets the join code. */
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

export interface PaperCommentDto {
  id: string;
  versionId: string;
  page: number;
  x: number;
  y: number;
  text: string;
  attachments: CommentAttachmentDto[];
  author: ConferencePerson;
  authorRole: ConferenceRole;
  createdAt: string;
  resolved: boolean;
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
