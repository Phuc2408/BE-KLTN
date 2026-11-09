import { Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../../shared/auth/access-token.guard';
import { CurrentUser, type AuthenticatedUser } from '../../shared/auth/current-user.decorator';
import { SharingService } from './sharing.service';

/** Invitation links: anyone may look one up; accepting or declining needs an account. */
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
  accept(@CurrentUser() user: AuthenticatedUser, @Param('token') token: string): Promise<unknown> {
    return this.sharingService.respond(token, user, 'accepted');
  }

  @Post('decline')
  @HttpCode(200)
  @UseGuards(AccessTokenGuard)
  decline(@CurrentUser() user: AuthenticatedUser, @Param('token') token: string): Promise<unknown> {
    return this.sharingService.respond(token, user, 'declined');
  }
}
