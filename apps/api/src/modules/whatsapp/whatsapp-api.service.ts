import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  isSimulatedRecipient,
  type ListRow,
  type ListSection,
  type SentMessage,
  type WhatsappTransport,
} from './whatsapp-transport';

export type { ListRow, ListSection };

/**
 * Thin client over the Meta Cloud API.
 *
 * The 24-hour rule shapes this whole file: free-form messages are only allowed
 * within 24h of the user's last inbound message. Outside that window the only
 * legal send is an approved template — see `sendTemplate`.
 */
@Injectable()
export class WhatsappApiService implements WhatsappTransport {
  private readonly logger = new Logger(WhatsappApiService.name);

  constructor(private readonly config: ConfigService) {}

  private get baseUrl() {
    const version = this.config.get<string>('WHATSAPP_GRAPH_VERSION', 'v21.0');
    const phoneId = this.config.get<string>('WHATSAPP_PHONE_NUMBER_ID', '');
    return `https://graph.facebook.com/${version}/${phoneId}`;
  }

  private get token() {
    return this.config.get<string>('WHATSAPP_ACCESS_TOKEN', '');
  }

  private get enabled() {
    return Boolean(this.token && this.config.get('WHATSAPP_PHONE_NUMBER_ID'));
  }

  private async post(path: string, body: unknown): Promise<SentMessage> {
    if (!this.enabled || isSimulatedRecipient(body)) {
      // Two ways to end up here: no Meta credentials at all (the whole state
      // machine stays exercisable offline), or a recipient from the in-app
      // simulator. The second matters once credentials DO exist — a simulated
      // thread must never turn into a real send to a made-up number.
      this.logger.debug(`[whatsapp:dry-run] ${path} ${JSON.stringify(body)}`);
      return { messageId: null };
    }

    const res = await fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    const json = (await res.json()) as {
      messages?: Array<{ id: string }>;
      error?: { message: string; code: number };
    };

    if (!res.ok) {
      throw new Error(
        `WhatsApp API error ${res.status}: ${json.error?.message ?? 'unknown'} (code ${json.error?.code})`,
      );
    }

    return { messageId: json.messages?.[0]?.id ?? null };
  }

  sendText(to: string, body: string, previewUrl = false) {
    return this.post('/messages', {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: { preview_url: previewUrl, body },
    });
  }

  /** Interactive list — replaces "responde 1, 2, 3…" wherever Meta allows it. */
  sendList(to: string, params: {
    body: string;
    buttonText: string;
    sections: ListSection[];
    header?: string;
    footer?: string;
  }) {
    return this.post('/messages', {
      messaging_product: 'whatsapp',
      to,
      type: 'interactive',
      interactive: {
        type: 'list',
        ...(params.header ? { header: { type: 'text', text: params.header } } : {}),
        body: { text: params.body },
        ...(params.footer ? { footer: { text: params.footer } } : {}),
        action: {
          button: params.buttonText,
          // Meta caps lists at 10 rows per section.
          sections: params.sections.map((s) => ({ ...s, rows: s.rows.slice(0, 10) })),
        },
      },
    });
  }

  sendButtons(to: string, body: string, buttons: Array<{ id: string; title: string }>) {
    return this.post('/messages', {
      messaging_product: 'whatsapp',
      to,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: body },
        // Meta caps reply buttons at 3.
        action: {
          buttons: buttons.slice(0, 3).map((b) => ({
            type: 'reply',
            reply: { id: b.id, title: b.title.slice(0, 20) },
          })),
        },
      },
    });
  }

  sendImage(to: string, imageUrl: string, caption?: string) {
    return this.post('/messages', {
      messaging_product: 'whatsapp',
      to,
      type: 'image',
      image: { link: imageUrl, ...(caption ? { caption } : {}) },
    });
  }

  /**
   * The only thing sendable once the 24h window has closed. `name` must match a
   * template already approved in the WhatsApp Manager.
   */
  sendTemplate(
    to: string,
    name: string,
    languageCode = 'es',
    bodyParams: string[] = [],
  ) {
    return this.post('/messages', {
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name,
        language: { code: languageCode },
        ...(bodyParams.length
          ? {
              components: [
                {
                  type: 'body',
                  parameters: bodyParams.map((text) => ({ type: 'text', text })),
                },
              ],
            }
          : {}),
      },
    });
  }

  markAsRead(messageId: string) {
    return this.post('/messages', {
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: messageId,
    });
  }

  /**
   * Media arrives as an id. The download URL Meta hands back expires within
   * minutes, so this must be called by a worker immediately on receipt, not
   * lazily when an admin opens the lead.
   */
  async downloadMedia(mediaId: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    if (!this.enabled) return null;

    const version = this.config.get<string>('WHATSAPP_GRAPH_VERSION', 'v21.0');
    const metaRes = await fetch(`https://graph.facebook.com/${version}/${mediaId}`, {
      headers: { Authorization: `Bearer ${this.token}` },
    });
    if (!metaRes.ok) {
      this.logger.error(`Failed to resolve media ${mediaId}: ${metaRes.status}`);
      return null;
    }

    const meta = (await metaRes.json()) as { url: string; mime_type: string };

    const fileRes = await fetch(meta.url, {
      headers: { Authorization: `Bearer ${this.token}` },
    });
    if (!fileRes.ok) {
      this.logger.error(`Failed to download media ${mediaId}: ${fileRes.status}`);
      return null;
    }

    return {
      buffer: Buffer.from(await fileRes.arrayBuffer()),
      mimeType: meta.mime_type,
    };
  }
}
