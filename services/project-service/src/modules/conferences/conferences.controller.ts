import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { AccessTokenGuard } from '../../shared/auth/access-token.guard';
import { CurrentUser, type AuthenticatedUser } from '../../shared/auth/current-user.decorator';
import type { EmptyResponseDto } from '../../shared/dto/empty-response.dto';
import type {
  ConferenceDetailResponseDto,
  ConferenceDto,
  ConferenceGroupDto,
  ConferenceInviteDto,
  ConferenceListResponseDto,
  PaperDto,
} from './conference.types';
import { ConferencesService } from './conferences.service';
import {
  ConferenceSettingsRequestDto,
  CreateConferenceRequestDto,
} from './dto/conference-settings-request.dto';
import { CreatePaperRequestDto } from './dto/create-paper-request.dto';
import { EmailsRequestDto } from './dto/emails-request.dto';
import { GroupNameRequestDto } from './dto/group-name-request.dto';
import { RemindGroupRequestDto } from './dto/remind-group-request.dto';
import { PapersService } from './papers.service';

@Controller('conferences')
@UseGuards(AccessTokenGuard)
export class ConferencesController {
  constructor(
    private readonly conferences: ConferencesService,
    private readonly papers: PapersService,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser): Promise<ConferenceListResponseDto> {
    return this.conferences.list(user);
  }

  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: CreateConferenceRequestDto,
  ): Promise<ConferenceDto> {
    return this.conferences.create(input, user);
  }

  // Join links: /conferences/invites/:code, the conference's or one of its groups'.

  @Get('invites/:code')
  getInvite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('code') code: string,
  ): Promise<ConferenceInviteDto> {
    return this.conferences.getInvite(code, user);
  }

  @Post('invites/:code/join')
  @HttpCode(200)
  join(
    @CurrentUser() user: AuthenticatedUser,
    @Param('code') code: string,
  ): Promise<{ conferenceId: string }> {
    return this.conferences.join(code, user);
  }

  @Get(':conferenceId')
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conferenceId') conferenceId: string,
  ): Promise<ConferenceDetailResponseDto> {
    return this.conferences.get(conferenceId, user);
  }

  @Patch(':conferenceId')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conferenceId') conferenceId: string,
    @Body() input: ConferenceSettingsRequestDto,
  ): Promise<ConferenceDto> {
    return this.conferences.update(conferenceId, input, user);
  }

  @Delete(':conferenceId')
  delete(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conferenceId') conferenceId: string,
  ): Promise<EmptyResponseDto> {
    return this.conferences.delete(conferenceId, user);
  }

  @Post(':conferenceId/invite-code')
  @HttpCode(200)
  regenerateInvite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conferenceId') conferenceId: string,
  ): Promise<ConferenceDto> {
    return this.conferences.regenerateInvite(conferenceId, user);
  }

  @Put(':conferenceId/members')
  setMembers(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conferenceId') conferenceId: string,
    @Body() input: EmailsRequestDto,
  ): Promise<ConferenceDto> {
    return this.conferences.setMembers(conferenceId, input.emails, user);
  }

  @Put(':conferenceId/reviewers')
  setReviewers(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conferenceId') conferenceId: string,
    @Body() input: EmailsRequestDto,
  ): Promise<ConferenceDto> {
    return this.conferences.setReviewers(conferenceId, input.emails, user);
  }

  @Post(':conferenceId/papers')
  createPaper(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conferenceId') conferenceId: string,
    @Body() input: CreatePaperRequestDto,
  ): Promise<PaperDto> {
    return this.papers.create(conferenceId, input, user);
  }

  // ------------------------------------------------------------- groups

  @Post(':conferenceId/groups')
  createGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conferenceId') conferenceId: string,
    @Body() input: GroupNameRequestDto,
  ): Promise<ConferenceGroupDto> {
    return this.conferences.createGroup(conferenceId, input.name, user);
  }

  @Patch(':conferenceId/groups/:groupId')
  renameGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conferenceId') conferenceId: string,
    @Param('groupId') groupId: string,
    @Body() input: GroupNameRequestDto,
  ): Promise<ConferenceGroupDto> {
    return this.conferences.renameGroup(conferenceId, groupId, input.name, user);
  }

  @Delete(':conferenceId/groups/:groupId')
  deleteGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conferenceId') conferenceId: string,
    @Param('groupId') groupId: string,
  ): Promise<EmptyResponseDto> {
    return this.conferences.deleteGroup(conferenceId, groupId, user);
  }

  @Post(':conferenceId/groups/:groupId/invite-code')
  @HttpCode(200)
  regenerateGroupInvite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conferenceId') conferenceId: string,
    @Param('groupId') groupId: string,
  ): Promise<ConferenceGroupDto> {
    return this.conferences.regenerateGroupInvite(conferenceId, groupId, user);
  }

  @Post(':conferenceId/groups/:groupId/members')
  @HttpCode(200)
  addGroupMembers(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conferenceId') conferenceId: string,
    @Param('groupId') groupId: string,
    @Body() input: EmailsRequestDto,
  ): Promise<ConferenceGroupDto> {
    return this.conferences.addGroupMembers(conferenceId, groupId, input.emails, user);
  }

  @Delete(':conferenceId/groups/:groupId/members/:email')
  removeGroupMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conferenceId') conferenceId: string,
    @Param('groupId') groupId: string,
    @Param('email') email: string,
  ): Promise<ConferenceGroupDto> {
    return this.conferences.removeGroupMember(conferenceId, groupId, email, user);
  }

  @Post(':conferenceId/groups/:groupId/remind')
  @HttpCode(200)
  remindGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conferenceId') conferenceId: string,
    @Param('groupId') groupId: string,
    @Body() input: RemindGroupRequestDto,
  ): Promise<{ notified: number }> {
    return this.conferences.remindGroup(conferenceId, groupId, input.note ?? '', user);
  }
}
