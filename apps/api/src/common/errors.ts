import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * The bot backend branches on *why* something failed. String-matching an error
 * message is not a contract; this enum is.
 */
export const ErrorCode = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  NOT_FOUND: 'NOT_FOUND',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  DATE_UNAVAILABLE: 'DATE_UNAVAILABLE',
  INVALID_DATE_RANGE: 'INVALID_DATE_RANGE',
  CAPACITY_EXCEEDED: 'CAPACITY_EXCEEDED',
  INVALID_PHONE: 'INVALID_PHONE',
  VERSION_CONFLICT: 'VERSION_CONFLICT',
  DUPLICATE: 'DUPLICATE',
  IDEMPOTENCY_KEY_REUSED: 'IDEMPOTENCY_KEY_REUSED',
  WHATSAPP_WINDOW_CLOSED: 'WHATSAPP_WINDOW_CLOSED',
  INVALID_SIGNATURE: 'INVALID_SIGNATURE',
  INTERNAL: 'INTERNAL',
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

export interface ApiErrorBody {
  error_code: ErrorCodeValue;
  message: string;
  field?: string;
  details?: unknown;
}

export class ApiError extends HttpException {
  constructor(
    errorCode: ErrorCodeValue,
    message: string,
    status: HttpStatus,
    field?: string,
    details?: unknown,
  ) {
    const body: ApiErrorBody = { error_code: errorCode, message };
    if (field) body.field = field;
    if (details !== undefined) body.details = details;
    super(body, status);
  }

  static notFound(entity: string, id?: string) {
    return new ApiError(
      ErrorCode.NOT_FOUND,
      id ? `${entity} ${id} not found` : `${entity} not found`,
      HttpStatus.NOT_FOUND,
    );
  }

  static validation(message: string, field?: string, details?: unknown) {
    return new ApiError(
      ErrorCode.VALIDATION_FAILED,
      message,
      HttpStatus.UNPROCESSABLE_ENTITY,
      field,
      details,
    );
  }

  static dateUnavailable(message = 'Las fechas solicitadas ya no están disponibles') {
    return new ApiError(ErrorCode.DATE_UNAVAILABLE, message, HttpStatus.CONFLICT);
  }

  static versionConflict(message = 'This record was modified by someone else') {
    return new ApiError(ErrorCode.VERSION_CONFLICT, message, HttpStatus.CONFLICT);
  }

  static forbidden(message = 'Not allowed') {
    return new ApiError(ErrorCode.FORBIDDEN, message, HttpStatus.FORBIDDEN);
  }
}
