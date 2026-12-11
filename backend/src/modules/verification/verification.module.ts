import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { VerificationService } from './services/verification.service';
import { VerificationController } from './controllers/verification.controller';
import { Delivery } from '../deliveries/models/delivery.entity';
import { ProofRecord } from '../proofs/models/proof-record.entity';
import { BlockchainModule } from '../blockchain/blockchain.module';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Delivery, ProofRecord]),
    BlockchainModule,
    AuditModule,
  ],
  providers: [VerificationService],
  controllers: [VerificationController],
})
export class VerificationModule {}
