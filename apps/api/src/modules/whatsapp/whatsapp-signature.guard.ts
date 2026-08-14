import { CanActivate, ExecutionContext, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'node:crypto';
import type { Request } from 'express';
import { ApiError, ErrorCode } from '../../common/errors';

/**
 * The webhook endpoint is a public URL on the internet. Anyone can POST to it.
 * Meta signs every delivery with the app secret; unsigned or mis-signed bodies
 * are rejected before a single row is written.
 */
@Injectable()
export class WhatsappSignatureGuard implements CanActivate {
  private readonly logger = new Logger(WhatsappSignatureGuard.name);

  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request & { rawBody?: Buffer }>();
    const appSecret = this.config.get<string>('WHATSAPP_APP_SECRET');

    if (!appSecret) {
      // Refuse to run unverified in production; allow local dev without a secret.
      if (this.config.get('NODE_ENV') === 'production') {
        throw new ApiError(
          ErrorCode.INVALID_SIGNATURE,
          'Webhook signature verification is not configured',
          500,
        );
      }
      this.logger.warn('WHATSAPP_APP_SECRET not set — skipping signature check (development only)');
      return true;
    }

    const header = req.headers['x-hub-signature-256'];
    if (typeof header !== 'string' || !header.startsWith('sha256=')) {
      throw new ApiError(ErrorCode.INVALID_SIGNATURE, 'Missing X-Hub-Signature-256', 401);
    }

    if (!req.rawBody) {
      throw new ApiError(ErrorCode.INVALID_SIGNATURE, 'Raw body unavailable for verification', 500);
    }

    const expected = crypto
      .createHmac('sha256', appSecret)
      .update(req.rawBody)
      .digest('hex');

    const received = header.slice('sha256='.length);

    // Constant-time compare; a length mismatch would make timingSafeEqual throw.
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(received, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new ApiError(ErrorCode.INVALID_SIGNATURE, 'Invalid webhook signature', 401);
    }

    return true;
  }
}
