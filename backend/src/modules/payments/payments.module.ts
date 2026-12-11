import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Payment } from './models/payment.entity';
import { RazorpayOrder } from './models/razorpay-order.entity';
import { Invoice } from '../invoices/models/invoice.entity';
import { Party } from '../parties/models/party.entity';
import { PaymentsService } from './services/payments.service';
import { PaymentsController } from './controllers/payments.controller';
import { RazorpayService } from './services/razorpay.service';
import { RazorpayController } from './controllers/razorpay.controller';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { BankAccount, BankTransaction } from '../cash-bank/models/cash-bank.entities';
import { Company } from '../companies/models/company.entity';
import { WalletModule } from '../wallet/wallet.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Payment,
      RazorpayOrder,
      Invoice,
      Party,
      BankAccount,
      BankTransaction,
      Company,
    ]),
    AuditModule,
    NotificationsModule,
    WalletModule,
  ],
  providers: [PaymentsService, RazorpayService],
  controllers: [PaymentsController, RazorpayController],
  exports: [PaymentsService, RazorpayService],
})
export class PaymentsModule {}
