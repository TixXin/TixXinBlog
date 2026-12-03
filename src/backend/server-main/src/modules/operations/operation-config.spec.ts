/** @file operation-config.spec.ts @description 运行开关、显式目标与安全故障分类，不连接外部服务 */
import { readOperationConfig, operationConfigStatus } from './operation-config'
import { classifyMailError } from './task-runner'
describe('运行任务配置', () => {
  it('默认不启动循环、备份或邮件', () => {
    const value = operationConfigStatus(readOperationConfig({}))
    expect(value.workerEnabled).toBe(false)
    expect(value.email.enabled).toBe(false)
    expect(value.email.configured).toBe(false)
    expect(value.backup.enabled).toBe(false)
  })
  it('不允许把显式本机明文通道指向外部 SMTP', () => {
    expect(() =>
      readOperationConfig({ NOTIFICATION_SMTP_HOST: 'smtp.example.com', NOTIFICATION_SMTP_ALLOW_LOCAL_PLAIN: 'true' }),
    ).toThrow('本机')
    expect(() => readOperationConfig({ BACKUP_INTERVAL_MINUTES: '0' })).toThrow('BACKUP_INTERVAL_MINUTES')
  })
  it('状态只返回缺失字段名，不返回凭据与目标目录', () => {
    const status = operationConfigStatus(
      readOperationConfig({
        NOTIFICATION_SMTP_PASSWORD: 'secret-marker',
        BACKUP_TRANSFER_TOKEN: 'secret-marker',
        BACKUP_DIRECTORY: 'private-directory',
      }),
    )
    expect(JSON.stringify(status)).not.toContain('secret-marker')
    expect(JSON.stringify(status)).not.toContain('private-directory')
  })
  it('支持 S3 / R2 异地传输配置并保持脱敏，不因默认 region/prefix 误启用', () => {
    const idle = operationConfigStatus(
      readOperationConfig({
        BACKUP_DIRECTORY: '/var/backups',
        BACKUP_OWNER_ID: 'bc011b89-3150-4058-bdaf-b1b17df27ce4',
        BACKUP_S3_REGION: 'auto',
        BACKUP_S3_PREFIX: 'backups',
      }),
    )
    expect(idle.backup.configured).toBe(true)
    expect(idle.backup.transferConfigured).toBe(false)
    expect(idle.backup.transferDriver).toBe('none')

    const s3Env = {
      BACKUP_DIRECTORY: '/var/backups',
      BACKUP_OWNER_ID: 'bc011b89-3150-4058-bdaf-b1b17df27ce4',
      BACKUP_S3_ENDPOINT: 'https://account-id.r2.cloudflarestorage.com',
      BACKUP_S3_BUCKET: 'my-private-backups',
      BACKUP_S3_ACCESS_KEY_ID: 's3-key-secret-marker',
      BACKUP_S3_SECRET_ACCESS_KEY: 's3-secret-marker',
    }
    const config = readOperationConfig(s3Env)
    expect(config.backup.transferDriver).toBe('s3')
    expect(config.backup.s3.region).toBe('auto')
    expect(config.backup.s3.prefix).toBe('backups')
    expect(config.backup.s3.forcePathStyle).toBe(true)

    const status = operationConfigStatus(config)
    expect(status.backup.configured).toBe(true)
    expect(status.backup.transferConfigured).toBe(true)
    expect(status.backup.transferDriver).toBe('s3')
    const serialized = JSON.stringify(status)
    expect(serialized).not.toContain('s3-key-secret-marker')
    expect(serialized).not.toContain('s3-secret-marker')
    expect(serialized).not.toContain('r2.cloudflarestorage.com')
    expect(serialized).not.toContain('my-private-backups')
  })
  it('拒绝非法或冲突的传输驱动，并校验 S3 必填字段与安全边界', () => {
    expect(() => readOperationConfig({ BACKUP_TRANSFER_DRIVER: 'ftp' })).toThrow('BACKUP_TRANSFER_DRIVER')
    expect(() =>
      readOperationConfig({
        BACKUP_TRANSFER_URL: 'https://backup.example.com/backups',
        BACKUP_TRANSFER_TOKEN: 'a'.repeat(32),
        BACKUP_S3_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
      }),
    ).toThrow('不能同时配置')
    const incomplete = operationConfigStatus(
      readOperationConfig({
        BACKUP_TRANSFER_DRIVER: 's3',
        BACKUP_DIRECTORY: '/var/backups',
        BACKUP_OWNER_ID: 'bc011b89-3150-4058-bdaf-b1b17df27ce4',
        BACKUP_S3_ENDPOINT: 'http://example.com',
        BACKUP_S3_BUCKET: 'Invalid_Bucket',
        BACKUP_S3_PREFIX: '../escape',
      }),
    )
    expect(incomplete.backup.transferConfigured).toBe(false)
    expect(incomplete.backup.transferDriver).toBe('none')
    expect(incomplete.backup.missing).toEqual(
      expect.arrayContaining([
        'BACKUP_S3_ENDPOINT',
        'BACKUP_S3_BUCKET',
        'BACKUP_S3_PREFIX',
        'BACKUP_S3_ACCESS_KEY_ID',
        'BACKUP_S3_SECRET_ACCESS_KEY',
      ]),
    )
  })
})
describe('SMTP 故障边界', () => {
  it('明确临时拒绝与 DNS 失败可重试，永久拒绝终止', () => {
    expect(classifyMailError({ responseCode: 450 }).state).toBe('retry')
    expect(classifyMailError({ code: 'EDNS' }).state).toBe('retry')
    expect(classifyMailError({ syscall: 'connect' }).state).toBe('retry')
    expect(classifyMailError({ responseCode: 550 }).state).toBe('failed')
  })
  it('即使 command=CONN，也不能把接收后断线自动重投', () => {
    expect(classifyMailError({ code: 'ECONNECTION', command: 'CONN' }).state).toBe('uncertain')
    expect(classifyMailError({ code: 'ETIMEDOUT', command: 'DATA' }).state).toBe('uncertain')
  })
})
