/** @file web-upgrade.spec.ts @description 后台一键升级接口与服务测试：SemVer、PAT 拒绝、密码核验、原子写请求、冷却期与审计映射 */
import { EntityManager } from '@mikro-orm/postgresql'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hashUserPassword } from '../auth/auth-tokens'
import { auditDescriptor } from '../audit/audit-descriptor'
import { WebUpgradeController } from './web-upgrade.controller'
import { WebUpgradeService } from './web-upgrade.service'
import { isSemverGreater } from './web-upgrade.utils'

describe('后台一键升级 SemVer 比较与审计映射', () => {
  it('按 SemVer 2.0.0 严格比较正式版与预发布版', () => {
    expect(isSemverGreater('0.6.0', '0.6.0-beta.1')).toBe(true)
    expect(isSemverGreater('0.6.0-beta.2', '0.6.0-beta.1')).toBe(true)
    expect(isSemverGreater('0.6.0-beta.10', '0.6.0-beta.2')).toBe(true)
    expect(isSemverGreater('0.10.0', '0.9.9')).toBe(true)
    expect(isSemverGreater('0.6.0', '0.6.0')).toBe(false)
    expect(isSemverGreater('0.5.9', '0.6.0')).toBe(false)
    expect(isSemverGreater('0.6.0-beta.1', '0.6.0')).toBe(false)
    expect(isSemverGreater('0.7.0;id', '0.6.0')).toBe(false)
  })

  it('审计路由映射为 system.upgrade', () => {
    expect(auditDescriptor('/api/v1/admin/operations/upgrade', 'POST')).toEqual({
      action: 'system.upgrade',
      resourceType: 'system-upgrade',
      resourceId: undefined,
    })
  })
})

describe('WebUpgradeService 与 WebUpgradeController', () => {
  const savedEnv = { ...process.env }
  let upgradeDir = ''
  let passwordHash = ''

  beforeAll(async () => {
    passwordHash = await hashUserPassword('CorrectPass123!')
  })

  beforeEach(async () => {
    upgradeDir = await mkdtemp(join(tmpdir(), 'tixxin-web-upgrade-'))
    await mkdir(join(upgradeDir, 'request'), { recursive: true })
    process.env.WEB_UPGRADE_ENABLED = 'true'
    process.env.WEB_UPGRADE_DIRECTORY = upgradeDir
    process.env.RELEASE_VERSION = '0.6.0-beta.1'
  })

  afterEach(async () => {
    process.env = { ...savedEnv }
    if (upgradeDir) await rm(upgradeDir, { recursive: true, force: true })
  })

  function createService() {
    const findOne = jest.fn().mockResolvedValue({
      id: 'admin-1',
      username: 'owner',
      passwordHash,
    })
    const service = new WebUpgradeService({ findOne } as unknown as EntityManager)
    const controller = new WebUpgradeController(service)
    return { service, controller, findOne }
  }

  it('PAT 令牌访问状态或发起升级一律返回 403', async () => {
    const { controller } = createService()
    expect(() => controller.status({ id: 'admin-1', authType: 'api_token' })).toThrow(/网页|浏览器|令牌|Forbidden/i)
    expect(() =>
      controller.trigger(
        { id: 'admin-1', authType: 'api_token' },
        { targetVersion: '0.6.0', password: 'CorrectPass123!' },
      ),
    ).toThrow(/网页|浏览器|令牌|Forbidden/i)
  })

  it('未开启开关时返回 enabled=false 且拒绝发起升级', async () => {
    process.env.WEB_UPGRADE_ENABLED = 'false'
    const { service } = createService()
    expect(await service.getStatus()).toMatchObject({ enabled: false, state: 'idle' })
    await expect(service.triggerUpgrade('admin-1', '0.6.0', 'CorrectPass123!')).rejects.toMatchObject({ status: 409 })
  })

  it('校验版本升序与管理员密码，通过后原子写 request.json 且不写入密码明文', async () => {
    const { service } = createService()
    await expect(service.triggerUpgrade('admin-1', '0.5.3', 'CorrectPass123!')).rejects.toMatchObject({ status: 400 })
    await expect(service.triggerUpgrade('admin-1', '0.6.0-beta.1', 'CorrectPass123!')).rejects.toMatchObject({
      status: 400,
    })
    await expect(service.triggerUpgrade('admin-1', '0.6.0', 'WrongPassword!')).rejects.toMatchObject({ status: 401 })

    const triggered = await service.triggerUpgrade('admin-1', '0.6.0', 'CorrectPass123!')
    expect(triggered).toMatchObject({ state: 'queued', fromVersion: '0.6.0-beta.1', targetVersion: '0.6.0' })

    const raw = await readFile(join(upgradeDir, 'request/request.json'), 'utf8')
    expect(raw).not.toContain('CorrectPass123!')
    expect(JSON.parse(raw)).toMatchObject({
      version: 1,
      requestId: triggered.requestId,
      targetVersion: '0.6.0',
      requestedBy: 'owner',
    })

    // 宿主机尚未消费 request.json 时，状态接口展示 queued 并阻止并发重复提交。
    const status = await service.getStatus()
    expect(status).toMatchObject({
      enabled: true,
      state: 'queued',
      targetVersion: '0.6.0',
      requestId: triggered.requestId,
    })
    await expect(service.triggerUpgrade('admin-1', '0.6.1', 'CorrectPass123!')).rejects.toMatchObject({ status: 409 })
  })

  it('上次升级成功 10 分钟内处于冷却期并拒绝再次发起', async () => {
    const { service } = createService()
    await writeFile(
      join(upgradeDir, 'status.json'),
      JSON.stringify({
        version: 1,
        requestId: 'bc011b89-3150-4058-bdaf-b1b17df27ce4',
        state: 'succeeded',
        stage: 'ready',
        fromVersion: '0.5.3',
        targetVersion: '0.6.0-beta.1',
        lastSucceededAt: new Date(Date.now() - 120_000).toISOString(),
        exitCode: 0,
        error: '',
      }),
    )
    const status = await service.getStatus()
    expect(status.cooldownRemainingSeconds).toBeGreaterThan(400)
    await expect(service.triggerUpgrade('admin-1', '0.6.0', 'CorrectPass123!')).rejects.toMatchObject({ status: 409 })
  })
})
