/**
 * @file admin-api-token.controller.ts
 * @description 管理员个人访问令牌（PAT）管理接口；仅允许网页管理员登录态访问，PAT 本身被守卫硬拒绝。
 */
import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common'
import { CurrentAdmin } from '../../common/decorators/current-admin.decorator'
import { AdminAuthGuard } from '../../common/guards/admin-auth.guard'
import { AuthOriginGuard } from '../../common/guards/auth-origin.guard'
import { msg } from '../../common/i18n'
import { ApiTokenService } from './api-token.service'
import { CreateApiTokenDto } from './dto/create-api-token.dto'

interface SessionAdmin {
  id: string
  authType?: 'session' | 'api_token'
}

@Controller('admin/auth/tokens')
@UseGuards(AuthOriginGuard, AdminAuthGuard)
export class AdminApiTokenController {
  constructor(private readonly tokens: ApiTokenService) {}

  private assertBrowserSession(admin: SessionAdmin) {
    if (admin.authType === 'api_token') throw new ForbiddenException(msg('auth.apiTokenBrowserOnly'))
  }

  @Get()
  list(@CurrentAdmin() admin: SessionAdmin) {
    this.assertBrowserSession(admin)
    return this.tokens.list(admin.id)
  }

  @Post()
  create(@CurrentAdmin() admin: SessionAdmin, @Body() body: CreateApiTokenDto) {
    this.assertBrowserSession(admin)
    return this.tokens.create(admin.id, body)
  }

  @Delete(':id')
  revoke(@CurrentAdmin() admin: SessionAdmin, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    this.assertBrowserSession(admin)
    return this.tokens.revoke(admin.id, id.toLowerCase())
  }
}
