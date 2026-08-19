import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError, ErrorCode } from '../../common/errors';
import {
  flattenButtonsToText,
  flattenListToText,
  isSimulatedPhone,
  type ListSection,
  type SentMessage,
  type WhatsappTransport,
} from './whatsapp-transport';

const TWILIO_API = 'https://api.twilio.com/2010-04-01';

/**
 * Twilio's WhatsApp sandbox, used as a stand-in while Meta access is pending.
 *
 * It is deliberately a *different implementation*, not a flag inside the Meta
 * client: the two providers disagree about enough that pretending otherwise
 * would hide the disagreements. Specifically —
 *
 * - No interactive lists or buttons. Those degrade to numbered text here.
 * - No approved-template concept that maps onto Meta's. `sendTemplate` refuses
 *   rather than quietly sending free-form text, which outside the 24h window
 *   would be exactly the policy violation templates exist to prevent.
 * - Media arrives as a URL, not an id, so `downloadMedia` takes the URL.
 *
 * Numbers: the app stores digits (`18095551234`); Twilio wants
 * `whatsapp:+18095551234`. Conversion happens here and nowhere else.
 */
@Injectable()
export class TwilioApiService implements WhatsappTransport {
  private readonly logger = new Logger(TwilioApiService.name);

  constructor(private readonly config: ConfigService) {}

  private get accountSid() {
    return this.config.get<string>('TWILIO_ACCOUNT_SID', '');
  }

  private get authToken() {
    return this.config.get<string>('TWILIO_AUTH_TOKEN', '');
  }

  /** The sandbox sender, e.g. `whatsapp:+14155238886`. */
  private get from() {
    const raw = this.config.get<string>('TWILIO_WHATSAPP_FROM', '');
    return raw ? toWhatsappAddress(raw) : '';
  }

  private get enabled() {
    return Boolean(this.accountSid && this.authToken && this.from);
  }

  private get authHeader() {
    return `Basic ${Buffer.from(`${this.accountSid}:${this.authToken}`).toString('base64')}`;
  }

  private async send(to: string, fields: Record<string, string>): Promise<SentMessage> {
    if (!this.enabled || isSimulatedPhone(to)) {
      this.logger.debug(`[twilio:dry-run] to=${to} ${JSON.stringify(fields)}`);
      return { messageId: null };
    }

    const form = new URLSearchParams({
      From: this.from,
      To: toWhatsappAddress(to),
      ...fields,
    });

    const res = await fetch(`${TWILIO_API}/Accounts/${this.accountSid}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: this.authHeader,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form,
    });

    const json = (await res.json()) as { sid?: string; message?: string; code?: number };

    if (!res.ok) {
      throw new Error(
        `Twilio API error ${res.status}: ${json.message ?? 'unknown'} (code ${json.code})`,
      );
    }

    return { messageId: json.sid ?? null };
  }

  sendText(to: string, body: string) {
    return this.send(to, { Body: body });
  }

  /** No interactive lists in the sandbox — the rows become numbered text. */
  sendList(
    to: string,
    params: { body: string; buttonText: string; sections: ListSection[]; header?: string; footer?: string },
  ) {
    return this.send(to, { Body: flattenListToText(params) });
  }

  sendButtons(to: string, body: string, buttons: Array<{ id: string; title: string }>) {
    return this.send(to, { Body: flattenButtonsToText(body, buttons) });
  }

  sendImage(to: string, imageUrl: string, caption?: string) {
    return this.send(to, { MediaUrl: imageUrl, ...(caption ? { Body: caption } : {}) });
  }

  /**
   * Refuses on purpose. Twilio templates are a different product (Content API)
   * with its own approval flow, and the caller only reaches here when the 24h
   * window has closed — the one moment when sending plain text is not allowed.
   */
  sendTemplate(): Promise<SentMessage> {
    throw new ApiError(
      ErrorCode.WHATSAPP_WINDOW_CLOSED,
      'El transporte Twilio no envía plantillas: la ventana de 24h está cerrada y el seguimiento debe esperar a Meta',
      HttpStatus.CONFLICT,
    );
  }

  /** Twilio has no read-receipt call for inbound WhatsApp messages. */
  markAsRead(): Promise<SentMessage> {
    return Promise.resolve({ messageId: null });
  }

  /**
   * Unlike Meta, Twilio hands over a URL rather than an id — the webhook's
   * `MediaUrl0`. It is fetched with the same account credentials.
   */
  async downloadMedia(mediaUrl: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    if (!this.enabled) return null;

    const res = await fetch(mediaUrl, { headers: { Authorization: this.authHeader } });
    if (!res.ok) {
      this.logger.error(`Failed to download Twilio media ${mediaUrl}: ${res.status}`);
      return null;
    }

    return {
      buffer: Buffer.from(await res.arrayBuffer()),
      mimeType: res.headers.get('content-type') ?? 'application/octet-stream',
    };
  }
}

/** `18095551234` → `whatsapp:+18095551234`; already-prefixed values pass through. */
export function toWhatsappAddress(phone: string): string {
  if (phone.startsWith('whatsapp:')) return phone;
  return `whatsapp:+${phone.replace(/^\+/, '')}`;
}

/** `whatsapp:+18095551234` → `18095551234`, the form the database stores. */
export function fromWhatsappAddress(address: string): string {
  return address.replace(/^whatsapp:/, '').replace(/^\+/, '');
}
