import { IsIn, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { PUSH_PLATFORMS, PushPlatform } from '../models/device-token.entity';

export class UnregisterDeviceDto {
  @IsString() @MinLength(20) @MaxLength(512) @Matches(/^[\x21-\x7e]+$/, { message: 'token is not valid' })
  token: string;
}

export class RegisterDeviceDto extends UnregisterDeviceDto {
  @IsIn(PUSH_PLATFORMS)
  platform: PushPlatform;
}
