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
import { clientContext, type ContextualRequest } from '../../shared/http/client-context';
import { CurrentAccount } from '../auth/decorators/current-account.decorator';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { AdminService } from './admin.service';
import { ListAdminUsersQueryDto } from './dto/list-admin-users-query.dto';
import { ListAuditLogsQueryDto } from './dto/list-audit-logs-query.dto';
import { SetAccountStatusRequestDto } from './dto/set-account-status-request.dto';
import { AdminGuard } from './guards/admin.guard';

const DEFAULT_AUDIT_LOG_LIMIT = 50;

@Controller('admin')
@UseGuards(AccessTokenGuard, AdminGuard)
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('stats')
  async stats(): Promise<unknown> {
    return this.adminService.statistics();
  }

  @Get('users')
  async users(@Query() query: ListAdminUsersQueryDto): Promise<unknown> {
    return this.adminService.listUsers(query);
  }

  @Patch('users/:userId/status')
  @HttpCode(HttpStatus.OK)
  async setUserStatus(
    @Param('userId') userId: string,
    @Body() input: SetAccountStatusRequestDto,
    @CurrentAccount() actor: AccountOrmEntity,
    @Req() request: ContextualRequest,
  ): Promise<unknown> {
    return this.adminService.setUserStatus(actor, userId, input, clientContext(request));
  }

  @Post('users/:userId/password-reset')
  @HttpCode(HttpStatus.ACCEPTED)
  async requestPasswordReset(
    @Param('userId') userId: string,
    @CurrentAccount() actor: AccountOrmEntity,
    @Req() request: ContextualRequest,
  ): Promise<unknown> {
    return this.adminService.requestPasswordReset(actor, userId, clientContext(request));
  }

  @Post('users/:userId/revoke-sessions')
  @HttpCode(HttpStatus.OK)
  async revokeSessions(
    @Param('userId') userId: string,
    @CurrentAccount() actor: AccountOrmEntity,
    @Req() request: ContextualRequest,
  ): Promise<unknown> {
    return this.adminService.revokeSessions(actor, userId, clientContext(request));
  }

  @Get('audit-logs')
  async auditLogs(@Query() query: ListAuditLogsQueryDto): Promise<unknown> {
    return this.adminService.listAuditLogs({
      limit: query.limit ?? DEFAULT_AUDIT_LOG_LIMIT,
      cursor: query.cursor,
    });
  }
}
