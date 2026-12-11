import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Company } from '../companies/models/company.entity';
import { User } from '../users/models/user.entity';
import { UsersModule } from '../users/users.module';
import { AuditModule } from '../audit/audit.module';
import { Branch, CompanySettings } from './models/company-self.entities';
import { ItemBranchStock } from '../items/models/item-branch-stock.entity';
import { StockMovement } from '../items/models/stock-movement.entity';
import { CompanySelfService } from './services/company-self.service';
import { CompanySelfController } from './controllers/company-self.controller';

@Module({
  imports: [TypeOrmModule.forFeature([Company, User, CompanySettings, Branch, ItemBranchStock, StockMovement]), UsersModule, AuditModule],
  providers: [CompanySelfService],
  controllers: [CompanySelfController],
  exports: [CompanySelfService],
})
export class CompanySelfModule {}
