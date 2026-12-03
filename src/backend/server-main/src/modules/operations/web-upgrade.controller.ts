/** @file web-upgrade.controller.ts @description 后台一键升级接口；仅允许浏览器管理员会话与密码二次确认，PAT 一律拒绝 */
import { Body, Controller, ForbiddenException, Get, Post, UseGuards } from '@nestjs/common'
import { IsString, Matches, MaxLength, MinLength } from 'class-validator'
import { CurrentAdmin } from '../../common/decorators/current-admin.decorator'
import { AdminAuthGuard } from '../../common/guards/admin-auth.guard'
import { AuthOriginGuard } from '../../common/guards/auth-origin.guard'
import { msg } from '../../common/i18n'
import { WebUpgradeService } from './web-upgrade.service'
import { SEMVER_STRICT } from './web-upgrade.utils'

interface SessionAdmin {
  id: string
  authType?: 'session' | 'api_token'
}

class TriggerWebUpgradeDto {
  @IsString()
  @Matches(SEMVER_STRICT, { message: '目标版本号必须为合法语义化版本' })
  targetVersion!: string

  @IsString()
  @MinLength(6)
  @MaxLength(128)
  password!: string
}

@Controller('admin/operations/upgrade')
@UseGuards(AuthOriginGuard, AdminAuthGuard)
export class WebUpgradeController {
  constructor(private readonly upgrade: WebUpgradeService) {}

  private assertBrowserSession(admin: SessionAdmin) {
    if (admin.authType === 'api_token') throw new ForbiddenException(msg('auth.apiTokenBrowserOnly'))
  }

  @Get()
  status(@CurrentAdmin() admin: SessionAdmin) {
    this.assertBrowserSession(admin)
    return this.upgrade.getStatus()
  }

  @Post()
  trigger(@CurrentAdmin() admin: SessionAdmin, @Body() body: TriggerWebUpgradeDto) {
    this.assertBrowserSession(admin)
    return this.upgrade.triggerUpgrade(admin.id, body.targetVersion, body.password)
  }
}
