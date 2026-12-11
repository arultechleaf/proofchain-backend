import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Invoice } from './models/invoice.entity';
import { InvoiceLine } from './models/invoice-line.entity';
import { Party } from '../parties/models/party.entity';
import { Item } from '../items/models/item.entity';
import { BlockchainTransaction } from '../blockchain/models/blockchain-transaction.entity';
import { InvoicesService } from './services/invoices.service';
import { InvoicesController } from './controllers/invoices.controller';
import { ItemsModule } from '../items/items.module';
import { BlockchainModule } from '../blockchain/blockchain.module';
import { AuditModule } from '../audit/audit.module';
import { PaymentsModule } from '../payments/payments.module';
import { Company } from '../companies/models/company.entity';
import { NotificationsModule } from '../notifications/notifications.module';
import { CompanySettings } from '../company-self/models/company-self.entities';

@Module({
  imports: [
    TypeOrmModule.forFeature([Invoice, InvoiceLine, Party, Item, BlockchainTransaction, Company, CompanySettings]),
    ItemsModule,
    BlockchainModule,
    AuditModule,
    NotificationsModule,
    PaymentsModule,
  ],
  providers: [InvoicesService],
  controllers: [InvoicesController],
  exports: [InvoicesService],
})
export class InvoicesModule {}
