import { Controller, Get, HttpCode, Logger, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { ApiTags } from '@nestjs/swagger';
import { Queue } from 'bullmq';
import type { Request } from 'express';
import { Public } from '../auth/public.decorator';
import { WhatsappSignatureGuard } from './whatsapp-signature.guard';
import { WHATSAPP_QUEUE, type WebhookJob } from './whatsapp.queue';
import { ApiError, ErrorCode } from '../../common/errors';

@ApiTags('whatsapp')
@Controller('whatsapp')
export class WhatsappController {
  private readonly logger = new Logger(WhatsappController.name);

  constructor(
    private readonly config: ConfigService,
    @InjectQueue(WHATSAPP_QUEUE) private readonly queue: Queue<WebhookJob>,
  ) {}

  /** Meta's one-time subscription handshake. */
  @Public()
  @Get('webhook')
  verify(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
  ) {
    const expected = this.config.get<string>('WHATSAPP_VERIFY_TOKEN');
    if (mode === 'subscribe' && token === expected) {
      this.logger.log('WhatsApp webhook verified');
      return challenge;
    }
    throw new ApiError(ErrorCode.INVALID_SIGNATURE, 'Verification failed', 403);
  }

  /**
   * Meta expects a response in a couple of seconds and retries on timeout.
   * So this handler does exactly two things: verify the signature, and put the
   * payload on a queue. Every DB write and outbound send happens in the worker.
   */
  @Public()
  @UseGuards(WhatsappSignatureGuard)
  @Post('webhook')
  @HttpCode(200)
  async receive(@Req() req: Request) {
    const body = req.body as WebhookJob['payload'];

    await this.queue.add(
      'webhook',
      { payload: body, receivedAt: new Date().toISOString() },
      {
        attempts: 5,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: 1000,
        removeOnFail: 5000,
      },
    );

    return { received: true };
  }
}
