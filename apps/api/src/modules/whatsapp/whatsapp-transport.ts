export interface ListRow {
  id: string;
  title: string;
  description?: string;
}

export interface ListSection {
  title: string;
  rows: ListRow[];
}

export interface SentMessage {
  /** Provider-side id, or null when the send was a dry run. */
  messageId: string | null;
}

/**
 * What the conversation layer is allowed to ask of a messaging provider.
 *
 * Two implementations exist for one reason: Meta is where this ends up, and
 * Twilio's sandbox is how it gets tested before Meta approves anything. They
 * are not equivalent — Twilio's sandbox has no interactive lists or buttons —
 * so the interface is the *lowest* common denominator plus degradations that
 * are explicit about what they dropped.
 */
export interface WhatsappTransport {
  sendText(to: string, body: string, previewUrl?: boolean): Promise<SentMessage>;
  sendList(
    to: string,
    params: { body: string; buttonText: string; sections: ListSection[]; header?: string; footer?: string },
  ): Promise<SentMessage>;
  sendButtons(to: string, body: string, buttons: Array<{ id: string; title: string }>): Promise<SentMessage>;
  sendImage(to: string, imageUrl: string, caption?: string): Promise<SentMessage>;
  sendTemplate(to: string, name: string, languageCode?: string, bodyParams?: string[]): Promise<SentMessage>;
  markAsRead(messageId: string): Promise<SentMessage>;
  downloadMedia(mediaRef: string): Promise<{ buffer: Buffer; mimeType: string } | null>;
}

/**
 * Simulator conversations are addressed with a `0` prefix. No E.164 number
 * begins with a zero, so the namespace can never collide with a real guest —
 * which is the point: this check is what keeps the simulator from sending.
 */
export const SIM_PHONE_PREFIX = '0';

export function isSimulatedPhone(phone: string): boolean {
  return phone.startsWith(SIM_PHONE_PREFIX);
}

export function isSimulatedRecipient(body: unknown): boolean {
  const to = (body as { to?: unknown } | null)?.to;
  return typeof to === 'string' && isSimulatedPhone(to);
}

/** Injection token. Which implementation answers is decided in the module. */
export const WHATSAPP_TRANSPORT = 'WHATSAPP_TRANSPORT';

/**
 * Interactive lists and buttons degrade to numbered text. The bot's parser
 * already accepts "1"/"2"/"3" from a typed reply, so a degraded list stays
 * answerable — it just looks plainer.
 */
export function flattenListToText(params: {
  body: string;
  sections: ListSection[];
  header?: string;
  footer?: string;
}): string {
  const rows = params.sections.flatMap((s) => s.rows);
  const numbered = rows.map((r, i) => `${i + 1}. ${r.title}${r.description ? ` — ${r.description}` : ''}`);

  return [params.header, params.body, numbered.join('\n'), params.footer]
    .filter(Boolean)
    .join('\n\n');
}

export function flattenButtonsToText(body: string, buttons: Array<{ title: string }>): string {
  const numbered = buttons.map((b, i) => `${i + 1}. ${b.title}`);
  return [body, numbered.join('\n')].join('\n\n');
}
