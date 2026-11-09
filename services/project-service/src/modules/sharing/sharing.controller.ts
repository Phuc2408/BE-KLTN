import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../../shared/auth/access-token.guard';
import { CurrentUser, type AuthenticatedUser } from '../../shared/auth/current-user.decorator';
import { CreateInvitationRequestDto } from './dto/create-invitation-request.dto';
import { UpdateMemberRoleRequestDto } from './dto/update-member-role-request.dto';
import { SharingService } from './sharing.service';

@Controller('projects/:projectId')
@UseGuards(AccessTokenGuard)
export class SharingController {
  constructor(private readonly sharingService: SharingService) {}

  @Get('members')
  listMembers(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
  ): Promise<unknown> {
    return this.sharingService.listMembers(projectId, user.id);
  }

  @Patch('members/:memberId')
  updateMemberRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('memberId') memberId: string,
    @Body() input: UpdateMemberRoleRequestDto,
  ): Promise<unknown> {
    return this.sharingService.updateMemberRole(projectId, user.id, memberId, input.role);
  }

  @Delete('members/:memberId')
  removeMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('memberId') memberId: string,
  ): Promise<unknown> {
    return this.sharingService.removeMember(projectId, user.id, memberId);
  }

  @Get('invitations')
  listInvitations(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
  ): Promise<unknown> {
    return this.sharingService.listInvitations(projectId, user.id);
  }

  @Post('invitations')
  invite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() input: CreateInvitationRequestDto,
  ): Promise<unknown> {
    return this.sharingService.invite(projectId, user, input.email, input.role);
  }

  @Delete('invitations/:invitationId')
  revokeInvitation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('invitationId') invitationId: string,
  ): Promise<unknown> {
    return this.sharingService.revokeInvitation(projectId, user.id, invitationId);
  }
}
