import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Invoice } from '../invoices/models/invoice.entity';
import { Payment } from '../payments/models/payment.entity';
import { ItemsModule } from '../items/items.module';
import { ReportsService } from './services/reports.service';
import { ReportsController } from './controllers/reports.controller';

@Module({
  imports: [TypeOrmModule.forFeature([Invoice, Payment]), ItemsModule],
  providers: [ReportsService],
  controllers: [ReportsController],
})
export class ReportsModule {}
