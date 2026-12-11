import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Party } from './models/party.entity';
import { Invoice } from '../invoices/models/invoice.entity';
import { Payment } from '../payments/models/payment.entity';
import { PartiesService } from './services/parties.service';
import { PartiesController } from './controllers/parties.controller';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [TypeOrmModule.forFeature([Party, Invoice, Payment]), AuditModule],
  providers: [PartiesService],
  controllers: [PartiesController],
  exports: [PartiesService],
})
export class PartiesModule {}
