import { toMetaPayload } from './twilio-webhook.controller';
import { fromWhatsappAddress, toWhatsappAddress } from './twilio-api.service';
import { sign } from './twilio-signature.guard';
import { flattenButtonsToText, flattenListToText } from './whatsapp-transport';

describe('Twilio address conversion', () => {
  it('strips the WhatsApp prefix down to the digits the database stores', () => {
    expect(fromWhatsappAddress('whatsapp:+18095551234')).toBe('18095551234');
  });

  it('is idempotent, so an already-formatted sender is not double-prefixed', () => {
    expect(toWhatsappAddress('whatsapp:+18095551234')).toBe('whatsapp:+18095551234');
    expect(toWhatsappAddress('18095551234')).toBe('whatsapp:+18095551234');
  });
});

describe('toMetaPayload', () => {
  const base = {
    MessageSid: 'SM123',
    From: 'whatsapp:+18095551234',
    To: 'whatsapp:+14155238886',
    ProfileName: 'Luis',
    Body: 'hola',
  };

  it('translates a text message into the Meta envelope', () => {
    const message = toMetaPayload(base)!.entry![0].changes![0].value.messages![0];

    expect(message.id).toBe('SM123');
    expect(message.from).toBe('18095551234');
    expect(message.type).toBe('text');
    expect(message.text?.body).toBe('hola');
  });

  it('carries the profile name so the conversation gets a display name', () => {
    const value = toMetaPayload(base)!.entry![0].changes![0].value;
    expect(value.contacts?.[0]).toEqual({ wa_id: '18095551234', profile: { name: 'Luis' } });
  });

  it('prefers WaId over parsing the From address', () => {
    const payload = toMetaPayload({ ...base, WaId: '18091112222' })!;
    expect(payload.entry![0].changes![0].value.messages![0].from).toBe('18091112222');
  });

  it('maps media to the matching type, keeping the URL where Meta puts an id', () => {
    const payload = toMetaPayload({
      ...base,
      NumMedia: '1',
      MediaUrl0: 'https://api.twilio.com/media/ME1',
      MediaContentType0: 'image/jpeg',
    })!;
    const message = payload.entry![0].changes![0].value.messages![0];

    expect(message.type).toBe('image');
    expect(message.image).toEqual({
      id: 'https://api.twilio.com/media/ME1',
      mime_type: 'image/jpeg',
      caption: 'hola',
    });
  });

  it('treats a non-image attachment as its own kind, not as an image', () => {
    const payload = toMetaPayload({
      ...base,
      Body: undefined,
      NumMedia: '1',
      MediaUrl0: 'https://api.twilio.com/media/ME2',
      MediaContentType0: 'application/pdf',
    })!;
    const message = payload.entry![0].changes![0].value.messages![0];

    expect(message.type).toBe('document');
    expect(message.document?.id).toBe('https://api.twilio.com/media/ME2');
  });

  it('ignores status callbacks, which reach the same URL without a message', () => {
    expect(toMetaPayload({ From: 'whatsapp:+18095551234' })).toBeNull();
  });
});

describe('Twilio signature', () => {
  // Twilio's own documented example, so a refactor that "still passes" against
  // our own output cannot silently drift away from their scheme.
  it('matches Twilio’s published example vector', () => {
    const signature = sign('12345', 'https://example.com/myapp.php?foo=1&bar=2', {
      Digits: '1234',
      To: '+18005551212',
      From: '+14158675310',
      Caller: '+14158675310',
      CallSid: 'CA1234567890ABCDE',
    });

    expect(signature).toBe('L/OH5YylLD5NRKLltdqwSvS0BnU=');
  });

  it('changes when a parameter changes', () => {
    const url = 'https://example.com/hook';
    const a = sign('token', url, { Body: 'hola' });
    const b = sign('token', url, { Body: 'adios' });
    expect(a).not.toBe(b);
  });
});

describe('interactive degradation', () => {
  it('numbers list rows across sections so a typed reply still answers', () => {
    const text = flattenListToText({
      body: '¿Cuál te interesa?',
      sections: [
        { title: 'Villas', rows: [{ id: 'a', title: 'Villa Palma', description: '8 personas' }] },
        { title: 'Fincas', rows: [{ id: 'b', title: 'Finca Sol' }] },
      ],
    });

    expect(text).toContain('1. Villa Palma — 8 personas');
    expect(text).toContain('2. Finca Sol');
  });

  it('numbers buttons the same way', () => {
    expect(flattenButtonsToText('¿Confirmas?', [{ title: 'Sí' }, { title: 'No' }])).toContain('1. Sí');
  });
});
