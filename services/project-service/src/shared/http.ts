import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  HttpException,
  HttpStatus,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Response } from 'express';

export class ApiException extends HttpException {
  constructor(
    public readonly code: string,
    message: string,
    status: HttpStatus,
  ) {
    super(message, status);
  }
}

/** Shapes every error as the contract's `ErrorResponse`. */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const status =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let message = 'An unexpected error occurred';
    let details: unknown;

    if (exception instanceof ApiException) {
      code = exception.code;
      message = exception.message;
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
    });
  }
}
