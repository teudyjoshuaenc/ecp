import { Body, Controller, Get, HttpStatus, Post, Query } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiTags } from '@nestjs/swagger';
import { BookingStatus, MessageDirection, UserRole } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ApiError, ErrorCode } from '../../common/errors';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { PrismaService } from '../../prisma/prisma.service';
import { Roles } from '../auth/public.decorator';
import { isSimulatedPhone, SIM_PHONE_PREFIX } from './whatsapp-transport';
import { WhatsappProcessor } from './whatsapp.processor';
import type { MetaWebhookPayload } from './whatsapp.queue';

/** Default thread, so opening the panel needs no setup. */
export const DEFAULT_SIM_PHONE = '0005550001';

const simPhone = z
  .string()
  .trim()
  .regex(/^0\d{5,17}$/, `Un teléfono simulado empieza con ${SIM_PHONE_PREFIX} y solo lleva dígitos`)
  .default(DEFAULT_SIM_PHONE);

const sendSchema = z.object({
  phone: simPhone,
  /** What the guest typed. Empty is meaningless — the bot needs something to read. */
  text: z.string().trim().min(1).max(4096),
  profileName: z.string().trim().max(80).optional(),
});

const resetSchema = z.object({ phone: simPhone });

/**
 * A fake guest for a real bot.
 *
 * The point is that nothing here is a second implementation of the state
 * machine: a simulated message is assembled into the same Meta payload shape a
 * real delivery has and handed to the same processor. What the simulator adds
 * is a way to *see* the reply, which in dry-run mode otherwise only exists as a
 * log line.
 *
 * Two things keep it from touching the real world: simulated phones live in a
 * `0`-prefixed namespace no E.164 number can reach, and `WhatsappApiService`
 * refuses to call Meta for those recipients even when credentials are present.
 */
@ApiTags('admin/whatsapp-sim')
@Controller('admin/whatsapp-sim')
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
export class WhatsappSimController {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly processor: WhatsappProcessor,
  ) {}

  /**
   * Injecting arbitrary inbound messages is a development affordance, not a
   * feature. In production the endpoint does not exist.
   */
  private assertEnabled() {
    if (this.config.get('NODE_ENV') === 'production') {
      throw new ApiError(
        ErrorCode.NOT_FOUND,
        'El simulador de WhatsApp no está disponible en producción',
        HttpStatus.NOT_FOUND,
      );
    }
  }

  @Post('send')
  async send(@Body(new ZodValidationPipe(sendSchema)) body: z.infer<typeof sendSchema>) {
    this.assertEnabled();

    await this.processor.ingest(this.payloadFor(body));

    return this.thread(body.phone);
  }

  @Get('thread')
  async thread(@Query('phone') phone = DEFAULT_SIM_PHONE) {
    this.assertEnabled();
    this.assertSimulated(phone);

    const conversation = await this.prisma.whatsappConversation.findUnique({
      where: { phone },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });

    if (!conversation) {
      // An unused thread is the normal starting state, not an error.
      return { phone, state: null, context: {}, assignedToHuman: false, messages: [] };
    }

    return {
      phone,
      state: conversation.state,
      context: conversation.context,
      // Once a lead exists the bot goes quiet on purpose. Without surfacing
      // this, that silence reads as a bug.
      assignedToHuman: conversation.assignedToHuman,
      messages: conversation.messages.map((m) => ({
        id: m.id,
        direction: m.direction,
        type: m.type,
        body: m.body,
        imageUrl:
          m.direction === MessageDirection.OUTBOUND && m.type === 'image'
            ? ((m.payload as { url?: string } | null)?.url ?? null)
            : null,
        createdAt: m.createdAt,
      })),
    };
  }

  /**
   * Flows are worth replaying from the top, and a half-finished conversation
   * would otherwise resume mid-state forever. Deletes the leads this thread
   * produced too — they are fake, and they would sit in the real inbox.
   */
  @Post('reset')
  async reset(@Body(new ZodValidationPipe(resetSchema)) body: z.infer<typeof resetSchema>) {
    this.assertEnabled();

    const conversation = await this.prisma.whatsappConversation.findUnique({
      where: { phone: body.phone },
      select: { id: true },
    });

    if (conversation) {
      await this.prisma.$transaction([
        this.prisma.lead.deleteMany({ where: { conversationId: conversation.id } }),
        // Messages go with it: the FK is ON DELETE CASCADE.
        this.prisma.whatsappConversation.delete({ where: { id: conversation.id } }),
      ]);
    }

    // Pending bookings are the part that shows up on the real week grid and in
    // "requiere atención". Leaving them behind means every rehearsal of a flow
    // adds a fake stay the team has to recognise and ignore.
    await this.prisma.booking.deleteMany({
      where: { guestPhone: body.phone, status: BookingStatus.LEAD },
    });

    return this.thread(body.phone);
  }

  private assertSimulated(phone: string) {
    if (!isSimulatedPhone(phone)) {
      throw ApiError.validation(
        `El simulador solo abre hilos que empiezan con ${SIM_PHONE_PREFIX}`,
        'phone',
      );
    }
  }

  /** The same envelope Meta posts, so the processor cannot tell the difference. */
  private payloadFor(body: z.infer<typeof sendSchema>): MetaWebhookPayload {
    return {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'SIMULATOR',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: {
                  display_phone_number: this.config.get<string>('WHATSAPP_PHONE_NUMBER_ID', 'SIM'),
                  phone_number_id: 'SIMULATOR',
                },
                contacts: [
                  { wa_id: body.phone, profile: { name: body.profileName ?? 'Huésped simulado' } },
                ],
                messages: [
                  {
                    // Unique per send: the processor dedupes on this, so a
                    // fixed id would make the second message vanish.
                    id: `sim.${randomUUID()}`,
                    from: body.phone,
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: 'text',
                    text: { body: body.text },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
  }
}
