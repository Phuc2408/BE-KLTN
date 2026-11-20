import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  StreamableFile,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { AccessTokenGuard } from '../../shared/auth/access-token.guard';
import { CurrentUser, type AuthenticatedUser } from '../../shared/auth/current-user.decorator';
import type { EmptyResponseDto } from '../../shared/dto/empty-response.dto';
import type {
  PaperByProjectResponseDto,
  PaperCommentDto,
  PaperDetailResponseDto,
  PaperDto,
  PaperLinkListResponseDto,
} from './conference.types';
import { CreateCommentRequestDto } from './dto/create-comment-request.dto';
import { ResolveCommentRequestDto } from './dto/resolve-comment-request.dto';
import { ReviewPaperRequestDto } from './dto/review-paper-request.dto';
import { SubmitVersionRequestDto } from './dto/submit-version-request.dto';
import { UpdatePaperRequestDto } from './dto/update-paper-request.dto';
import { ConfirmSubmissionRequestDto } from './dto/confirm-submission-request.dto';
import {
  MAX_COMMENT_IMAGE_BYTES,
  MAX_COMMENT_IMAGES,
  MAX_PDF_BYTES,
  PapersService,
} from './papers.service';

/** Never rendered inline from the API origin; the app reads these as blobs. */
const download = (name: string): string =>
  `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;

@Controller('papers')
@UseGuards(AccessTokenGuard)
export class PapersController {
  constructor(private readonly papers: PapersService) {}

  /** Declared before `:paperId`, which would otherwise take "links" as an id. */
  @Get('links')
  links(@CurrentUser() user: AuthenticatedUser): Promise<PaperLinkListResponseDto> {
    return this.papers.links(user);
  }

  @Get('by-project/:projectId')
  byProject(
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
  ): Promise<PaperByProjectResponseDto> {
    return this.papers.byProject(projectId, user);
  }

  @Get(':paperId')
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paperId') paperId: string,
  ): Promise<PaperDetailResponseDto> {
    return this.papers.get(paperId, user);
  }

  @Patch(':paperId')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paperId') paperId: string,
    @Body() input: UpdatePaperRequestDto,
  ): Promise<PaperDto> {
    return this.papers.update(paperId, input.title, user);
  }

  /** Takes the paper out of its conference; the project is kept. */
  @Delete(':paperId')
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paperId') paperId: string,
  ): Promise<EmptyResponseDto> {
    return this.papers.remove(paperId, user);
  }

  @Post(':paperId/versions')
  @UseInterceptors(FileInterceptor('pdf', { limits: { fileSize: MAX_PDF_BYTES, files: 1 } }))
  submitVersion(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paperId') paperId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() input: SubmitVersionRequestDto,
  ): Promise<PaperDto> {
    return this.papers.submitVersion(paperId, file, input, user);
  }

  @Get(':paperId/versions/:versionId/pdf')
  async versionPdf(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paperId') paperId: string,
    @Param('versionId') versionId: string,
  ): Promise<StreamableFile> {
    const pdf = await this.papers.versionPdf(paperId, versionId, user);
    return new StreamableFile(pdf.body, {
      type: 'application/pdf',
      disposition: download(pdf.name),
    });
  }

  @Post(':paperId/comments')
  @UseInterceptors(
    FilesInterceptor('images', MAX_COMMENT_IMAGES, {
      limits: { fileSize: MAX_COMMENT_IMAGE_BYTES, files: MAX_COMMENT_IMAGES },
    }),
  )
  addComment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paperId') paperId: string,
    @UploadedFiles() images: Express.Multer.File[] | undefined,
    @Body() input: CreateCommentRequestDto,
  ): Promise<PaperCommentDto> {
    return this.papers.addComment(paperId, input, images ?? [], user);
  }

  @Get(':paperId/attachments/:attachmentId')
  async attachment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paperId') paperId: string,
    @Param('attachmentId') attachmentId: string,
  ): Promise<StreamableFile> {
    const image = await this.papers.attachment(paperId, attachmentId, user);
    return new StreamableFile(image.body, {
      type: image.mimeType,
      disposition: download(image.name),
    });
  }

  @Patch(':paperId/comments/:commentId')
  setCommentResolved(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paperId') paperId: string,
    @Param('commentId') commentId: string,
    @Body() input: ResolveCommentRequestDto,
  ): Promise<PaperCommentDto> {
    return this.papers.setCommentResolved(paperId, commentId, input.resolved, user);
  }

  @Delete(':paperId/comments/:commentId')
  deleteComment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paperId') paperId: string,
    @Param('commentId') commentId: string,
  ): Promise<EmptyResponseDto> {
    return this.papers.deleteComment(paperId, commentId, user);
  }

  @Post(':paperId/review')
  @HttpCode(200)
  review(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paperId') paperId: string,
    @Body() input: ReviewPaperRequestDto,
  ): Promise<PaperDto> {
    return this.papers.review(paperId, input.decision, input.note ?? '', user, input.versionId);
  }

  /** Compatibility route: now an explicit external-submission confirmation. */
  @Post(':paperId/complete')
  @HttpCode(200)
  complete(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paperId') paperId: string,
    @Body() input: ConfirmSubmissionRequestDto,
  ): Promise<PaperDto> {
    return this.papers.complete(paperId, user, input.versionId);
  }

  @Post(':paperId/external-submissions')
  @HttpCode(200)
  confirmExternalSubmission(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paperId') paperId: string,
    @Body() input: ConfirmSubmissionRequestDto,
  ): Promise<PaperDto> {
    return this.papers.complete(paperId, user, input.versionId);
  }
}
