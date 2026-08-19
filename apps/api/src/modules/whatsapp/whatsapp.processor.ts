import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { PrismaService } from '../../prisma/prisma.service';
import { ConversationService, type InboundMessage } from './conversation.service';
import { WHATSAPP_TRANSPORT, type WhatsappTransport } from './whatsapp-transport';
import { MediaStorageService } from './media-storage.service';
import {
  WHATSAPP_QUEUE,
  type MediaDownloadJob,
  type MetaInboundMessage,
  type MetaWebhookPayload,
  type WebhookJob,
} from './whatsapp.queue';

// Outbound sends are rate-limited to stay inside Meta's messaging tier.
@Processor(WHATSAPP_QUEUE, { concurrency: 5, limiter: { max: 20, duration: 1000 } })
export class WhatsappProcessor extends WorkerHost {
  private readonly logger = new Logger(WhatsappProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly conversations: ConversationService,
    @Inject(WHATSAPP_TRANSPORT) private readonly wa: WhatsappTransport,
    private readonly media: MediaStorageService,
  ) {
    super();
  }

  async process(job: Job<WebhookJob | MediaDownloadJob>) {
    if (job.name === 'media') {
      return this.processMedia(job.data as MediaDownloadJob);
    }
    return this.ingest((job.data as WebhookJob).payload);
  }

  /**
   * Public so the simulator can drive the exact same path a Meta delivery takes.
   * Anything that only the queue reaches would be untested by the simulator.
   */
  async ingest(payload: MetaWebhookPayload) {
    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value;

        // Delivery/read receipts and send failures.
        for (const status of value.statuses ?? []) {
          await this.recordStatus(status);
        }

        for (const message of value.messages ?? []) {
          const profileName = value.contacts?.find((c) => c.wa_id === message.from)?.profile?.name;
          await this.handleMessage(message, profileName);
        }
      }
    }
  }

  private async handleMessage(message: MetaInboundMessage, profileName?: string) {
    // Meta retries on timeout. Without this check a single retried delivery
    // would create a second lead for the same "quiero rentar" message.
    const seen = await this.prisma.whatsappMessage.findUnique({
      where: { waMessageId: message.id },
      select: { id: true },
    });
    if (seen) {
      this.logger.debug(`Duplicate webhook for message ${message.id} — skipping`);
      return;
    }

    const inbound = this.toInbound(message, profileName);

    await this.conversations.handle(inbound);

    // Provider photos: the Meta media URL expires within minutes, so fetch now.
    if (inbound.mediaId) {
      const conversation = await this.prisma.whatsappConversation.findUnique({
        where: { phone: inbound.from },
        select: { id: true },
      });
      if (conversation) {
        await this.processMedia({
          mediaId: inbound.mediaId,
          conversationId: conversation.id,
          waMessageId: message.id,
        });
      }
    }

    await this.wa.markAsRead(message.id).catch(() => undefined);
  }

  private toInbound(message: MetaInboundMessage, profileName?: string): InboundMessage {
    const interactiveId =
      message.interactive?.list_reply?.id ??
      message.interactive?.button_reply?.id ??
      message.button?.payload;

    const text =
      message.text?.body ??
      message.interactive?.list_reply?.title ??
      message.interactive?.button_reply?.title ??
      message.button?.text ??
      message.image?.caption;

    const mediaId =
      message.image?.id ?? message.video?.id ?? message.document?.id ?? message.audio?.id;

    return {
      waMessageId: message.id,
      from: message.from,
      profileName,
      type: message.type,
      text,
      interactiveId,
      mediaId,
      raw: message as unknown as InboundMessage['raw'],
    };
  }

  private async processMedia(job: MediaDownloadJob) {
    const file = await this.wa.downloadMedia(job.mediaId);
    if (!file) return;

    const storageKey = await this.media.put(
      `whatsapp/${job.conversationId}/${job.mediaId}`,
      file.buffer,
      file.mimeType,
    );

    await this.prisma.whatsappMessage.updateMany({
      where: { waMessageId: job.waMessageId },
      data: { storageKey },
    });

    this.logger.log(`Stored media ${job.mediaId} at ${storageKey}`);
  }

  private async recordStatus(status: {
    id: string;
    status: string;
    errors?: Array<{ code: number; title: string }>;
  }) {
    const mapped = status.status.toUpperCase();
    const known = ['SENT', 'DELIVERED', 'READ', 'FAILED'];
    if (!known.includes(mapped)) return;

    await this.prisma.whatsappMessage.updateMany({
      where: { waMessageId: status.id },
      data: {
        status: mapped as 'SENT' | 'DELIVERED' | 'READ' | 'FAILED',
        errorMessage: status.errors?.[0]?.title,
      },
    });

    if (mapped === 'FAILED') {
      this.logger.error(
        `Outbound message ${status.id} failed: ${status.errors?.[0]?.title ?? 'unknown'}`,
      );
    }
  }
}
