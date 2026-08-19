import { Injectable, Logger } from '@nestjs/common';
import { LeadSource, LeadStatus, LeadTopic, Prisma, UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ApiError } from '../../common/errors';
import { paginate, skipTake, type Pagination } from '../../common/dto/pagination';
import type { AuthUser } from '../auth/current-user';

export interface CreateLeadInput {
  source: LeadSource;
  topic: LeadTopic;
  contactPhone: string;
  contactName?: string;
  message?: string;
  context?: Prisma.InputJsonValue;
  propertyId?: string;
  conversationId?: string;
  /** The pending booking this lead is about, when the bot collected enough. */
  bookingId?: string;
}

export interface LeadFilters extends Pagination {
  status?: LeadStatus;
  source?: LeadSource;
  topic?: LeadTopic;
  assignedUserId?: string;
  propertyId?: string;
  unansweredHours?: number;
}

@Injectable()
export class LeadsService {
  private readonly logger = new Logger(LeadsService.name);

  constructor(private readonly prisma: PrismaService) {}

  private scopeFor(user: AuthUser): Prisma.LeadWhereInput {
    if (user.role === UserRole.PROVIDER) {
      if (!user.providerId) throw ApiError.forbidden('Provider account is not linked to a provider');
      // A provider only ever sees leads about their own properties.
      return { property: { providerId: user.providerId } };
    }
    return {};
  }

  create(input: CreateLeadInput) {
    return this.prisma.lead.create({
      data: {
        source: input.source,
        topic: input.topic,
        contactPhone: input.contactPhone,
        contactName: input.contactName,
        message: input.message,
        context: input.context ?? {},
        propertyId: input.propertyId,
        conversationId: input.conversationId,
        bookingId: input.bookingId,
      },
      include: {
        property: { select: { id: true, name: true, providerId: true, provider: { select: { whatsappPhone: true, name: true } } } },
      },
    });
  }

  async list(user: AuthUser, filters: LeadFilters) {
    const where: Prisma.LeadWhereInput = {
      deletedAt: null,
      ...this.scopeFor(user),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.source ? { source: filters.source } : {}),
      ...(filters.topic ? { topic: filters.topic } : {}),
      ...(filters.assignedUserId ? { assignedUserId: filters.assignedUserId } : {}),
      ...(filters.propertyId ? { propertyId: filters.propertyId } : {}),
      // "Nobody has replied in X hours" — the actual daily-use filter.
      ...(filters.unansweredHours
        ? {
            firstRespondedAt: null,
            status: { in: [LeadStatus.NEW, LeadStatus.ASSIGNED] },
            createdAt: { lt: new Date(Date.now() - filters.unansweredHours * 3600_000) },
          }
        : {}),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.lead.findMany({
        where,
        include: {
          property: { select: { id: true, name: true, slug: true } },
          assignedUser: { select: { id: true, name: true } },
          booking: { select: { id: true, code: true, status: true } },
        },
        orderBy: { createdAt: 'desc' },
        ...skipTake(filters),
      }),
      this.prisma.lead.count({ where }),
    ]);

    return paginate(data, total, filters);
  }

  async findOne(user: AuthUser, id: string) {
    const lead = await this.prisma.lead.findFirst({
      where: { id, deletedAt: null, ...this.scopeFor(user) },
      include: {
        property: true,
        assignedUser: { select: { id: true, name: true } },
        booking: true,
        conversation: {
          select: {
            id: true,
            phone: true,
            state: true,
            context: true,
            messages: { orderBy: { createdAt: 'desc' }, take: 30 },
          },
        },
      },
    });
    if (!lead) throw ApiError.notFound('Lead', id);
    return lead;
  }

  async assign(user: AuthUser, id: string, assignedUserId: string | null) {
    await this.findOne(user, id);
    return this.prisma.lead.update({
      where: { id },
      data: {
        assignedUserId,
        status: assignedUserId ? LeadStatus.ASSIGNED : LeadStatus.NEW,
      },
    });
  }

  async update(user: AuthUser, id: string, data: Prisma.LeadUncheckedUpdateInput) {
    const current = await this.findOne(user, id);

    // First staff touch stamps the response clock the ops dashboard reports on.
    const firstRespondedAt =
      !current.firstRespondedAt && data.status && data.status !== LeadStatus.NEW
        ? new Date()
        : undefined;

    const closedAt =
      data.status === LeadStatus.WON || data.status === LeadStatus.LOST ? new Date() : undefined;

    return this.prisma.lead.update({
      where: { id },
      data: { ...data, ...(firstRespondedAt ? { firstRespondedAt } : {}), ...(closedAt ? { closedAt } : {}) },
    });
  }

  /** Reporting: leads by source and by menu option. */
  async stats(user: AuthUser, from: Date, to: Date) {
    const where: Prisma.LeadWhereInput = {
      deletedAt: null,
      ...this.scopeFor(user),
      createdAt: { gte: from, lt: to },
    };

    const [bySource, byTopic, byStatus, total, converted] = await this.prisma.$transaction([
      this.prisma.lead.groupBy({ by: ['source'], where, _count: true, orderBy: undefined }),
      this.prisma.lead.groupBy({ by: ['topic'], where, _count: true, orderBy: undefined }),
      this.prisma.lead.groupBy({ by: ['status'], where, _count: true, orderBy: undefined }),
      this.prisma.lead.count({ where }),
      this.prisma.lead.count({ where: { ...where, bookingId: { not: null } } }),
    ]);

    return {
      total,
      converted,
      conversionRate: total === 0 ? 0 : Number((converted / total).toFixed(4)),
      bySource: bySource.map((r) => ({ source: r.source, count: r._count })),
      byTopic: byTopic.map((r) => ({ topic: r.topic, count: r._count })),
      byStatus: byStatus.map((r) => ({ status: r.status, count: r._count })),
    };
  }
}
