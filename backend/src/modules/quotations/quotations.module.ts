import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Quotation, QuotationLine } from './models/quotation.entities';
import { Party } from '../parties/models/party.entity';
import { Item } from '../items/models/item.entity';
import { QuotationsService } from './services/quotations.service';
import { QuotationsController } from './controllers/quotations.controller';
import { InvoicesModule } from '../invoices/invoices.module';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [TypeOrmModule.forFeature([Quotation, QuotationLine, Party, Item]), InvoicesModule, AuditModule],
  providers: [QuotationsService],
  controllers: [QuotationsController],
})
export class QuotationsModule {}
