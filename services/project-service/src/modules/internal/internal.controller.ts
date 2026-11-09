import { Body, Controller, Get, HttpCode, Param, Put, UseGuards } from '@nestjs/common';
import { CompileResultRequestDto } from './dto/compile-result-request.dto';
import type { CompileSourceDto } from './dto/compile-source.dto';
import type { ProjectAccessDto } from './dto/project-access.dto';
import { InternalTokenGuard } from './guards/internal-token.guard';
import { InternalService } from './internal.service';

/** Mounted outside the /api prefix, which is all the gateway proxies. */
@Controller('internal/projects/:projectId')
@UseGuards(InternalTokenGuard)
export class InternalController {
  constructor(private readonly internalService: InternalService) {}

  @Get('members/:userId')
  access(
    @Param('projectId') projectId: string,
    @Param('userId') userId: string,
  ): Promise<ProjectAccessDto> {
    return this.internalService.access(projectId, userId);
  }

  @Get('compile-source')
  compileSource(@Param('projectId') projectId: string): Promise<CompileSourceDto> {
    return this.internalService.compileSource(projectId);
  }

  @Put('compile-result')
  @HttpCode(204)
  recordCompileResult(
    @Param('projectId') projectId: string,
    @Body() input: CompileResultRequestDto,
  ): Promise<void> {
    return this.internalService.recordCompileResult(projectId, input);
  }
}
