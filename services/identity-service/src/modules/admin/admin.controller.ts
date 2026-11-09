import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { AccountOrmEntity } from '../../database/entities/account.orm-entity';
import type { EmptyResponseDto } from '../../shared/dto/empty-response.dto';
import { clientContext, type ContextualRequest } from '../../shared/http/client-context';
import { CurrentAccount } from '../auth/decorators/current-account.decorator';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { AdminService } from './admin.service';
import type { AdminAuditLogsResponseDto } from './dto/admin-audit-logs-response.dto';
import type { AdminStatsDto } from './dto/admin-stats.dto';
import type { AdminUsersResponseDto } from './dto/admin-users-response.dto';
import { ListAdminUsersQueryDto } from './dto/list-admin-users-query.dto';
import { ListAuditLogsQueryDto } from './dto/list-audit-logs-query.dto';
import type { PasswordResetResponseDto } from './dto/password-reset-response.dto';
import { SetAccountStatusRequestDto } from './dto/set-account-status-request.dto';
import { AdminGuard } from './guards/admin.guard';

@Controller('admin')
@UseGuards(AccessTokenGuard, AdminGuard)
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('stats')
  async stats(): Promise<AdminStatsDto> {
    return this.adminService.statistics();
  }

  @Get('users')
  async users(@Query() query: ListAdminUsersQueryDto): Promise<AdminUsersResponseDto> {
    return this.adminService.listUsers(query);
  }

  @Patch('users/:userId/status')
  @HttpCode(HttpStatus.OK)
  async setUserStatus(
    @Param('userId') userId: string,
    @Body() input: SetAccountStatusRequestDto,
    @CurrentAccount() actor: AccountOrmEntity,
    @Req() request: ContextualRequest,
  ): Promise<EmptyResponseDto> {
    return this.adminService.setUserStatus(actor, userId, input, clientContext(request));
  }

  @Post('users/:userId/password-reset')
  @HttpCode(HttpStatus.ACCEPTED)
  async requestPasswordReset(
    @Param('userId') userId: string,
    @CurrentAccount() actor: AccountOrmEntity,
    @Req() request: ContextualRequest,
  ): Promise<PasswordResetResponseDto> {
    return this.adminService.requestPasswordReset(actor, userId, clientContext(request));
  }

  @Post('users/:userId/revoke-sessions')
  @HttpCode(HttpStatus.OK)
  async revokeSessions(
    @Param('userId') userId: string,
    @CurrentAccount() actor: AccountOrmEntity,
    @Req() request: ContextualRequest,
  ): Promise<EmptyResponseDto> {
    return this.adminService.revokeSessions(actor, userId, clientContext(request));
  }

  @Get('audit-logs')
  async auditLogs(@Query() query: ListAuditLogsQueryDto): Promise<AdminAuditLogsResponseDto> {
    return this.adminService.listAuditLogs({ limit: query.limit, cursor: query.cursor });
  }
}
