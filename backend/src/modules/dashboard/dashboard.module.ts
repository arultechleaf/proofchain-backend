import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DashboardService } from './services/dashboard.service';
import { DashboardController } from './controllers/dashboard.controller';
import { Delivery } from '../deliveries/models/delivery.entity';
import { BlockchainTransaction } from '../blockchain/models/blockchain-transaction.entity';
import { Approval } from '../approvals/models/approval.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Delivery, BlockchainTransaction, Approval])],
  providers: [DashboardService],
  controllers: [DashboardController],
})
export class DashboardModule {}
