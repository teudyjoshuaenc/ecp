import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { LeadStatus, UserRole } from '@prisma/client';
import { z } from 'zod';
import { ApiError } from '../../common/errors';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { PrismaService } from '../../prisma/prisma.service';
import { CurrentUser, type AuthUser } from '../auth/current-user';
import { Roles } from '../auth/public.decorator';
import { LeadsService } from '../leads/leads.service';
import { ConversationService } from './conversation.service';

const replySchema = z.object({ text: z.string().trim().min(1).max(4096) });

/**
 * Lets staff answer a lead from the panel instead of switching to their phone.
 *
 * It lives in the WhatsApp module rather than in leads because that is where
 * the transport and the message log already are — wiring it the other way round
 * would make `LeadsModule` and `WhatsappModule` import each other.
 */
@ApiTags('admin/leads')
@Controller('admin/leads')
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.STAFF)
export class LeadReplyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly leads: LeadsService,
    private readonly conversations: ConversationService,
  ) {}

  /**
   * What the panel needs to know before offering a reply box: whether a
   * free-form message is still legal, and for how long.
   */
  @Get(':id/whatsapp')
  async thread(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    const conversation = await this.conversationFor(user, id);

    if (!conversation) {
      // Web leads have no WhatsApp thread at all; that is not an error.
      return { phone: null, canReply: false, windowExpiresAt: null, reason: 'NO_CONVERSATION' };
    }

    const open = this.conversations.windowOpen(conversation);

    return {
      phone: conversation.phone,
      canReply: open,
      windowExpiresAt: conversation.expiresAt,
      lastInboundAt: conversation.lastInboundAt,
      reason: open ? null : 'WINDOW_CLOSED',
    };
  }

  @Post(':id/reply')
  async reply(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(replySchema)) body: z.infer<typeof replySchema>,
  ) {
    const conversation = await this.conversationFor(user, id);
    if (!conversation) {
      throw ApiError.validation('Este lead no vino de WhatsApp, así que no hay hilo donde escribir');
    }

    const current = await this.prisma.lead.findUniqueOrThrow({
      where: { id },
      select: { firstRespondedAt: true, status: true },
    });

    const message = await this.conversations.sendStaffReply(conversation.id, body.text);

    const lead = await this.prisma.lead.update({
      where: { id },
      data: {
        // Answering is what "responded" means; the inbox's "sin responder"
        // filter reads this field, so leaving it to a separate click would keep
        // showing an answered lead as ignored. Stamped once, never overwritten.
        ...(current.firstRespondedAt ? {} : { firstRespondedAt: new Date() }),
        // A lead someone has written to is not "new" any more.
        ...(current.status === LeadStatus.NEW ? { status: LeadStatus.ASSIGNED } : {}),
        assignedUserId: user.id,
      },
    });

    return { lead, message };
  }

  private async conversationFor(user: AuthUser, leadId: string) {
    // Goes through the service so a provider cannot answer someone else's lead.
    const lead = await this.leads.findOne(user, leadId);

    if (lead.conversationId) {
      return this.prisma.whatsappConversation.findUnique({ where: { id: lead.conversationId } });
    }

    // Older leads predate the link but still have the phone.
    return this.prisma.whatsappConversation.findUnique({ where: { phone: lead.contactPhone } });
  }
}
