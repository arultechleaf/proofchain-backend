import { Module, OnModuleInit } from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../users/models/user.entity';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { EmailOtpModule } from '../email-otp/email-otp.module';
import { RolePermissionsModule } from '../role-permissions/role-permissions.module';
import { STORE_ENTITIES, StoreCategory } from './models/store.entities';
import { StoreCoreService } from './services/store-core.service';
import { StoreAuthController, StoreAuthService } from './controllers/store-auth.controller';
import { StoreCustomerController, StoreCustomerMeController, StoreCustomerService } from './controllers/store-customer.controller';
import { StoreOwnerController, StoreOwnerService } from './controllers/store-owner.controller';
import { StoreWorkerController, StoreWorkerService } from './controllers/store-worker.controller';
import { StoreUploadController } from './controllers/store-upload.controller';
import { StoreAdminController } from './controllers/store-admin.controller';

const DEFAULT_CATEGORIES: Array<[string, string]> = [
  ['Groceries', 'basket-outline'],
  ['Fruits & Vegetables', 'leaf-outline'],
  ['Dairy & Eggs', 'water-outline'],
  ['Snacks', 'fast-food-outline'],
  ['Beverages', 'cafe-outline'],
  ['Household', 'home-outline'],
  ['Personal Care', 'sparkles-outline'],
  ['Stationery', 'pencil-outline'],
  ['Electronics', 'phone-portrait-outline'],
  ['Other', 'pricetag-outline'],
];

/** Namma Store: the customer / shop-owner / shop-worker marketplace used by the mobile app. */
@Module({
  imports: [
    TypeOrmModule.forFeature([User, ...STORE_ENTITIES]),
    UsersModule,
    EmailOtpModule,
    RolePermissionsModule,
    NotificationsModule,
  ],
  providers: [StoreCoreService, StoreAuthService, StoreCustomerService, StoreOwnerService, StoreWorkerService],
  controllers: [StoreAuthController, StoreCustomerController, StoreCustomerMeController, StoreOwnerController, StoreWorkerController, StoreUploadController, StoreAdminController],
})
export class StoreModule implements OnModuleInit {
  constructor(@InjectRepository(StoreCategory) private readonly categories: Repository<StoreCategory>) {}

  /** First start: add the default product categories. */
  async onModuleInit() {
    if ((await this.categories.count()) > 0) return;
    await this.categories.save(
      DEFAULT_CATEGORIES.map(([name, icon], i) => this.categories.create({ name, icon, sortOrder: i + 1 })),
    );
  }
}
