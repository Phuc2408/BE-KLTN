import { createHash, randomBytes } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../../shared/auth/current-user.decorator';
import type { EmptyResponseDto } from '../../shared/dto/empty-response.dto';
import { ApiException } from '../../shared/http';
import { isUuid } from '../../shared/validation';
import type { EditableRole } from '../projects/interfaces/project.interface';
import { ANY_ROLE, OWNER, ProjectsService } from '../projects/projects.service';
import type { InvitationActionResponseDto } from './dto/invitation-action-response.dto';
import type { InvitationDetailsDto } from './dto/invitation-details.dto';
import type { ProjectInvitationDto } from './dto/project-invitation.dto';
import type { ProjectInvitationsResponseDto } from './dto/project-invitations-response.dto';
import type { ProjectMembersResponseDto } from './dto/project-members-response.dto';
import { SharingRepository, type InvitationRow, type MemberRow } from './sharing.repository';

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

@Injectable()
export class SharingService {
  constructor(
    private readonly projects: ProjectsService,
    private readonly repository: SharingRepository,
  ) {}

  async listMembers(projectId: string, userId: string): Promise<ProjectMembersResponseDto> {
    const project = await this.projects.requireRole(projectId, userId, ANY_ROLE);
    const members = await this.repository.listMembers(projectId);
    return {
      currentUserRole: project.role,
      members: members.map((member) => ({
        // A member is identified by their account id within the project.
        id: member.userId,
        userId: member.userId,
        name: member.name,
        email: member.email,
        role: member.role,
        joinedAt: member.joinedAt.toISOString(),
      })),
    };
  }

  async updateMemberRole(
    projectId: string,
    userId: string,
    memberId: string,
    role: EditableRole,
  ): Promise<EmptyResponseDto> {
    await this.projects.requireRole(projectId, userId, OWNER);
    const member = await this.requireNonOwnerMember(projectId, memberId);
    await this.repository.setMemberRole(projectId, member.userId, role);
    return {};
  }

  async removeMember(
    projectId: string,
    userId: string,
    memberId: string,
  ): Promise<EmptyResponseDto> {
    await this.projects.requireRole(projectId, userId, OWNER);
    const member = await this.requireNonOwnerMember(projectId, memberId);
    await this.repository.removeMember(projectId, member.userId);
    return {};
  }

  async listInvitations(projectId: string, userId: string): Promise<ProjectInvitationsResponseDto> {
    await this.projects.requireRole(projectId, userId, OWNER);
    const invitations = await this.repository.listInvitations(projectId);
    return { invitations: invitations.map(toInvitation) };
  }

  async invite(
    projectId: string,
    user: AuthenticatedUser,
    email: string,
    role: EditableRole,
  ): Promise<ProjectInvitationDto> {
    await this.projects.requireRole(projectId, user.id, OWNER);
    if (await this.repository.hasMemberWithEmail(projectId, email)) {
      throw new ApiException(
        'MEMBER_ALREADY_EXISTS',
        'This person is already a member of the project',
        HttpStatus.CONFLICT,
      );
    }

    const token = randomBytes(32).toString('base64url');
    const invitation = await this.repository.upsertInvitation({
      projectId,
      email,
      role,
      tokenHash: hashToken(token),
      invitedBy: user,
      expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
    });
    // Only the hash is stored, so the link can be shown now and never again.
    // It is safe to show the owner: accepting still requires the invited email.
    return { ...toInvitation(invitation), inviteUrl: `/invitations/${token}` };
  }

  async revokeInvitation(
    projectId: string,
    userId: string,
    invitationId: string,
  ): Promise<EmptyResponseDto> {
    await this.projects.requireRole(projectId, userId, OWNER);
    const found =
      isUuid(invitationId) && (await this.repository.revokeInvitation(projectId, invitationId));
    if (!found) throw invitationNotFound();
    return {};
  }

  /** Public: the landing page shows the invitation before the user signs in. */
  async getInvitation(token: string): Promise<InvitationDetailsDto> {
    const invitation = await this.requireInvitation(token);
    return {
      projectId: invitation.projectId,
      projectTitle: invitation.projectTitle,
      inviterName: invitation.invitedByName,
      email: invitation.email,
      role: invitation.role,
      status: invitation.status,
      expiresAt: invitation.expiresAt.toISOString(),
    };
  }

  async respond(
    token: string,
    user: AuthenticatedUser,
    action: 'accepted' | 'declined',
  ): Promise<InvitationActionResponseDto> {
    const invitation = await this.requireInvitation(token);
    if (invitation.status === 'expired') {
      throw new ApiException('INVITATION_EXPIRED', 'This invitation has expired', HttpStatus.GONE);
    }
    if (invitation.status !== 'pending') throw alreadyResolved();
    if (invitation.email !== user.email.toLowerCase()) {
      throw new ApiException(
        'INVITATION_EMAIL_MISMATCH',
        `This invitation was sent to ${invitation.email}; sign in with that account`,
        HttpStatus.FORBIDDEN,
      );
    }

    const resolved =
      action === 'accepted'
        ? await this.repository.accept(invitation.id, user)
        : await this.repository.decline(invitation.id);
    if (!resolved) throw alreadyResolved();
    return { projectId: invitation.projectId, status: action };
  }

  private async requireNonOwnerMember(projectId: string, memberId: string): Promise<MemberRow> {
    const member = isUuid(memberId) ? await this.repository.findMember(projectId, memberId) : null;
    if (!member) {
      throw new ApiException('MEMBER_NOT_FOUND', 'Member not found', HttpStatus.NOT_FOUND);
    }
    if (member.role === 'owner') {
      throw new ApiException(
        'MEMBER_STATE_CONFLICT',
        'The project owner cannot be demoted or removed',
        HttpStatus.CONFLICT,
      );
    }
    return member;
  }

  private async requireInvitation(token: string): Promise<InvitationRow> {
    const invitation = await this.repository.findInvitationByTokenHash(hashToken(token));
    if (!invitation) throw invitationNotFound();
    return invitation;
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function toInvitation(invitation: InvitationRow): ProjectInvitationDto {
  return {
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    status: invitation.status,
    invitedByName: invitation.invitedByName,
    createdAt: invitation.createdAt.toISOString(),
    expiresAt: invitation.expiresAt.toISOString(),
  };
}

function invitationNotFound(): ApiException {
  return new ApiException('INVITATION_NOT_FOUND', 'Invitation not found', HttpStatus.NOT_FOUND);
}

function alreadyResolved(): ApiException {
  return new ApiException(
    'INVITATION_ALREADY_RESOLVED',
    'This invitation was already accepted, declined, or revoked',
    HttpStatus.CONFLICT,
  );
}
