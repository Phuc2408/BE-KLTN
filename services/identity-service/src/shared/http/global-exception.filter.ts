import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  HttpException,
  HttpStatus,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiException } from './api-exception';
import type { RequestWithId } from './request-id.middleware';

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<Request & Partial<RequestWithId>>();
    const response = context.getResponse<Response>();

    const status =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let message = 'An unexpected error occurred';
    let details: unknown;

    if (exception instanceof ApiException) {
      code = exception.code;
      message = exception.message;
      details = exception.details;
    } else if (exception instanceof BadRequestException) {
      code = 'VALIDATION_FAILED';
      message = 'Request validation failed';
      const body = exception.getResponse();
      details =
        typeof body === 'object' && body !== null && 'message' in body ? body.message : undefined;
    } else if (exception instanceof HttpException) {
      message = exception.message;
    } else {
      console.error(exception);
    }

    if (/^\/api\/v1\/auth(?:\/|$)/.test(request.path)) {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Pragma', 'no-cache');
      const mappings: Record<string, [string, number]> = {
        AUTH_INVALID_CREDENTIALS: ['INVALID_CREDENTIALS', 401],
        AUTH_REFRESH_TOKEN_REUSED: ['INVALID_GRANT', 400],
        AUTH_REFRESH_TOKEN_INVALID: ['INVALID_GRANT', 400],
        AUTH_ACCESS_TOKEN_INVALID: ['INVALID_TOKEN', 401],
        ACCOUNT_BANNED: ['ACCOUNT_INACTIVE', 403],
        EMAIL_ALREADY_EXISTS: ['CONFLICT', 409],
        PASSWORD_RESET_EXPIRED: ['VALIDATION_ERROR', 400],
        VALIDATION_FAILED: ['VALIDATION_ERROR', 400],
        INTERNAL_ERROR: ['TEMPORARILY_UNAVAILABLE', 503],
      };
      const [errorCode, errorStatus] = mappings[code] ?? [code, status];
      const fields =
        typeof details === 'object' && details !== null && !Array.isArray(details)
          ? Object.fromEntries(
              Object.entries(details).filter(
                ([, value]) =>
                  Array.isArray(value) && value.every((item) => typeof item === 'string'),
              ),
            )
          : undefined;
      response
        .status(errorStatus)
        .json({
          success: false,
          error: {
            code: errorCode,
            message,
            ...(fields && Object.keys(fields).length ? { fields } : {}),
          },
        });
      return;
    }
    response.status(status).json({
      success: false,
      code,
      message,
      ...(details === undefined ? {} : { details }),
      requestId: request.requestId,
    });
  }
}
