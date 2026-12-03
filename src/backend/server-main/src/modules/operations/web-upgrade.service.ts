/** @file web-upgrade.service.ts @description 后台一键升级服务：密码二次核验、版本号与冷却检查、原子写入请求文件与脱敏状态读取 */
import { EntityManager } from '@mikro-orm/postgresql'
import { BadRequestException, ConflictException, Injectable, UnauthorizedException } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AdminUser } from '../../entities/admin-user.entity'
import { verifyUserPassword } from '../auth/auth-tokens'
import {
  isSemverGreater,
  isStrictSemver,
  readUpgradeSnapshot,
  resolveUpgradeDirectory,
  type WebUpgradeStatusResponse,
} from './web-upgrade.utils'

export interface TriggerUpgradeResult {
  id: string
  requestId: string
  state: 'queued'
  fromVersion: string
  targetVersion: string
  requestedAt: string
}

function disabledStatus(currentVersion: string | null): WebUpgradeStatusResponse {
  return {
    enabled: false,
    currentVersion,
    state: 'idle',
    stage: 'idle',
    requestId: null,
    fromVersion: currentVersion,
    targetVersion: null,
    startedAt: null,
    updatedAt: null,
    finishedAt: null,
    lastSucceededAt: null,
    exitCode: null,
    cooldownRemainingSeconds: 0,
    error: null,
    logTail: '',
  }
}

@Injectable()
export class WebUpgradeService {
  constructor(private readonly em: EntityManager) {}

  private readRuntimeSettings() {
    const enabled = process.env.WEB_UPGRADE_ENABLED === 'true'
    const rawVersion = (process.env.RELEASE_VERSION ?? '').trim()
    const currentVersion = isStrictSemver(rawVersion) ? rawVersion : null
    const directory = process.env.WEB_UPGRADE_DIRECTORY
    return { enabled, currentVersion, directory }
  }

  async getStatus(): Promise<WebUpgradeStatusResponse> {
    const { enabled, currentVersion, directory } = this.readRuntimeSettings()
    if (!enabled) return disabledStatus(currentVersion)
    const resolved = await resolveUpgradeDirectory(directory)
    if (!resolved) return disabledStatus(currentVersion)
    return readUpgradeSnapshot(resolved, currentVersion)
  }

  private async verifyAdminPassword(adminId: string, password: string): Promise<AdminUser> {
    const user = await this.em.findOne(AdminUser, { id: adminId })
    if (!user || !(await verifyUserPassword(user.passwordHash, password))) {
      throw new UnauthorizedException('管理员密码验证未通过')
    }
    return user
  }

  async triggerUpgrade(adminId: string, targetVersion: string, password: string): Promise<TriggerUpgradeResult> {
    const { enabled, currentVersion, directory } = this.readRuntimeSettings()
    if (!enabled) throw new ConflictException('当前站点未启用后台一键升级（请在服务器执行 sudo tixxin agent enable）')
    const resolved = await resolveUpgradeDirectory(directory)
    if (!resolved) throw new ConflictException('升级通信目录未就绪，请检查宿主机代理状态')
    if (!currentVersion) throw new ConflictException('当前运行环境缺少发布版本号，不支持后台升级')
    const cleaned = targetVersion.trim().replace(/^v/, '')
    if (!isStrictSemver(cleaned)) throw new BadRequestException('目标版本号格式不合法')
    if (!isSemverGreater(cleaned, currentVersion)) {
      throw new BadRequestException('网页升级只允许升到更高版本，降级或同版本重装请在服务器命令行执行')
    }
    const admin = await this.verifyAdminPassword(adminId, password)
    const snapshot = await readUpgradeSnapshot(resolved, currentVersion)
    if (snapshot.state === 'queued' || snapshot.state === 'running') {
      throw new ConflictException('已有升级任务正在排队或执行中，请等待完成')
    }
    if (snapshot.cooldownRemainingSeconds > 0) {
      throw new ConflictException(`距离上次成功升级不足 10 分钟，请在 ${snapshot.cooldownRemainingSeconds} 秒后重试`)
    }
    const requestId = randomUUID()
    const requestedAt = new Date().toISOString()
    const payload = JSON.stringify(
      {
        version: 1,
        requestId,
        targetVersion: cleaned,
        fromVersion: currentVersion,
        requestedAt,
        requestedBy: admin.username,
      },
      null,
      2,
    )
    const tempPath = join(resolved.requestDir, `.request-${requestId}.tmp`)
    const finalPath = join(resolved.requestDir, 'request.json')
    try {
      await writeFile(tempPath, payload + '\n', { flag: 'wx', mode: 0o600 })
      await rename(tempPath, finalPath)
    } catch (error) {
      await unlink(tempPath).catch(() => undefined)
      throw error
    }
    return {
      id: requestId,
      requestId,
      state: 'queued',
      fromVersion: currentVersion,
      targetVersion: cleaned,
      requestedAt,
    }
  }
}
