import { CanActivate, ExecutionContext, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'node:crypto';
import type { Request } from 'express';
import { ApiError, ErrorCode } from '../../common/errors';

/**
 * Twilio signs each webhook with the account's auth token. The signature covers
 * the request URL *as Twilio called it* concatenated with the POST parameters
 * sorted by name — so the URL must be the public tunnel address, not the
 * localhost one Express sees behind it. That is why `TWILIO_WEBHOOK_URL` is a
 * setting and not something inferred: getting it wrong fails every request with
 * a signature error that looks like a wrong token.
 */
@Injectable()
export class TwilioSignatureGuard implements CanActivate {
  private readonly logger = new Logger(TwilioSignatureGuard.name);

  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const authToken = this.config.get<string>('TWILIO_AUTH_TOKEN');

    if (!authToken) {
      if (this.config.get('NODE_ENV') === 'production') {
        throw new ApiError(
          ErrorCode.INVALID_SIGNATURE,
          'Twilio signature verification is not configured',
          500,
        );
      }
      this.logger.warn('TWILIO_AUTH_TOKEN not set — skipping signature check (development only)');
      return true;
    }

    const received = req.headers['x-twilio-signature'];
    if (typeof received !== 'string') {
      throw new ApiError(ErrorCode.INVALID_SIGNATURE, 'Missing X-Twilio-Signature', 401);
    }

    const url = this.config.get<string>('TWILIO_WEBHOOK_URL');
    if (!url) {
      throw new ApiError(
        ErrorCode.INVALID_SIGNATURE,
        'TWILIO_WEBHOOK_URL must match the URL registered in the Twilio console',
        500,
      );
    }

    const expected = sign(authToken, url, req.body as Record<string, unknown>);

    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(received, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new ApiError(ErrorCode.INVALID_SIGNATURE, 'Invalid Twilio signature', 401);
    }

    return true;
  }
}

/** Twilio's scheme: URL + every POST param, sorted by name, key and value concatenated. */
export function sign(authToken: string, url: string, params: Record<string, unknown>): string {
  const payload = Object.keys(params ?? {})
    .sort()
    .reduce((acc, key) => acc + key + String(params[key] ?? ''), url);

  return crypto.createHmac('sha1', authToken).update(Buffer.from(payload, 'utf8')).digest('base64');
}
