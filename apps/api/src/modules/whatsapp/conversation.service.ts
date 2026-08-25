import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  BookingStatus,
  BookingType,
  ConversationState,
  LeadSource,
  LeadTopic,
  MessageDirection,
  Prisma,
  ProviderStatus,
  type WhatsappConversation,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AvailabilityService, type AvailableProperty } from '../availability/availability.service';
import { BookingsService } from '../bookings/bookings.service';
import { LeadsService } from '../leads/leads.service';
import { WHATSAPP_TRANSPORT, type WhatsappTransport } from './whatsapp-transport';
import {
  parseBookingCode,
  parseDateRange,
  parseGuestCount,
  parseMenuOption,
  parseRefCode,
} from './text-parse';
import { formatISODate, parseISODate } from '../../common/date';
import { ApiError, ErrorCode } from '../../common/errors';

export interface InboundMessage {
  waMessageId: string;
  from: string;
  profileName?: string;
  type: string;
  text?: string;
  /** id of the tapped list row / reply button, if any. */
  interactiveId?: string;
  mediaId?: string;
  raw: Prisma.InputJsonValue;
}

/** Anything the bot has collected mid-flow, persisted between messages. */
interface ConversationContext {
  menuOption?: number;
  checkIn?: string;
  checkOut?: string;
  guests?: number;
  offered?: Array<{ id: string; name: string }>;
  selectedPropertyId?: string;
  refCode?: string;
  eventType?: string;
  buffetPreferences?: string;
  provider?: {
    name?: string;
    location?: string;
    capacity?: number;
    photos?: string[];
  };
  providerStep?: 'name' | 'location' | 'capacity' | 'photos';
}

/** A conversation idle this long is dead; next message starts at the menu. */
const SESSION_TTL_HOURS = 6;

/** Spanish labels for the catalog listing; the enum names are not customer-facing. */
const PROPERTY_TYPE_LABEL: Record<string, string> = {
  VILLA: 'Villa',
  FINCA: 'Finca',
  CASA: 'Casa',
  SALON_EVENTOS: 'Salón de eventos',
};

const MENU = `¿En qué te podemos ayudar?

1️⃣ Rentar una villa
2️⃣ Vi una publicación en TikTok/Instagram
3️⃣ Evento todo incluido
4️⃣ Cotizar un buffet
5️⃣ Tengo una reservación y tengo una duda
6️⃣ Tengo una villa/finca y quiero promocionarme
7️⃣ Ver todas nuestras propiedades

Responde con el número de la opción.`;

@Injectable()
export class ConversationService {
  private readonly logger = new Logger(ConversationService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(WHATSAPP_TRANSPORT) private readonly wa: WhatsappTransport,
    private readonly availability: AvailabilityService,
    private readonly leads: LeadsService,
    private readonly bookings: BookingsService,
  ) {}

  /**
   * Entry point for one inbound message. Called from the queue worker, never
   * inline in the webhook request.
   */
  async handle(msg: InboundMessage): Promise<void> {
    const conversation = await this.loadConversation(msg);

    await this.recordInbound(conversation.id, msg);

    // A human took this thread; the bot must not talk over staff.
    if (conversation.assignedToHuman) {
      this.logger.debug(`Conversation ${conversation.phone} is handed off — bot stays silent`);
      return;
    }

    const text = (msg.interactiveId ?? msg.text ?? '').trim();
    const ctx = (conversation.context ?? {}) as ConversationContext;

    // A first-ever contact gets the welcome + catalog before anything else.
    if (conversation.state === ConversationState.IDLE) {
      await this.sendWelcome(conversation, msg, ctx, text);
      return;
    }

    switch (conversation.state) {
      case ConversationState.MENU:
        return this.handleMenuChoice(conversation, ctx, text);
      case ConversationState.RENTAL_DATES:
        return this.handleRentalDates(conversation, ctx, text);
      case ConversationState.RENTAL_GUESTS:
        return this.handleRentalGuests(conversation, ctx, text);
      case ConversationState.RENTAL_PICK_PROPERTY:
        return this.handlePropertyPick(conversation, ctx, text);
      case ConversationState.CATALOG_BROWSE:
        return this.handleCatalogPick(conversation, ctx, text);
      case ConversationState.SOCIAL_IDENTIFY:
        return this.handleSocialIdentify(conversation, ctx, text);
      case ConversationState.EVENT_DETAILS:
        return this.handleEventDetails(conversation, ctx, text);
      case ConversationState.BUFFET_DETAILS:
        return this.handleBuffetDetails(conversation, ctx, text);
      case ConversationState.RESERVATION_LOOKUP:
        return this.handleReservationLookup(conversation, ctx, text);
      case ConversationState.PROVIDER_SIGNUP:
        return this.handleProviderSignup(conversation, ctx, msg, text);
      default:
        return this.showMenu(conversation, {});
    }
  }

  // -------------------------------------------------------------------------
  // Conversation plumbing
  // -------------------------------------------------------------------------

  private async loadConversation(msg: InboundMessage): Promise<WhatsappConversation> {
    const now = new Date();
    const existing = await this.prisma.whatsappConversation.findUnique({
      where: { phone: msg.from },
    });

    if (!existing) {
      return this.prisma.whatsappConversation.create({
        data: {
          phone: msg.from,
          displayName: msg.profileName,
          state: ConversationState.IDLE,
          lastInboundAt: now,
          // Meta's 24h free-form window. Past this, only templates may be sent.
          expiresAt: new Date(now.getTime() + 24 * 3600_000),
        },
      });
    }

    // Someone who went silent mid-flow three days ago should not come back to
    // "esperando fecha de check-in".
    const stale =
      existing.lastInboundAt &&
      now.getTime() - existing.lastInboundAt.getTime() > SESSION_TTL_HOURS * 3600_000;

    return this.prisma.whatsappConversation.update({
      where: { id: existing.id },
      data: {
        lastInboundAt: now,
        expiresAt: new Date(now.getTime() + 24 * 3600_000),
        displayName: msg.profileName ?? existing.displayName,
        ...(stale && !existing.assignedToHuman
          ? { state: ConversationState.IDLE, context: {} }
          : {}),
      },
    });
  }

  /**
   * A message typed by staff, not by the bot.
   *
   * Enforces Meta's 24-hour rule at the only place it can be enforced honestly:
   * outside the window a free-form send is not allowed, and pretending
   * otherwise would mean the message silently never arrives. The caller gets
   * `WHATSAPP_WINDOW_CLOSED` and can decide what to do about it.
   *
   * State is left alone. The thread already belongs to a human — moving the
   * bot's state machine because someone answered would be the bot talking over
   * the staff.
   */
  async sendStaffReply(conversationId: string, text: string) {
    const conversation = await this.prisma.whatsappConversation.findUnique({
      where: { id: conversationId },
    });
    if (!conversation) throw ApiError.notFound('Conversation', conversationId);

    if (!this.windowOpen(conversation)) {
      throw new ApiError(
        ErrorCode.WHATSAPP_WINDOW_CLOSED,
        'Pasaron más de 24 horas desde el último mensaje del huésped. Solo se puede escribir con una plantilla aprobada.',
        409,
      );
    }

    const sent = await this.wa.sendText(conversation.phone, text);

    const [message] = await this.prisma.$transaction([
      this.prisma.whatsappMessage.create({
        data: {
          conversationId: conversation.id,
          waMessageId: sent.messageId ?? `staff-${randomUUID()}`,
          direction: MessageDirection.OUTBOUND,
          type: 'text',
          body: text,
          status: 'SENT',
        },
      }),
      this.prisma.whatsappConversation.update({
        where: { id: conversation.id },
        // Staff answering *is* the handoff being honoured; keep the bot quiet.
        data: { lastOutboundAt: new Date(), assignedToHuman: true },
      }),
    ]);

    return message;
  }

  /** Meta's free-form window: 24h from the guest's last inbound message. */
  windowOpen(conversation: { expiresAt: Date | null }): boolean {
    return Boolean(conversation.expiresAt && conversation.expiresAt.getTime() > Date.now());
  }

  private recordInbound(conversationId: string, msg: InboundMessage) {
    return this.prisma.whatsappMessage.create({
      data: {
        conversationId,
        waMessageId: msg.waMessageId,
        direction: MessageDirection.INBOUND,
        type: msg.type,
        body: msg.text ?? msg.interactiveId,
        mediaId: msg.mediaId,
        payload: msg.raw,
      },
    });
  }

  private async reply(
    conversation: WhatsappConversation,
    body: string,
    nextState?: ConversationState,
    context?: ConversationContext,
  ) {
    const sent = await this.wa.sendText(conversation.phone, body);

    await this.prisma.$transaction([
      this.prisma.whatsappMessage.create({
        data: {
          conversationId: conversation.id,
          // Dry-run sends have no Meta id; keep the row unique anyway.
          waMessageId: sent.messageId ?? `local-${randomUUID()}`,
          direction: MessageDirection.OUTBOUND,
          type: 'text',
          body,
          status: 'SENT',
        },
      }),
      this.prisma.whatsappConversation.update({
        where: { id: conversation.id },
        data: {
          lastOutboundAt: new Date(),
          ...(nextState ? { state: nextState } : {}),
          ...(context ? { context: context as Prisma.InputJsonValue } : {}),
        },
      }),
    ]);
  }

  /**
   * Photos are part of what the guest saw, so they belong in the thread like
   * any other outbound message — otherwise the message log reads as if the bot
   * jumped straight from "¿cuál te interesa?" to the price.
   */
  private async sendPhoto(conversation: WhatsappConversation, url: string, caption: string) {
    const sent = await this.wa.sendImage(conversation.phone, url, caption);

    await this.prisma.whatsappMessage.create({
      data: {
        conversationId: conversation.id,
        waMessageId: sent.messageId ?? `local-${randomUUID()}`,
        direction: MessageDirection.OUTBOUND,
        type: 'image',
        body: caption,
        payload: { url },
        status: 'SENT',
      },
    });
  }

  private showMenu(conversation: WhatsappConversation, ctx: ConversationContext) {
    return this.reply(conversation, MENU, ConversationState.MENU, ctx);
  }

  // -------------------------------------------------------------------------
  // States
  // -------------------------------------------------------------------------

  private async sendWelcome(
    conversation: WhatsappConversation,
    msg: InboundMessage,
    ctx: ConversationContext,
    text: string,
  ) {
    // A guest arriving from a TikTok/IG bio link carries the property with them —
    // skip the "¿cuál publicación?" round-trip entirely.
    const refCode = parseRefCode(msg.text ?? '');
    if (refCode) {
      const property = await this.prisma.property.findFirst({
        where: { refCode, deletedAt: null },
        select: { id: true, name: true },
      });
      if (property) {
        await this.reply(
          conversation,
          `¡Hola! 👋 Veo que vienes por *${property.name}*.\n\n¿Para qué fechas la necesitas? (ej: 20/08 al 22/08)`,
          ConversationState.RENTAL_DATES,
          { ...ctx, menuOption: 2, refCode, selectedPropertyId: property.id },
        );
        return;
      }
    }

    const catalog = await this.prisma.property.findMany({
      where: { deletedAt: null, status: 'ACTIVE' },
      select: { name: true, capacity: true, basePrice: true, currency: true, type: true },
      orderBy: { basePrice: 'asc' },
      take: 8,
    });

    const catalogText = catalog.length
      ? `\n\n*Nuestros espacios:*\n${catalog
          .map(
            (p) =>
              `• *${p.name}* — hasta ${p.capacity} personas — desde ${p.currency} ${p.basePrice.toFixed(0)}`,
          )
          .join('\n')}`
      : '';

    await this.reply(
      conversation,
      `¡Hola! 👋 Bienvenido a *Espacios Con Piscina*.${catalogText}\n\n${MENU}`,
      ConversationState.MENU,
      ctx,
    );

    // If their very first message already stated intent, act on it now.
    const option = parseMenuOption(text);
    if (option) {
      const refreshed = await this.prisma.whatsappConversation.findUniqueOrThrow({
        where: { id: conversation.id },
      });
      await this.handleMenuChoice(refreshed, ctx, String(option));
    }
  }

  private async handleMenuChoice(
    conversation: WhatsappConversation,
    ctx: ConversationContext,
    text: string,
  ) {
    const option = parseMenuOption(text);

    if (!option) {
      return this.reply(
        conversation,
        `No entendí esa opción. 🙈\n\n${MENU}`,
        ConversationState.MENU,
        ctx,
      );
    }

    const next = { ...ctx, menuOption: option };

    switch (option) {
      case 1:
        return this.reply(
          conversation,
          '¡Perfecto! 🏝️ ¿Para qué fechas la necesitas?\n\nEjemplo: *20/08 al 22/08*',
          ConversationState.RENTAL_DATES,
          next,
        );
      case 2:
        return this.reply(
          conversation,
          '¡Genial que nos hayas encontrado! 📱\n\n¿Cuál publicación viste? Puedes pegarnos el enlace o escribirnos el nombre del lugar.',
          ConversationState.SOCIAL_IDENTIFY,
          next,
        );
      case 3:
        return this.reply(
          conversation,
          '¡Con gusto organizamos tu evento! 🎉\n\nCuéntanos en un solo mensaje:\n• Tipo de evento\n• Fecha\n• Número de invitados',
          ConversationState.EVENT_DETAILS,
          next,
        );
      case 4:
        return this.reply(
          conversation,
          '¡Vamos a cotizar tu buffet! 🍽️\n\nCuéntanos en un solo mensaje:\n• Fecha\n• Número de personas\n• Preferencias de menú',
          ConversationState.BUFFET_DETAILS,
          next,
        );
      case 5:
        return this.reply(
          conversation,
          'Con gusto revisamos tu reservación. 📋\n\nEnvíanos tu *código de reservación* (ejemplo: ECP-A1B2C3) o el nombre con el que reservaste.',
          ConversationState.RESERVATION_LOOKUP,
          next,
        );
      case 7:
        return this.showCatalog(conversation, next);
      case 6:
        return this.reply(
          conversation,
          '¡Excelente! 🏡 Nos encantaría promocionar tu propiedad.\n\nPara empezar: ¿cuál es el *nombre* de tu villa o finca?',
          ConversationState.PROVIDER_SIGNUP,
          { ...next, providerStep: 'name', provider: {} },
        );
      default:
        return this.showMenu(conversation, ctx);
    }
  }

  private async handleRentalDates(
    conversation: WhatsappConversation,
    ctx: ConversationContext,
    text: string,
  ) {
    const range = parseDateRange(text);

    if (!range) {
      return this.reply(
        conversation,
        'No pude leer esas fechas. 📅 Escríbelas así por favor: *20/08 al 22/08*',
        ConversationState.RENTAL_DATES,
        ctx,
      );
    }

    if (range.checkIn < new Date(new Date().toDateString())) {
      return this.reply(
        conversation,
        'Esa fecha ya pasó. 😅 ¿Para qué fechas futuras la necesitas?',
        ConversationState.RENTAL_DATES,
        ctx,
      );
    }

    return this.reply(
      conversation,
      `¡Anotado! *${formatISODate(range.checkIn)}* al *${formatISODate(range.checkOut)}*.\n\n¿Cuántas personas serán?`,
      ConversationState.RENTAL_GUESTS,
      { ...ctx, checkIn: formatISODate(range.checkIn), checkOut: formatISODate(range.checkOut) },
    );
  }

  private async handleRentalGuests(
    conversation: WhatsappConversation,
    ctx: ConversationContext,
    text: string,
  ) {
    const guests = parseGuestCount(text);

    if (!guests) {
      return this.reply(
        conversation,
        '¿Cuántas personas serán? Responde con un número, por favor. 🙂',
        ConversationState.RENTAL_GUESTS,
        ctx,
      );
    }

    // Live availability check — the bot never quotes a date that is already taken.
    const matches = await this.availability.search({
      checkIn: new Date(ctx.checkIn!),
      checkOut: new Date(ctx.checkOut!),
      guests,
      type: BookingType.OVERNIGHT,
      limit: 5,
    });

    if (!matches.length) {
      await this.createLeadAndHandoff(conversation, {
        topic: LeadTopic.VILLA_RENTAL,
        message: `Sin disponibilidad para ${guests} personas del ${ctx.checkIn} al ${ctx.checkOut}`,
        context: { ...ctx, guests },
      });

      return this.reply(
        conversation,
        `😔 No tenemos disponibilidad para ${guests} personas en esas fechas.\n\nUn asesor te escribirá enseguida con alternativas.`,
        ConversationState.HANDED_OFF,
        { ...ctx, guests },
      );
    }

    // Someone who came from the catalog already said which one they want.
    // Re-listing everything here would read as if we ignored them.
    let intro = `¡Tenemos ${matches.length} opción(es) disponible(s)! 🎉`;

    if (ctx.selectedPropertyId) {
      const chosen = matches.find((m) => m.id === ctx.selectedPropertyId);

      if (chosen) {
        const nextCtx = { ...ctx, guests, offered: [{ id: chosen.id, name: chosen.name }] };

        await this.reply(
          conversation,
          `¡*${chosen.name}* está libre del ${ctx.checkIn} al ${ctx.checkOut}! 🎉`,
          ConversationState.RENTAL_PICK_PROPERTY,
          nextCtx,
        );

        await this.sendOptionCards(conversation, [chosen], nextCtx);

        return this.reply(
          conversation,
          'Responde *1* para que un asesor te la reserve.',
          ConversationState.RENTAL_PICK_PROPERTY,
          nextCtx,
        );
      }

      // It is either taken or too small for the group. Say so — a silent switch
      // to other properties is how a guest ends up booking the wrong place.
      const name =
        (ctx.offered ?? []).find((o) => o.id === ctx.selectedPropertyId)?.name ?? 'Esa propiedad';
      intro = `😕 *${name}* no está disponible para ${guests} personas en esas fechas, pero sí tenemos:`;
    }

    const nextCtx: ConversationContext = {
      ...ctx,
      guests,
      // The shortlist replaces whatever the catalog offered, so the numbers
      // the guest sees are the numbers the next handler reads.
      offered: matches.map((m) => ({ id: m.id, name: m.name })),
      selectedPropertyId: undefined,
    };

    await this.reply(conversation, intro, ConversationState.RENTAL_PICK_PROPERTY, nextCtx);

    // The options go out as a photo catalogue, not as a text list: nobody picks
    // a villa off a line of text, and the same guest already sees photos when
    // they browse option 7. A list here would be the one place we describe a
    // property without showing it.
    await this.sendOptionCards(conversation, matches, nextCtx);

    return this.reply(
      conversation,
      'Responde con el *número* de la que te guste y te mando más fotos y detalles. 😊',
      ConversationState.RENTAL_PICK_PROPERTY,
      nextCtx,
    );
  }

  /**
   * One numbered photo card per available option.
   *
   * The number lives in the caption because a caption is the only text a guest
   * reads on an image — a numbered list underneath the photos gets scrolled
   * past, and then the reply "2" means nothing. A property with no photo still
   * gets its card as plain text: skipping it would shift every number after it.
   */
  private async sendOptionCards(
    conversation: WhatsappConversation,
    options: AvailableProperty[],
    ctx: ConversationContext,
  ) {
    for (const [index, option] of options.entries()) {
      const caption = [
        `*${index + 1}.* ${option.name}`,
        `👥 Hasta ${option.capacity} personas`,
        `💰 ${option.currency} ${option.quotedTotal} por ${option.nights} noche(s)`,
      ].join('\n');

      if (option.coverPhotoUrl) {
        await this.sendPhoto(conversation, option.coverPhotoUrl, caption);
      } else {
        await this.reply(conversation, caption, ConversationState.RENTAL_PICK_PROPERTY, ctx);
      }
    }
  }

  private async handlePropertyPick(
    conversation: WhatsappConversation,
    ctx: ConversationContext,
    text: string,
  ) {
    const index = Number(text.trim().replace(/[.)]/g, ''));
    const offered = ctx.offered ?? [];

    if (!Number.isInteger(index) || index < 1 || index > offered.length) {
      return this.reply(
        conversation,
        `Responde con un número del 1 al ${offered.length}, por favor. 🙂`,
        ConversationState.RENTAL_PICK_PROPERTY,
        ctx,
      );
    }

    const choice = offered[index - 1];
    const property = await this.prisma.property.findUnique({
      where: { id: choice.id },
      include: { photos: { orderBy: { position: 'asc' }, take: 6 } },
    });

    if (!property) return this.showMenu(conversation, ctx);

    for (const [index, photo] of property.photos.entries()) {
      await this.sendPhoto(
        conversation,
        photo.url,
        `*${property.name}* — foto ${index + 1} de ${property.photos.length}`,
      );
    }

    const amenities = property.amenities.length
      ? `\n\n*Incluye:* ${property.amenities.join(', ')}`
      : '';

    await this.createLeadAndHandoff(conversation, {
      topic: LeadTopic.VILLA_RENTAL,
      propertyId: property.id,
      message: `Interesado en ${property.name}, ${ctx.checkIn} al ${ctx.checkOut}, ${ctx.guests} personas`,
      context: { ...ctx, selectedPropertyId: property.id },
    });

    return this.reply(
      conversation,
      `*${property.name}*\n${property.description ?? ''}\n\n👥 Hasta ${property.capacity} personas${amenities}\n\n📅 ${ctx.checkIn} al ${ctx.checkOut}\n\n¡Un asesor te contactará en unos minutos para confirmar tu reserva! 🙌`,
      ConversationState.HANDED_OFF,
      { ...ctx, selectedPropertyId: property.id },
    );
  }

  private async handleSocialIdentify(
    conversation: WhatsappConversation,
    ctx: ConversationContext,
    text: string,
  ) {
    const refCode = parseRefCode(text);
    const property = refCode
      ? await this.prisma.property.findFirst({ where: { refCode, deletedAt: null } })
      : await this.prisma.property.findFirst({
          where: {
            deletedAt: null,
            status: 'ACTIVE',
            name: { contains: text.slice(0, 40), mode: 'insensitive' },
          },
        });

    if (property) {
      return this.reply(
        conversation,
        `¡Esa es *${property.name}*! 😍\n\n¿Para qué fechas la necesitas? (ej: 20/08 al 22/08)`,
        ConversationState.RENTAL_DATES,
        { ...ctx, selectedPropertyId: property.id },
      );
    }

    // Couldn't identify it — a human recognises their own posts instantly.
    await this.createLeadAndHandoff(conversation, {
      topic: LeadTopic.SOCIAL_POST,
      message: `Vio una publicación pero no identificamos la propiedad: "${text}"`,
      context: ctx,
      source: LeadSource.TIKTOK,
    });

    return this.reply(
      conversation,
      'Déjame conectarte con un asesor que identificará la publicación exacta. ¡Te escribe en un momento! 🙌',
      ConversationState.HANDED_OFF,
      ctx,
    );
  }

  private async handleEventDetails(
    conversation: WhatsappConversation,
    ctx: ConversationContext,
    text: string,
  ) {
    const range = parseDateRange(text);
    const guests = parseGuestCount(text);

    const packages = await this.prisma.eventPackage.findMany({
      where: { deletedAt: null, isActive: true },
      include: { tiers: { orderBy: { upToGuests: 'asc' } } },
      take: 5,
    });

    const packageText = packages.length
      ? `\n\n*Nuestros paquetes:*\n${packages
          .map((p) => {
            const tier = guests
              ? p.tiers.find((t) => t.upToGuests >= guests)
              : p.tiers[0];
            const price = tier ? ` — ${tier.currency} ${tier.price.toFixed(0)}` : '';
            return `• *${p.name}*${price}`;
          })
          .join('\n')}`
      : '';

    await this.createLeadAndHandoff(conversation, {
      topic: LeadTopic.EVENT,
      message: text,
      context: {
        ...ctx,
        eventType: text,
        guests: guests ?? undefined,
        checkIn: range ? formatISODate(range.checkIn) : undefined,
        checkOut: range ? formatISODate(range.checkOut) : undefined,
      },
    });

    return this.reply(
      conversation,
      `¡Gracias! 🎉${packageText}\n\nUn asesor de eventos te contactará enseguida con la propuesta completa.`,
      ConversationState.HANDED_OFF,
      ctx,
    );
  }

  private async handleBuffetDetails(
    conversation: WhatsappConversation,
    ctx: ConversationContext,
    text: string,
  ) {
    const guests = parseGuestCount(text);
    const range = parseDateRange(text);

    const plans = await this.prisma.buffetPlan.findMany({
      where: { deletedAt: null, isActive: true },
      orderBy: { pricePerPerson: 'asc' },
      take: 5,
    });

    const planText = plans.length
      ? `\n\n*Planes de buffet:*\n${plans
          .map((p) => {
            const total = guests ? ` (≈ ${p.currency} ${p.pricePerPerson.mul(guests).toFixed(0)} total)` : '';
            return `• *${p.name}* — ${p.currency} ${p.pricePerPerson.toFixed(0)} por persona${total}`;
          })
          .join('\n')}`
      : '';

    await this.createLeadAndHandoff(conversation, {
      topic: LeadTopic.BUFFET,
      message: text,
      context: {
        ...ctx,
        buffetPreferences: text,
        guests: guests ?? undefined,
        checkIn: range ? formatISODate(range.checkIn) : undefined,
      },
    });

    return this.reply(
      conversation,
      `¡Gracias! 🍽️${planText}\n\nUn asesor te confirmará disponibilidad y el menú final en un momento.`,
      ConversationState.HANDED_OFF,
      ctx,
    );
  }

  private async handleReservationLookup(
    conversation: WhatsappConversation,
    ctx: ConversationContext,
    text: string,
  ) {
    const code = parseBookingCode(text);
    const found = await this.bookings.lookupForGuest({
      ...(code ? { code } : {}),
      ...(code ? {} : { phone: conversation.phone }),
    });

    const summary = found.length
      ? found
          .map(
            (b) =>
              `*${b.code}* — ${b.property?.name ?? 'Evento'}\n📅 ${formatISODate(b.checkIn)} al ${formatISODate(b.checkOut)}\n👥 ${b.guestCount} personas\nEstado: ${this.humanStatus(b.status)}`,
          )
          .join('\n\n')
      : 'No encontré una reservación con esos datos.';

    // Either way the human gets the full context attached — the guest should
    // never have to repeat themselves.
    await this.createLeadAndHandoff(conversation, {
      topic: LeadTopic.EXISTING_RESERVATION,
      message: `Consulta sobre reservación: "${text}". Encontradas: ${found.length}`,
      context: { ...ctx, bookingCodes: found.map((b) => b.code) } as ConversationContext,
    });

    return this.reply(
      conversation,
      `${summary}\n\nUn asesor te atenderá enseguida para resolver tu duda. 🙌`,
      ConversationState.HANDED_OFF,
      ctx,
    );
  }

  private async handleProviderSignup(
    conversation: WhatsappConversation,
    ctx: ConversationContext,
    msg: InboundMessage,
    text: string,
  ) {
    const provider = ctx.provider ?? {};
    const step = ctx.providerStep ?? 'name';

    switch (step) {
      case 'name':
        return this.reply(
          conversation,
          `¡Gracias! ¿En qué *ubicación* está *${text}*? (ciudad o sector)`,
          ConversationState.PROVIDER_SIGNUP,
          { ...ctx, provider: { ...provider, name: text }, providerStep: 'location' },
        );

      case 'location':
        return this.reply(
          conversation,
          '¿Para cuántas *personas* tiene capacidad?',
          ConversationState.PROVIDER_SIGNUP,
          { ...ctx, provider: { ...provider, location: text }, providerStep: 'capacity' },
        );

      case 'capacity': {
        const capacity = parseGuestCount(text);
        if (!capacity) {
          return this.reply(
            conversation,
            'Responde con un número, por favor. Ejemplo: *20*',
            ConversationState.PROVIDER_SIGNUP,
            ctx,
          );
        }
        return this.reply(
          conversation,
          '¡Perfecto! Ahora envíanos *fotos* de la propiedad 📸\n\nCuando termines, escribe *listo*.',
          ConversationState.PROVIDER_SIGNUP,
          { ...ctx, provider: { ...provider, capacity }, providerStep: 'photos' },
        );
      }

      case 'photos': {
        // Photos arrive as media ids; the download worker persists them to S3.
        if (msg.mediaId) {
          const photos = [...(provider.photos ?? []), msg.mediaId];
          await this.prisma.whatsappConversation.update({
            where: { id: conversation.id },
            data: { context: { ...ctx, provider: { ...provider, photos } } as Prisma.InputJsonValue },
          });
          return;
        }

        const record = await this.prisma.provider.upsert({
          where: { whatsappPhone: conversation.phone },
          create: {
            name: provider.name ?? conversation.displayName ?? 'Sin nombre',
            contactName: conversation.displayName,
            whatsappPhone: conversation.phone,
            status: ProviderStatus.PENDING,
            signupPayload: { ...provider } as Prisma.InputJsonValue,
          },
          update: {
            name: provider.name ?? undefined,
            signupPayload: { ...provider } as Prisma.InputJsonValue,
          },
        });

        await this.leads.create({
          source: LeadSource.WHATSAPP,
          topic: LeadTopic.PROVIDER_SIGNUP,
          contactPhone: conversation.phone,
          contactName: provider.name,
          message: `Nueva solicitud de proveedor: ${provider.name} (${provider.location}, ${provider.capacity} personas)`,
          context: { providerId: record.id, ...provider } as Prisma.InputJsonValue,
          conversationId: conversation.id,
        });

        return this.reply(
          conversation,
          `¡Gracias, ${provider.name}! 🏡\n\nRecibimos tu solicitud (${provider.photos?.length ?? 0} foto(s)). Nuestro equipo la revisará y te contactará para completar tu publicación.`,
          ConversationState.HANDED_OFF,
          { ...ctx, provider: { ...provider } },
        );
      }

      default:
        return this.showMenu(conversation, ctx);
    }
  }

  // -------------------------------------------------------------------------
  // Handoff
  // -------------------------------------------------------------------------

  /**
   * Handoff is a state, not a hack: once a lead exists the conversation is
   * marked as owned by a human and the bot stops auto-replying in that thread.
   */
  private async createLeadAndHandoff(
    conversation: WhatsappConversation,
    params: {
      topic: LeadTopic;
      message: string;
      context: ConversationContext;
      propertyId?: string;
      source?: LeadSource;
    },
  ) {
    const propertyId = params.propertyId ?? params.context.selectedPropertyId;
    const booking = await this.pendingBookingFor(
      conversation,
      propertyId,
      params.context,
      params.topic,
    );

    const lead = await this.leads.create({
      source: params.source ?? LeadSource.WHATSAPP,
      topic: params.topic,
      contactPhone: conversation.phone,
      contactName: conversation.displayName ?? undefined,
      message: params.message,
      context: params.context as Prisma.InputJsonValue,
      propertyId,
      conversationId: conversation.id,
      // Only a booking this lead brought into existence. `Lead.bookingId` is
      // unique, so pointing a second lead at a stay already on the board would
      // fail the constraint and take the whole handoff down with it.
      bookingId: booking?.created ? booking.id : undefined,
    });

    await this.prisma.whatsappConversation.update({
      where: { id: conversation.id },
      data: { assignedToHuman: true },
    });

    // Provider-owned property? The provider is notified, not the in-house team.
    const notifyPhone = lead.property?.provider?.whatsappPhone;
    if (notifyPhone) {
      await this.wa
        .sendText(
          notifyPhone,
          `🔔 Nuevo lead para *${lead.property?.name}*\n${params.message}\nContacto: ${conversation.phone}`,
        )
        .catch((e) => this.logger.error(`Failed to notify provider ${notifyPhone}: ${e.message}`));
    }

    this.logger.log(`Lead ${lead.id} created from ${conversation.phone} (${params.topic})`);
    return lead;
  }


  /**
   * The whole catalog, availability deliberately not considered.
   *
   * Someone who asks "what do you have?" has not picked dates yet, and
   * answering with an availability-filtered list would hide most of the
   * business from them — worse, it would hide it silently. Dates get asked
   * once they say which one they like.
   */
  private async showCatalog(conversation: WhatsappConversation, ctx: ConversationContext) {
    const catalog = await this.prisma.property.findMany({
      where: { deletedAt: null, status: 'ACTIVE' },
      select: {
        id: true,
        name: true,
        city: true,
        capacity: true,
        basePrice: true,
        currency: true,
        type: true,
        photos: { orderBy: { position: 'asc' }, take: 1 },
      },
      orderBy: { basePrice: 'asc' },
      // A catalogue is a photo per property, so the cap is about how much
      // scrolling a guest will tolerate, not about a list limit.
      take: 8,
    });

    if (!catalog.length) {
      return this.reply(
        conversation,
        'Todavía no tenemos propiedades publicadas. 🙈 Un asesor te escribirá con opciones.',
        ConversationState.MENU,
        ctx,
      );
    }

    await this.reply(
      conversation,
      `*Nuestro catálogo* — ${catalog.length} espacio${catalog.length === 1 ? '' : 's'} 🏝️`,
      ConversationState.CATALOG_BROWSE,
      { ...ctx, offered: catalog.map((p) => ({ id: p.id, name: p.name })) },
    );

    // One photo per property, captioned with its number. A caption is the only
    // thing a guest reads on an image, so the number they must reply with has to
    // live there — a separate list underneath gets scrolled past.
    for (const [index, property] of catalog.entries()) {
      const caption = [
        `*${index + 1}.* ${property.name}${property.city ? ` — ${property.city}` : ''}`,
        `${PROPERTY_TYPE_LABEL[property.type] ?? property.type} · hasta ${property.capacity} personas`,
        `desde ${property.currency} ${property.basePrice.toFixed(0)} por noche`,
      ].join('\n');

      const cover = property.photos[0];

      if (cover) {
        await this.sendPhoto(conversation, cover.url, caption);
      } else {
        // A property with no photo still belongs in the catalogue; skipping it
        // would shift every number after it.
        await this.reply(conversation, caption, ConversationState.CATALOG_BROWSE, {
          ...ctx,
          offered: catalog.map((p) => ({ id: p.id, name: p.name })),
        });
      }
    }

    return this.reply(
      conversation,
      'Responde con el *número* de la que te interese y te mando más fotos y detalles. 😊',
      ConversationState.CATALOG_BROWSE,
      { ...ctx, offered: catalog.map((p) => ({ id: p.id, name: p.name })) },
    );
  }

  /**
   * Shows one catalog entry and then asks for dates.
   *
   * No lead is created here on purpose: browsing is not an enquiry, and a lead
   * per curious tap would bury the ones that mean something. The handoff still
   * happens at the end of the rental flow, once there are dates to act on.
   */
  private async handleCatalogPick(
    conversation: WhatsappConversation,
    ctx: ConversationContext,
    text: string,
  ) {
    const offered = ctx.offered ?? [];
    const index = Number(text.trim().replace(/[.)]/g, ''));

    if (!Number.isInteger(index) || index < 1 || index > offered.length) {
      // Someone who replies with a question instead of a number is answering
      // the menu, not this list.
      const option = parseMenuOption(text);
      if (option) return this.handleMenuChoice(conversation, ctx, text);

      return this.reply(
        conversation,
        `Responde con un número del 1 al ${offered.length} para ver esa propiedad. 🙂`,
        ConversationState.CATALOG_BROWSE,
        ctx,
      );
    }

    const property = await this.prisma.property.findFirst({
      where: { id: offered[index - 1].id, deletedAt: null, status: 'ACTIVE' },
      include: { photos: { orderBy: { position: 'asc' }, take: 6 } },
    });

    if (!property) return this.showCatalog(conversation, ctx);

    for (const [index, photo] of property.photos.entries()) {
      await this.sendPhoto(
        conversation,
        photo.url,
        `*${property.name}* — foto ${index + 1} de ${property.photos.length}`,
      );
    }

    const amenities = property.amenities.length
      ? `\n\n*Incluye:* ${property.amenities.join(', ')}`
      : '';

    return this.reply(
      conversation,
      `*${property.name}*${property.city ? ` — ${property.city}` : ''}\n${property.description ?? ''}\n\n👥 Hasta ${property.capacity} personas\n💰 Desde ${property.currency} ${property.basePrice.toFixed(0)} por noche${amenities}\n\n¿Para qué fechas la quieres? (ej: 20/08 al 22/08)`,
      ConversationState.RENTAL_DATES,
      { ...ctx, selectedPropertyId: property.id },
    );
  }

  /**
   * Turns a finished conversation into a booking in `LEAD` status, so the staff
   * member verifying it sees a row on the week grid — property, dates, guests,
   * quoted total — instead of parsing a sentence out of the lead's message.
   *
   * A `LEAD` booking deliberately holds no inventory: `bookings_no_overlap` and
   * every availability query cover only CONFIRMED/PAID_OFFLINE. An intention
   * must never make the next guest hear "no disponible".
   *
   * Nothing is created unless the bot actually collected a property and a date
   * range — a booking with neither says nothing the lead does not already say.
   * Failures are swallowed on purpose: the guest has already been told a human
   * is coming, and a bookkeeping row is not worth breaking that promise over.
   */
  private async pendingBookingFor(
    conversation: WhatsappConversation,
    propertyId: string | undefined,
    ctx: ConversationContext,
    topic: LeadTopic,
  ) {
    if (!propertyId || !ctx.checkIn || !ctx.checkOut || !ctx.guests) return null;

    const checkIn = parseISODate(ctx.checkIn);
    const checkOut = parseISODate(ctx.checkOut);

    // Asking twice about the same stay is one intention, not two.
    const existing = await this.prisma.booking.findFirst({
      where: {
        propertyId,
        guestPhone: conversation.phone,
        status: BookingStatus.LEAD,
        checkIn,
        checkOut,
        deletedAt: null,
        cancelledAt: null,
      },
      select: { id: true },
    });
    if (existing) return { id: existing.id, created: false };

    try {
      const booking = await this.bookings.create({
        propertyId,
        guestName: conversation.displayName ?? 'Huésped de WhatsApp',
        guestPhone: conversation.phone,
        guestCount: ctx.guests,
        type: bookingTypeFor(topic),
        status: BookingStatus.LEAD,
        source: LeadSource.WHATSAPP,
        checkIn,
        checkOut,
        notes: 'Creada por el bot de WhatsApp. Pendiente de confirmar con el huésped.',
      });

      this.logger.log(`Pending booking ${booking.code} created for ${conversation.phone}`);
      return { id: booking.id, created: true };
    } catch (error) {
      this.logger.error(
        `Could not create pending booking for ${conversation.phone}: ${(error as Error).message}`,
      );
      return null;
    }
  }

  private humanStatus(status: string): string {
    const map: Record<string, string> = {
      LEAD: 'Pendiente de confirmar',
      CONFIRMED: 'Confirmada ✅',
      PAID_OFFLINE: 'Pagada ✅',
      CANCELLED: 'Cancelada ❌',
      NO_SHOW: 'No show',
    };
    return map[status] ?? status;
  }
}

/**
 * A lead's topic already says what kind of booking this would become, and the
 * anti-overlap constraint keys on `type` — so a villa stay and an event on the
 * same property are separate inventories, and mislabelling one would let a real
 * conflict slip through later.
 */
function bookingTypeFor(topic: LeadTopic): BookingType {
  if (topic === LeadTopic.EVENT) return BookingType.EVENT;
  if (topic === LeadTopic.BUFFET) return BookingType.BUFFET;
  return BookingType.OVERNIGHT;
}
