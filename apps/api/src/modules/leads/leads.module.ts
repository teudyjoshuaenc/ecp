import { Module } from '@nestjs/common';
import { IdempotencyService } from '../../common/idempotency.service';
import { AdminLeadsController, PublicLeadsController } from './leads.controller';
import { LeadsService } from './leads.service';

@Module({
  controllers: [PublicLeadsController, AdminLeadsController],
  providers: [LeadsService, IdempotencyService],
  exports: [LeadsService],
})
export class LeadsModule {}
