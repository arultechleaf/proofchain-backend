import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, Request, UseGuards, ParseIntPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { NotificationQueryDto, NotificationsService } from '../services/notifications.service';
import { PushService } from '../services/push.service';
import { RegisterDeviceDto, UnregisterDeviceDto } from '../dto/device-token.dto';

@ApiTags('notifications')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly notificationsService: NotificationsService,
    private readonly push: PushService,
  ) {}

  @Post('devices')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send push notifications to this browser or phone' })
  async registerDevice(@Body() dto: RegisterDeviceDto, @Request() req) {
    await this.push.register(req.user.id, dto.token, dto.platform);
    return { data: { registered: true, pushEnabled: this.push.enabled } };
  }

  @Post('devices/unregister')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Stop push notifications on this browser or phone' })
  async unregisterDevice(@Body() dto: UnregisterDeviceDto, @Request() req) {
    await this.push.unregister(req.user.id, dto.token);
    return { data: { registered: false } };
  }

  @Post('push/test')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send a test push notification to my own devices' })
  async testPush(@Request() req) {
    const result = await this.push.sendToUsers([req.user.id], {
      type: 'system', title: 'Test notification', message: 'Push notifications are working.', link: '/notifications',
    });
    return { data: { pushEnabled: this.push.enabled, ...result } };
  }

  @Get()
  @ApiOperation({ summary: 'List my notifications' })
  findAll(@Query() query: NotificationQueryDto, @Request() req) {
    return this.notificationsService.findAll(query, req.user.id);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Number of unread notifications' })
  async unreadCount(@Request() req) {
    return { data: { unread: await this.notificationsService.unreadCount(req.user.id) } };
  }

  @Post('read-all')
  @ApiOperation({ summary: 'Mark all my notifications as read' })
  async readAll(@Request() req) {
    return { data: { updated: await this.notificationsService.markAllRead(req.user.id) } };
  }

  @Delete('read')
  @ApiOperation({ summary: 'Delete all my read notifications' })
  async clearRead(@Request() req) {
    return { data: { deleted: await this.notificationsService.removeRead(req.user.id) } };
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark one notification as read' })
  async markRead(@Param('id', ParseIntPipe) id: number, @Request() req) {
    return { data: await this.notificationsService.markRead(id, req.user.id) };
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete one notification' })
  async remove(@Param('id', ParseIntPipe) id: number, @Request() req) {
    await this.notificationsService.remove(id, req.user.id);
    return { data: { deleted: 1 } };
  }
}
