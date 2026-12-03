/**
 * @file create-api-token.dto.ts
 * @description 创建管理员个人访问令牌的请求校验契约
 */
import { Transform } from 'class-transformer'
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator'
import { API_TOKEN_SCOPES } from '../../../entities/admin-api-token.entity'
import type { ApiTokenScope } from '../../../entities/admin-api-token.entity'

export class CreateApiTokenDto {
  @IsString()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @MinLength(1)
  @MaxLength(80)
  name!: string

  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsIn(API_TOKEN_SCOPES, { each: true })
  scopes!: ApiTokenScope[]

  /** 有效天数（1–365）；省略或 null 表示永不过期 */
  @IsOptional()
  @ValidateIf((_object, value) => value !== null && value !== undefined)
  @IsInt()
  @Min(1)
  @Max(365)
  expiresInDays?: number | null
}
