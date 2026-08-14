import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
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
import { AvailabilityService } from '../availability/availability.service';
import { BookingsService } from '../bookings/bookings.service';
import { LeadsService } from '../leads/leads.service';
import { WhatsappApiService } from './whatsapp-api.service';
import {
  parseBookingCode,
  parseDateRange,
  parseGuestCount,
  parseMenuOption,
  parseRefCode,
} from './text-parse';
import { formatISODate } from '../../common/date';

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

const MENU = `¿En qué te podemos ayudar?

1️⃣ Rentar una villa
2️⃣ Vi una publicación en TikTok/Instagram
3️⃣ Evento todo incluido
4️⃣ Cotizar un buffet
5️⃣ Tengo una reservación y tengo una duda
6️⃣ Tengo una villa/finca y quiero promocionarme

Responde con el número de la opción.`;

@Injectable()
export class ConversationService {
  private readonly logger = new Logger(ConversationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wa: WhatsappApiService,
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

    const list = matches
      .map(
        (p, i) =>
          `*${i + 1}.* ${p.name}\n   Hasta ${p.capacity} personas — ${p.currency} ${p.quotedTotal} por ${p.nights} noche(s)`,
      )
      .join('\n\n');

    return this.reply(
      conversation,
      `¡Tenemos ${matches.length} opción(es) disponible(s)! 🎉\n\n${list}\n\nResponde con el número para más información.`,
      ConversationState.RENTAL_PICK_PROPERTY,
      {
        ...ctx,
        guests,
        offered: matches.map((m) => ({ id: m.id, name: m.name })),
      },
    );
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
      include: { photos: { orderBy: { position: 'asc' }, take: 3 } },
    });

    if (!property) return this.showMenu(conversation, ctx);

    for (const photo of property.photos) {
      await this.wa.sendImage(conversation.phone, photo.url, property.name);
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
    const lead = await this.leads.create({
      source: params.source ?? LeadSource.WHATSAPP,
      topic: params.topic,
      contactPhone: conversation.phone,
      contactName: conversation.displayName ?? undefined,
      message: params.message,
      context: params.context as Prisma.InputJsonValue,
      propertyId: params.propertyId ?? params.context.selectedPropertyId,
      conversationId: conversation.id,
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
