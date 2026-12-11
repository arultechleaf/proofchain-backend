import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Notification } from './models/notification.entity';
import { DeviceToken } from './models/device-token.entity';
import { User } from '../users/models/user.entity';
import { NotificationsService } from './services/notifications.service';
import { PushService } from './services/push.service';
import { NotificationsController } from './controllers/notifications.controller';

@Module({
  imports: [TypeOrmModule.forFeature([Notification, DeviceToken, User])],
  providers: [NotificationsService, PushService],
  controllers: [NotificationsController],
  exports: [NotificationsService],
})
export class NotificationsModule {}
