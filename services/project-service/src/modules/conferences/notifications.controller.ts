import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../../shared/auth/access-token.guard';
import { CurrentUser, type AuthenticatedUser } from '../../shared/auth/current-user.decorator';
import type { EmptyResponseDto } from '../../shared/dto/empty-response.dto';
import type { NotificationListResponseDto } from './conference.types';
import { MarkNotificationsReadRequestDto } from './dto/mark-notifications-read-request.dto';
import { NotificationsService } from './notifications.service';

@Controller('notifications')
@UseGuards(AccessTokenGuard)
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser): Promise<NotificationListResponseDto> {
    return this.notifications.list(user.email);
  }

  @Post('read')
  @HttpCode(200)
  markRead(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: MarkNotificationsReadRequestDto,
  ): Promise<EmptyResponseDto> {
    return this.notifications.markRead(user.email, input.ids);
  }
}
