import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '../../prisma/prisma.service';
import { toMetaPayload, type TwilioInboundForm } from './twilio-webhook.controller';
import { WHATSAPP_QUEUE, type WebhookJob } from './whatsapp.queue';

const TWILIO_API = 'https://api.twilio.com/2010-04-01';

interface TwilioMessageResource {
  sid: string;
  direction: string;
  from: string;
  to: string;
  body: string | null;
  num_media: string;
  date_sent: string | null;
  subresource_uris?: { media?: string };
}

/**
 * Pulls inbound messages instead of waiting to be pushed them.
 *
 * A Twilio trial account has nowhere to register an inbound webhook — the
 * setting lives behind the paid console — so on a trial the bot would be
 * write-only. Polling the Messages resource closes the loop: the messages are
 * translated by the same function the webhook uses and dropped on the same
 * queue, so the only untested thing versus a real deployment is the delivery
 * mechanism itself.
 *
 * It is development scaffolding and says so: it refuses to start in production,
 * where the webhook is both available and correct. Note the deliberate contrast
 * with the calendar sweep, which uses a BullMQ repeatable job precisely so two
 * API instances cannot double-fire — a plain timer is acceptable here only
 * because "one developer machine" is the entire supported deployment.
 */
@Injectable()
export class TwilioPollerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TwilioPollerService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  /**
   * Anything older than boot is history — the join message, yesterday's tests.
   * Replaying it on every restart would create leads for conversations that
   * already happened.
   */
  private watermark = new Date();

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    @InjectQueue(WHATSAPP_QUEUE) private readonly queue: Queue<WebhookJob>,
  ) {}

  onModuleInit() {
    const intervalMs = Number(this.config.get('TWILIO_POLL_MS', '0'));

    if (!intervalMs) return;

    if (this.config.get('NODE_ENV') === 'production') {
      this.logger.warn('TWILIO_POLL_MS is set but ignored in production — use the webhook');
      return;
    }

    if (!this.credentials) {
      this.logger.warn('TWILIO_POLL_MS is set but Twilio credentials are missing — not polling');
      return;
    }

    this.timer = setInterval(() => void this.poll(), intervalMs);
    this.logger.log(`Polling Twilio for inbound WhatsApp messages every ${intervalMs}ms`);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private get credentials() {
    const accountSid = this.config.get<string>('TWILIO_ACCOUNT_SID', '');
    const authToken = this.config.get<string>('TWILIO_AUTH_TOKEN', '');
    const to = this.config.get<string>('TWILIO_WHATSAPP_FROM', '');
    return accountSid && authToken && to ? { accountSid, authToken, to } : null;
  }

  private get authHeader() {
    const c = this.credentials!;
    return `Basic ${Buffer.from(`${c.accountSid}:${c.authToken}`).toString('base64')}`;
  }

  /** Public so a developer can force a pass without waiting for the interval. */
  async poll(): Promise<number> {
    const creds = this.credentials;
    if (!creds || this.running) return 0;

    this.running = true;
    try {
      const url = new URL(`${TWILIO_API}/Accounts/${creds.accountSid}/Messages.json`);
      // Messages addressed *to* the sandbox number are the inbound side.
      url.searchParams.set('To', creds.to);
      url.searchParams.set('PageSize', '20');

      const res = await fetch(url, { headers: { Authorization: this.authHeader } });
      if (!res.ok) {
        this.logger.error(`Twilio poll failed: ${res.status} ${await res.text()}`);
        return 0;
      }

      const { messages = [] } = (await res.json()) as { messages?: TwilioMessageResource[] };

      // Twilio returns newest first; the bot must read a conversation forwards.
      const fresh = messages
        .filter((m) => m.direction.startsWith('inbound'))
        .filter((m) => !m.date_sent || new Date(m.date_sent) >= this.watermark)
        .reverse();

      let queued = 0;
      for (const message of fresh) {
        if (await this.alreadySeen(message.sid)) continue;
        await this.enqueue(message);
        queued += 1;
      }

      return queued;
    } catch (error) {
      this.logger.error(`Twilio poll failed: ${(error as Error).message}`);
      return 0;
    } finally {
      this.running = false;
    }
  }

  /**
   * The processor dedupes too, but only after the job runs. Checking here keeps
   * the queue from filling with jobs whose only outcome is "already handled".
   */
  private async alreadySeen(sid: string) {
    const seen = await this.prisma.whatsappMessage.findUnique({
      where: { waMessageId: sid },
      select: { id: true },
    });
    return Boolean(seen);
  }

  private async enqueue(message: TwilioMessageResource) {
    const form: TwilioInboundForm = {
      MessageSid: message.sid,
      From: message.from,
      To: message.to,
      Body: message.body ?? undefined,
      NumMedia: message.num_media,
    };

    if (Number(message.num_media) > 0) {
      const media = await this.firstMedia(message);
      if (media) {
        form.MediaUrl0 = media.url;
        form.MediaContentType0 = media.contentType;
      }
    }

    const payload = toMetaPayload(form);
    if (!payload) return;

    await this.queue.add(
      'webhook',
      { payload, receivedAt: new Date().toISOString() },
      { attempts: 3, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: 1000 },
    );

    this.logger.debug(`Queued inbound ${message.sid} from ${message.from}`);
  }

  /**
   * The list response carries a media *subresource path*, not a URL, so the
   * actual media reference costs one more call. Only the first attachment is
   * followed — the bot reads one photo per message.
   */
  private async firstMedia(message: TwilioMessageResource) {
    const path = message.subresource_uris?.media;
    if (!path) return null;

    const res = await fetch(`https://api.twilio.com${path}`, {
      headers: { Authorization: this.authHeader },
    });
    if (!res.ok) return null;

    const { media_list: list = [] } = (await res.json()) as {
      media_list?: Array<{ sid: string; content_type: string }>;
    };
    const first = list[0];
    if (!first) return null;

    return {
      url: `${TWILIO_API}/Accounts/${this.credentials!.accountSid}/Messages/${message.sid}/Media/${first.sid}`,
      contentType: first.content_type,
    };
  }
}
