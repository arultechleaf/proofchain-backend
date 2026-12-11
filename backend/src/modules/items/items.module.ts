import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Item } from './models/item.entity';
import { StockMovement } from './models/stock-movement.entity';
import { ItemBranchStock } from './models/item-branch-stock.entity';
import { Branch } from '../company-self/models/company-self.entities';
import { Company } from '../companies/models/company.entity';
import { NotificationsModule } from '../notifications/notifications.module';
import { ItemsService } from './services/items.service';
import { ItemsController } from './controllers/items.controller';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [TypeOrmModule.forFeature([Item, StockMovement, ItemBranchStock, Branch, Company]), AuditModule, NotificationsModule],
  providers: [ItemsService],
  controllers: [ItemsController],
  exports: [ItemsService],
})
export class ItemsModule {}
