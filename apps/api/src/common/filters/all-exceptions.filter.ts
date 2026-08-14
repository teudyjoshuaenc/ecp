import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import { ApiErrorBody, ErrorCode } from '../errors';

/**
 * Every error leaves the API in one shape: { error_code, message, field? }.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    const { status, body } = this.normalize(exception);

    if (status >= 500) {
      this.logger.error(
        { correlationId: req.headers['x-correlation-id'], path: req.url, err: exception },
        'Unhandled exception',
      );
    }

    res.status(status).json(body);
  }

  private normalize(exception: unknown): { status: number; body: ApiErrorBody } {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const response = exception.getResponse();

      // Already in our shape (thrown via ApiError).
      if (typeof response === 'object' && response !== null && 'error_code' in response) {
        return { status, body: response as ApiErrorBody };
      }

      const message =
        typeof response === 'string'
          ? response
          : ((response as { message?: string | string[] }).message ?? exception.message);

      return {
        status,
        body: {
          error_code: this.codeForStatus(status),
          message: Array.isArray(message) ? message.join('; ') : message,
        },
      };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      return this.fromPrisma(exception);
    }

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: { error_code: ErrorCode.INTERNAL, message: 'Internal server error' },
    };
  }

  private fromPrisma(e: Prisma.PrismaClientKnownRequestError): {
    status: number;
    body: ApiErrorBody;
  } {
    switch (e.code) {
      case 'P2002': {
        const target = (e.meta?.target as string[] | undefined)?.join(', ');
        return {
          status: HttpStatus.CONFLICT,
          body: {
            error_code: ErrorCode.DUPLICATE,
            message: `A record with this ${target ?? 'value'} already exists`,
            field: target,
          },
        };
      }
      case 'P2025':
        return {
          status: HttpStatus.NOT_FOUND,
          body: { error_code: ErrorCode.NOT_FOUND, message: 'Record not found' },
        };
      case 'P2003':
        return {
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          body: {
            error_code: ErrorCode.VALIDATION_FAILED,
            message: 'Referenced record does not exist',
          },
        };
      default:
        // The exclusion constraint fires as a raw DB error, surfaced by Prisma
        // as P2010/unknown — treat overlap violations as a date conflict.
        if (e.message.includes('bookings_no_overlap')) {
          return {
            status: HttpStatus.CONFLICT,
            body: {
              error_code: ErrorCode.DATE_UNAVAILABLE,
              message: 'Las fechas solicitadas ya no están disponibles',
            },
          };
        }
        return {
          status: HttpStatus.INTERNAL_SERVER_ERROR,
          body: { error_code: ErrorCode.INTERNAL, message: 'Database error' },
        };
    }
  }

  private codeForStatus(status: number) {
    switch (status) {
      case 401:
        return ErrorCode.UNAUTHENTICATED;
      case 403:
        return ErrorCode.FORBIDDEN;
      case 404:
        return ErrorCode.NOT_FOUND;
      case 409:
        return ErrorCode.DUPLICATE;
      case 422:
        return ErrorCode.VALIDATION_FAILED;
      default:
        return ErrorCode.INTERNAL;
    }
  }
}
