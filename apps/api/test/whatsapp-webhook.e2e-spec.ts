import { INestApplication, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as crypto from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { WHATSAPP_TRANSPORT } from '../src/modules/whatsapp/whatsapp-transport';
import { WhatsappProcessor } from '../src/modules/whatsapp/whatsapp.processor';
import { AvailabilityService } from '../src/modules/availability/availability.service';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';

/**
 * Most real bugs in a bot live in webhook parsing and its edge cases, not in
 * the core logic — so these tests drive actual Meta payload shapes rather than
 * calling internal functions with tidy arguments.
 */
// Set in test/setup-e2e.ts, which runs before the app module is imported.
const APP_SECRET = 'test-app-secret';

/**
 * Every run gets its own phone numbers and message ids. The app under test
 * registers a real BullMQ worker against the dev Redis, so anything posted over
 * HTTP is also processed in the background — fixed ids would collide with
 * leftovers from an earlier run and with the worker itself.
 */
const RUN = crypto.randomUUID().slice(0, 8);
const PHONE = `1809555${RUN.slice(0, 4).replace(/\D/g, '0').padEnd(4, '0')}`;
const HTTP_PHONE = `1809666${RUN.slice(0, 4).replace(/\D/g, '0').padEnd(4, '0')}`;
/** The rental flow hands off too, so it needs a thread of its own. */
const RENTAL_PHONE = `1809777${RUN.slice(0, 4).replace(/\D/g, '0').padEnd(4, '0')}`;
const id = (name: string) => `wamid.${RUN}.${name}`;

function metaPayload(messageId: string, body: string, from = PHONE) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA_ID',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '18090000000', phone_number_id: 'PHONE_ID' },
              contacts: [{ profile: { name: 'Test Guest' }, wa_id: from }],
              messages: [
                {
                  id: messageId,
                  from,
                  timestamp: '1786700000',
                  type: 'text',
                  text: { body },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function sign(payload: unknown) {
  return `sha256=${crypto
    .createHmac('sha256', APP_SECRET)
    .update(JSON.stringify(payload))
    .digest('hex')}`;
}

const job = (payload: unknown) => ({ data: { payload, receivedAt: '' }, name: 'webhook' });

describe('WhatsApp webhook (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let processor: WhatsappProcessor;
  let availability: AvailabilityService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      // Never call Meta from a test; assert on what we would have sent.
      .overrideProvider(WHATSAPP_TRANSPORT)
      .useValue({
        // Meta returns a distinct id per send, and so must the mock — the
        // outbound message log is keyed on it.
        sendText: jest.fn(() => Promise.resolve({ messageId: `out.${crypto.randomUUID()}` })),
        sendImage: jest.fn(() => Promise.resolve({ messageId: `out.${crypto.randomUUID()}` })),
        sendList: jest.fn(() => Promise.resolve({ messageId: `out.${crypto.randomUUID()}` })),
        sendButtons: jest.fn(() => Promise.resolve({ messageId: `out.${crypto.randomUUID()}` })),
        sendTemplate: jest.fn(() => Promise.resolve({ messageId: `out.${crypto.randomUUID()}` })),
        markAsRead: jest.fn().mockResolvedValue({ messageId: null }),
        downloadMedia: jest.fn().mockResolvedValue(null),
      })
      .compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();

    prisma = app.get(PrismaService);
    processor = app.get(WhatsappProcessor);
    availability = app.get(AvailabilityService);
  });

  afterAll(async () => {
    await prisma.lead.deleteMany({
      where: { contactPhone: { in: [PHONE, HTTP_PHONE, RENTAL_PHONE] } },
    });
    await prisma.booking.deleteMany({ where: { guestPhone: RENTAL_PHONE } });
    await prisma.whatsappConversation.deleteMany({
      where: { phone: { in: [PHONE, HTTP_PHONE, RENTAL_PHONE] } },
    });
    await app.close();
  });

  describe('signature verification', () => {
    it('rejects an unsigned POST', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/whatsapp/webhook')
        .send(metaPayload(id('unsigned'), 'hola', HTTP_PHONE))
        .expect(401);

      expect(res.body.error_code).toBe('INVALID_SIGNATURE');
    });

    it('rejects a tampered body', async () => {
      const signed = metaPayload(id('tampered'), 'hola', HTTP_PHONE);

      await request(app.getHttpServer())
        .post('/api/v1/whatsapp/webhook')
        .set('X-Hub-Signature-256', sign(signed))
        .send(metaPayload(id('tampered'), 'otra cosa', HTTP_PHONE))
        .expect(401);
    });

    it('accepts a correctly signed delivery and acknowledges immediately', async () => {
      const payload = metaPayload(id('signed'), 'hola', HTTP_PHONE);

      // Meta expects an answer in seconds: the handler queues and returns.
      await request(app.getHttpServer())
        .post('/api/v1/whatsapp/webhook')
        .set('X-Hub-Signature-256', sign(payload))
        .send(payload)
        .expect(200)
        .expect({ received: true });
    });
  });

  describe('verification handshake', () => {
    it('echoes the challenge when the token matches', async () => {
      const token = process.env.WHATSAPP_VERIFY_TOKEN ?? 'ecp-verify-token';
      await request(app.getHttpServer())
        .get('/api/v1/whatsapp/webhook')
        .query({ 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': '12345' })
        .expect(200)
        .expect('12345');
    });

    it('refuses a wrong token', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/whatsapp/webhook')
        .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '12345' })
        .expect(403);
    });
  });

  describe('idempotency', () => {
    it('processes a retried delivery exactly once', async () => {
      const payload = metaPayload(id('retry'), 'hola');

      // Meta retries on timeout; the same message must not be handled twice.
      await processor.process(job(payload) as never);
      await processor.process(job(payload) as never);

      const stored = await prisma.whatsappMessage.count({ where: { waMessageId: id('retry') } });
      expect(stored).toBe(1);
    });

    it('does not create duplicate leads when the final step is retried', async () => {
      // hola → welcome + menu; "5" → asks for the booking code; the code itself
      // is the message that creates the lead and hands off to a human.
      await processor.process(job(metaPayload(id('f1'), 'hola')) as never);
      await processor.process(job(metaPayload(id('f2'), '5')) as never);
      await processor.process(job(metaPayload(id('f3'), 'ECP-SEED01')) as never);
      // …and the retry of that very delivery:
      await processor.process(job(metaPayload(id('f3'), 'ECP-SEED01')) as never);

      const leads = await prisma.lead.count({ where: { contactPhone: PHONE } });
      expect(leads).toBe(1);
    });

    it('stops auto-replying once the thread is owned by a human', async () => {
      const conversation = await prisma.whatsappConversation.findUnique({
        where: { phone: PHONE },
      });
      expect(conversation?.assignedToHuman).toBe(true);

      const before = await prisma.whatsappMessage.count({
        where: { conversationId: conversation!.id, direction: 'OUTBOUND' },
      });

      await processor.process(job(metaPayload(id('after-handoff'), 'hola?')) as never);

      const after = await prisma.whatsappMessage.count({
        where: { conversationId: conversation!.id, direction: 'OUTBOUND' },
      });
      expect(after).toBe(before);
    });
  });

  describe('pending booking from a completed rental flow', () => {
    // hola → menu; 1 → rental; dates; guests; 1 → picks the first match, which
    // is the step that hands off to a human.
    const walkTheFlow = async (tag: string) => {
      for (const [step, text] of [
        ['a', 'hola'],
        ['b', '1'],
        ['c', '20/12 al 23/12'],
        ['d', '8'],
        ['e', '1'],
      ] as const) {
        await processor.process(job(metaPayload(id(`${tag}${step}`), text, RENTAL_PHONE)) as never);
      }
    };

    it('records what the guest asked for as a booking the staff can see', async () => {
      await walkTheFlow('r1');

      const booking = await prisma.booking.findFirst({
        where: { guestPhone: RENTAL_PHONE },
      });

      expect(booking).not.toBeNull();
      expect(booking!.status).toBe('LEAD');
      expect(booking!.guestCount).toBe(8);
      expect(booking!.propertyId).not.toBeNull();
      // The quote is the property's own price, not something the bot invented.
      expect(Number(booking!.totalAmount)).toBeGreaterThan(0);
    });

    it('links the lead to that booking', async () => {
      const lead = await prisma.lead.findFirst({ where: { contactPhone: RENTAL_PHONE } });
      const booking = await prisma.booking.findFirst({ where: { guestPhone: RENTAL_PHONE } });

      expect(lead?.bookingId).toBe(booking!.id);
    });

    it('does not hold the dates against the next guest', async () => {
      const booking = await prisma.booking.findFirst({ where: { guestPhone: RENTAL_PHONE } });

      // The whole point of LEAD: an intention is not a reservation. If this
      // ever flips, the bot starts telling real guests the villa is taken
      // because someone else asked about it and never replied.
      const free = await availability.isAvailable(
        booking!.propertyId!,
        booking!.checkIn,
        booking!.checkOut,
        booking!.type,
      );

      expect(free).toBe(true);
    });

    it('reuses the booking when the same guest asks about the same stay again', async () => {
      await prisma.whatsappConversation.update({
        where: { phone: RENTAL_PHONE },
        data: { assignedToHuman: false, state: 'IDLE', context: {} },
      });

      await walkTheFlow('r2');

      const bookings = await prisma.booking.count({ where: { guestPhone: RENTAL_PHONE } });
      expect(bookings).toBe(1);

      // The repeat inquiry is its own lead, but it does not claim the booking:
      // `Lead.bookingId` is unique, and a second claim would fail the insert
      // and take the handoff down with it.
      const leads = await prisma.lead.findMany({
        where: { contactPhone: RENTAL_PHONE },
        orderBy: { createdAt: 'asc' },
      });
      expect(leads).toHaveLength(2);
      expect(leads[1].bookingId).toBeNull();
    });
  });

  describe('unsupported message types', () => {
    it('survives a voice note without crashing the state machine', async () => {
      const payload = {
        object: 'whatsapp_business_account',
        entry: [
          {
            id: 'WABA_ID',
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  contacts: [{ profile: { name: 'Test Guest' }, wa_id: PHONE }],
                  messages: [
                    {
                      id: id('audio'),
                      from: PHONE,
                      timestamp: '1786700000',
                      type: 'audio',
                      audio: { id: 'media-123', mime_type: 'audio/ogg' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      };

      await expect(processor.process(job(payload) as never)).resolves.not.toThrow();

      const conversation = await prisma.whatsappConversation.findUnique({ where: { phone: PHONE } });
      expect(conversation).not.toBeNull();
    });
  });
});
