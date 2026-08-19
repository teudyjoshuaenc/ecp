import { Body, Controller, Header, HttpCode, Logger, Post, UseGuards } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { ApiTags } from '@nestjs/swagger';
import { Queue } from 'bullmq';
import { Public } from '../auth/public.decorator';
import { fromWhatsappAddress } from './twilio-api.service';
import { TwilioSignatureGuard } from './twilio-signature.guard';
import { WHATSAPP_QUEUE, type MetaWebhookPayload, type WebhookJob } from './whatsapp.queue';

/** The form fields Twilio posts for an inbound WhatsApp message. */
export interface TwilioInboundForm {
  MessageSid?: string;
  From?: string;
  To?: string;
  Body?: string;
  ProfileName?: string;
  WaId?: string;
  NumMedia?: string;
  MediaUrl0?: string;
  MediaContentType0?: string;
}

/**
 * Twilio's inbound webhook, translated into the Meta envelope on the way in.
 *
 * Translating at the edge is the whole design: the processor, the state
 * machine and the idempotency check stay written against one payload shape, so
 * whatever is exercised through Twilio today is the same code path Meta will
 * drive later. The only Twilio-specific knowledge downstream is that media
 * references are URLs rather than ids.
 */
@ApiTags('whatsapp')
@Controller('whatsapp/twilio')
export class TwilioWebhookController {
  private readonly logger = new Logger(TwilioWebhookController.name);

  constructor(@InjectQueue(WHATSAPP_QUEUE) private readonly queue: Queue<WebhookJob>) {}

  /**
   * Same contract as the Meta webhook: verify, enqueue, return immediately.
   * Twilio times out at 15s and retries, and `MessageSid` is unique, so a
   * retry cannot produce a second lead.
   */
  @Public()
  @UseGuards(TwilioSignatureGuard)
  @Post('webhook')
  @HttpCode(200)
  @Header('Content-Type', 'text/xml')
  async receive(@Body() form: TwilioInboundForm) {
    const payload = toMetaPayload(form);

    if (payload) {
      await this.queue.add(
        'webhook',
        { payload, receivedAt: new Date().toISOString() },
        {
          attempts: 5,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: 1000,
          removeOnFail: 5000,
        },
      );
    } else {
      this.logger.warn(`Ignoring Twilio callback without a message: ${JSON.stringify(form)}`);
    }

    // An empty TwiML document: acknowledged, and Twilio sends nothing itself.
    return '<Response/>';
  }
}

export function toMetaPayload(form: TwilioInboundForm): MetaWebhookPayload | null {
  // Status callbacks hit the same URL and carry no message.
  if (!form.MessageSid || !form.From) return null;

  const from = form.WaId || fromWhatsappAddress(form.From);
  const mediaUrl = Number(form.NumMedia ?? '0') > 0 ? form.MediaUrl0 : undefined;
  const mimeType = form.MediaContentType0 ?? '';
  const kind = mediaKind(mimeType);

  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'TWILIO',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: fromWhatsappAddress(form.To ?? ''),
                phone_number_id: 'TWILIO',
              },
              contacts: [{ wa_id: from, profile: { name: form.ProfileName } }],
              messages: [
                {
                  id: form.MessageSid,
                  from,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: mediaUrl ? kind : 'text',
                  ...(form.Body ? { text: { body: form.Body } } : {}),
                  // Meta passes a media id; Twilio passes a URL. Downstream
                  // only forwards this value to `downloadMedia`, which each
                  // transport resolves its own way.
                  ...(mediaUrl
                    ? {
                        [kind]: {
                          id: mediaUrl,
                          mime_type: mimeType,
                          ...(kind === 'image' && form.Body ? { caption: form.Body } : {}),
                        },
                      }
                    : {}),
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function mediaKind(mimeType: string): 'image' | 'video' | 'audio' | 'document' {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('audio/')) return 'audio';
  return 'document';
}
