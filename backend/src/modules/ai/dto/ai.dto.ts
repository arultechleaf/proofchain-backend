import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { INSIGHT_KINDS } from '../services/analytics.service';
import { REPORT_FORMATS, REPORT_TYPES } from '../services/ai-reports.service';

export class SendMessageDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  message: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  conversationId?: number;
}

export class RenameConversationDto {
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  title: string;
}

export class UploadDocumentDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  /** Upload as a new version of this document. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  documentKey?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  deliveryId?: number;
}

export class CompareDocumentsDto {
  @Type(() => Number)
  @IsInt()
  otherId: number;
}

export class InsightRequestDto {
  @IsIn(INSIGHT_KINDS as unknown as string[])
  kind: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  days?: number;
}

export class ReportRequestDto {
  @IsIn(REPORT_TYPES as unknown as string[])
  type: string;

  @IsIn(REPORT_FORMATS as unknown as string[])
  format: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  days?: number;

  @IsOptional()
  @IsBoolean()
  aiSummary?: boolean;
}
