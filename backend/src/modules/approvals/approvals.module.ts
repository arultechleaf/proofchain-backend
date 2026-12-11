import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ApprovalsService } from './services/approvals.service';
import { ApprovalsController } from './controllers/approvals.controller';
import { Approval } from './models/approval.entity';
import { Delivery } from '../deliveries/models/delivery.entity';
import { BlockchainModule } from '../blockchain/blockchain.module';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { BlockchainTransaction } from '../blockchain/models/blockchain-transaction.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([Approval, Delivery, BlockchainTransaction]),
    BlockchainModule,
    AuditModule,
    NotificationsModule,
  ],
  providers: [ApprovalsService],
  controllers: [ApprovalsController],
})
export class ApprovalsModule {}
