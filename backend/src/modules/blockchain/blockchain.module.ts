import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BlockchainService } from './services/blockchain.service';
import { BlockchainController } from './controllers/blockchain.controller';
import { BlockchainTransaction } from './models/blockchain-transaction.entity';

@Module({
  imports: [TypeOrmModule.forFeature([BlockchainTransaction])],
  providers: [BlockchainService],
  controllers: [BlockchainController],
  exports: [BlockchainService],
})
export class BlockchainModule {}
