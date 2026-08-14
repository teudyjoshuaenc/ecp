export const WHATSAPP_QUEUE = 'whatsapp';

/** Shape of the Meta Cloud API webhook payload we care about. */
export interface MetaWebhookPayload {
  object: string;
  entry?: Array<{
    id: string;
    changes?: Array<{
      field: string;
      value: {
        messaging_product: string;
        metadata?: { display_phone_number: string; phone_number_id: string };
        contacts?: Array<{ profile?: { name?: string }; wa_id: string }>;
        messages?: Array<MetaInboundMessage>;
        statuses?: Array<{
          id: string;
          status: string;
          recipient_id: string;
          errors?: Array<{ code: number; title: string }>;
        }>;
      };
    }>;
  }>;
}

export interface MetaInboundMessage {
  id: string;
  from: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  interactive?: {
    type: string;
    list_reply?: { id: string; title: string };
    button_reply?: { id: string; title: string };
  };
  image?: { id: string; mime_type: string; caption?: string };
  video?: { id: string; mime_type: string };
  document?: { id: string; mime_type: string; filename?: string };
  audio?: { id: string; mime_type: string };
  button?: { text: string; payload: string };
}

export interface WebhookJob {
  payload: MetaWebhookPayload;
  receivedAt: string;
}

export interface MediaDownloadJob {
  mediaId: string;
  conversationId: string;
  waMessageId: string;
}
