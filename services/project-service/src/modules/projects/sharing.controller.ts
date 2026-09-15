import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AccessTokenGuard, CurrentUser } from './access-token.guard';
import { CreateInvitationRequestDto, UpdateMemberRoleRequestDto } from './sharing.dto';
import { SharingService } from './sharing.service';

@Controller('projects/:projectId')
@UseGuards(AccessTokenGuard)
export class ProjectSharingController {
  constructor(private readonly sharingService: SharingService) {}

  @Get('members')
  listMembers(
    @CurrentUser() user: CurrentUser,
    @Param('projectId') projectId: string,
  ): Promise<unknown> {
    return this.sharingService.listMembers(projectId, user.id);
  }

  @Patch('members/:memberId')
  updateMemberRole(
    @CurrentUser() user: CurrentUser,
    @Param('projectId') projectId: string,
    @Param('memberId') memberId: string,
    @Body() input: UpdateMemberRoleRequestDto,
  ): Promise<unknown> {
    return this.sharingService.updateMemberRole(projectId, user.id, memberId, input.role);
  }

  @Delete('members/:memberId')
  removeMember(
    @CurrentUser() user: CurrentUser,
    @Param('projectId') projectId: string,
    @Param('memberId') memberId: string,
  ): Promise<unknown> {
    return this.sharingService.removeMember(projectId, user.id, memberId);
  }

  @Get('invitations')
  listInvitations(
    @CurrentUser() user: CurrentUser,
    @Param('projectId') projectId: string,
  ): Promise<unknown> {
    return this.sharingService.listInvitations(projectId, user.id);
  }

  @Post('invitations')
  invite(
    @CurrentUser() user: CurrentUser,
    @Param('projectId') projectId: string,
    @Body() input: CreateInvitationRequestDto,
  ): Promise<unknown> {
    return this.sharingService.invite(projectId, user, input.email, input.role);
  }

  @Delete('invitations/:invitationId')
  revokeInvitation(
    @CurrentUser() user: CurrentUser,
    @Param('projectId') projectId: string,
    @Param('invitationId') invitationId: string,
  ): Promise<unknown> {
    return this.sharingService.revokeInvitation(projectId, user.id, invitationId);
  }
}

@Controller('invitations/:token')
export class InvitationsController {
  constructor(private readonly sharingService: SharingService) {}

  @Get()
  get(@Param('token') token: string): Promise<unknown> {
    return this.sharingService.getInvitation(token);
  }

  @Post('accept')
  @HttpCode(200)
  @UseGuards(AccessTokenGuard)
  accept(@CurrentUser() user: CurrentUser, @Param('token') token: string): Promise<unknown> {
    return this.sharingService.respond(token, user, 'accepted');
  }

  @Post('decline')
  @HttpCode(200)
  @UseGuards(AccessTokenGuard)
  decline(@CurrentUser() user: CurrentUser, @Param('token') token: string): Promise<unknown> {
    return this.sharingService.respond(token, user, 'declined');
  }
}
