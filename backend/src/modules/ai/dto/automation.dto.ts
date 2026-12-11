import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsBoolean, IsIn, IsObject, IsOptional, IsString, MaxLength, MinLength, ValidateNested,
} from 'class-validator';
import { AI_EVENTS, AI_STEP_ACTIONS } from '../models/ai.entities';

export class WorkflowStepDto {
  @IsIn(AI_STEP_ACTIONS as unknown as string[])
  action: string;

  /** e.g. { title, message, instruction, recipient: "organization" | "event_user", continueOnError } */
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}

export class CreateWorkflowDto {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name: string;

  @IsIn(AI_EVENTS as unknown as string[])
  event: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  /** Admins only: applies to every organization. */
  @IsOptional()
  @IsBoolean()
  global?: boolean;

  @ValidateNested({ each: true })
  @Type(() => WorkflowStepDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  steps: WorkflowStepDto[];
}

export class UpdateWorkflowDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsIn(AI_EVENTS as unknown as string[])
  event?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => WorkflowStepDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  steps?: WorkflowStepDto[];
}

export class DecideApprovalDto {
  @IsBoolean()
  approve: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
