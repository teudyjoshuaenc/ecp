import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * A flaky connection retrying "confirmar reserva" must never double-book or
 * double-notify. Callers pass the client's Idempotency-Key; the first call does
 * the work, every replay gets the original response back.
 */
@Injectable()
export class IdempotencyService {
  constructor(private readonly prisma: PrismaService) {}

  async run<T>(key: string | undefined, scope: string, work: () => Promise<T>): Promise<T> {
    if (!key) return work();

    const existing = await this.prisma.idempotencyKey.findUnique({ where: { key } });
    if (existing) return existing.response as T;

    const result = await work();

    await this.prisma.idempotencyKey.create({
      data: { key, scope, response: result as object },
    });

    return result;
  }

  /** Retention: keys older than 24h are worthless — Meta stops retrying long before. */
  async purgeOlderThan(hours = 24) {
    const cutoff = new Date(Date.now() - hours * 3600_000);
    const { count } = await this.prisma.idempotencyKey.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
    return count;
  }
}
