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

    response.status(status).json({
      success: false,
      code,
      message,
      ...(details === undefined ? {} : { details }),
      requestId: request.requestId,
    });
  }
}
