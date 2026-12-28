import {
  BadRequestException,
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { isBadValueError } from '../utils/pg-errors';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(thrown: unknown, host: ArgumentsHost) {
    // A value the database cannot store is a bad request, not a server failure. The
    // details stay in the log: they can name tables and columns.
    let exception = thrown;
    if (isBadValueError(thrown)) {
      this.logger.warn(`Refused by the database: ${(thrown as Error).message}`);
      exception = new BadRequestException('A value in the request is not valid (out of range, too long, or in the wrong format)');
    }
    const ctx  = host.switchToHttp();
    const res  = ctx.getResponse<Response>();
    const req  = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const message =
      exception instanceof HttpException
        ? exception.getResponse()
        : 'Internal server error';

    if (status >= 500) {
      this.logger.error(
        `${req.method} ${req.url} → ${status}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    res.status(status).json({
      statusCode: status,
      timestamp:  new Date().toISOString(),
      path:       req.url,
      message:
        typeof message === 'object' && 'message' in (message as object)
          ? (message as { message: string }).message
          : message,
      errors:
        typeof message === 'object' && 'errors' in (message as object)
          ? (message as { errors: unknown }).errors
          : undefined,
    });
  }
}
