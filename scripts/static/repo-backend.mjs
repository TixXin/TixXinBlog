/**
 * @file repo-backend.mjs
 * @description 仓库为准静态构建的一次性后端生命周期：将 Git 内容仓库打包后在临时空库完成迁移与站点重建，
 *              启动本机只读供数的 NestJS 实例，构建结束后无条件关闭服务、删除临时库与临时媒体目录。
 */
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readRepo } from '../content-repo/cli.mjs'
import { filesToPack } from '../content-repo/layout.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const backendDir = join(root, 'src/backend/server-main')
const backendRequire = createRequire(join(backendDir, 'package.json'))

function ensureBackendBuilt() {
  if (
    existsSync(join(backendDir, 'dist/app.module.js')) &&
    existsSync(join(backendDir, 'dist/modules/backup/site-rebuild.js'))
  )
    return
  process.stdout.write('\n▶ 编译后端以用于一次性站点重建\n')
  const res = spawnSync('corepack', ['pnpm', '--filter', 'server-main', 'build'], { cwd: root, stdio: 'inherit' })
  if (res.status !== 0) throw new Error('编译 server-main 失败')
}

function resolveAllowedDatabaseUrl() {
  backendRequire('./dist/config/environment.js').loadLocalEnvironment(backendDir)
  if (!process.env.DATABASE_URL) {
    throw new Error('需要 DATABASE_URL 指向本机或 CI 的 PostgreSQL 服务，以创建一次性临时库')
  }
  const sourceUrl = new URL(process.env.DATABASE_URL)
  const allowed = ['localhost', '127.0.0.1', '[::1]']
  if (process.env.CI === 'true' && process.env.TEST_DATABASE_SERVICE_HOST)
    allowed.push(process.env.TEST_DATABASE_SERVICE_HOST)
  if (!allowed.includes(sourceUrl.hostname)) {
    throw new Error(`仓库为准构建仅允许在本机或 CI 数据库服务上创建临时库（当前主机：${sourceUrl.hostname}）`)
  }
  return sourceUrl
}

export async function withRepoBackend(repoDir, task) {
  const resolvedRepo = resolve(repoDir)
  process.stdout.write(`\n▶ 校验并打包内容仓库：${resolvedRepo}\n`)
  const pack = filesToPack(readRepo(resolvedRepo))
  const packBuffer = Buffer.from(JSON.stringify(pack), 'utf8')

  ensureBackendBuilt()
  const prevCwd = process.cwd()
  const prevEnv = { ...process.env }
  const mediaRoot = mkdtempSync(join(tmpdir(), 'tixxin-repo-media-'))
  const dbName = `tixxin_repo_static_${Date.now()}_${process.pid}`
  if (!/^tixxin_repo_static_\d+_\d+$/.test(dbName)) throw new Error('非法的临时数据库名')

  process.chdir(backendDir)
  backendRequire('reflect-metadata')
  const sourceUrl = resolveAllowedDatabaseUrl()
  const { MikroORM } = backendRequire('@mikro-orm/postgresql')
  const { mikroOrmOptions } = backendRequire('./dist/config/mikro-orm.options.js')
  const adminOrm = await MikroORM.init({ ...mikroOrmOptions, debug: false })
  let app
  let dbCreated = false

  try {
    await adminOrm.em.getConnection().execute(`create database "${dbName}"`)
    dbCreated = true
    const tempUrl = new URL(sourceUrl.toString())
    tempUrl.pathname = `/${dbName}`
    Object.assign(process.env, {
      DATABASE_URL: tempUrl.toString(),
      NODE_ENV: 'production',
      LOG_LEVEL: 'warn',
      MEDIA_DIRECTORY: mediaRoot,
      JWT_ACCESS_SECRET: randomBytes(48).toString('hex'),
      SETUP_TOKEN: '',
      RATE_LIMIT_DISABLED: 'true',
    })

    const { NestFactory } = backendRequire('@nestjs/core')
    const { ConfigService } = backendRequire('@nestjs/config')
    const { AppModule } = backendRequire('./dist/app.module.js')
    const { configureApplication } = backendRequire('./dist/bootstrap.js')
    const { LocalMediaStorage } = backendRequire('./dist/modules/media/media-storage.js')
    const { executeSiteRebuild } = backendRequire('./dist/modules/backup/site-rebuild.js')

    app = await NestFactory.create(AppModule, { logger: false })
    configureApplication(app)
    const orm = app.get(MikroORM)
    orm.config.set('migrations', { ...orm.config.get('migrations'), snapshot: false })
    await orm.getMigrator().up()

    process.stdout.write(`▶ 在一次性空库 ${dbName} 执行站点重建\n`)
    const storage = new LocalMediaStorage(app.get(ConfigService))
    const rebuilt = await executeSiteRebuild(orm.em, storage, packBuffer)
    process.stdout.write(
      `  已载入 v${rebuilt.summary.version}：文章 ${rebuilt.summary.posts}、闪念 ${rebuilt.summary.flashes}、朋友圈 ${rebuilt.summary.moments}、媒体 ${rebuilt.summary.media}\n`,
    )

    await app.listen(0, '127.0.0.1')
    const address = app.getHttpServer().address()
    const api = `http://127.0.0.1:${address.port}/api/v1`
    process.chdir(prevCwd)
    return await task(api)
  } finally {
    process.chdir(prevCwd)
    if (app) await app.close().catch(() => undefined)
    if (dbCreated) {
      await adminOrm.em
        .getConnection()
        .execute(`drop database "${dbName}" with (force)`)
        .catch(() => undefined)
    }
    await adminOrm.close(true).catch(() => undefined)
    rmSync(mediaRoot, { recursive: true, force: true })
    for (const key of Object.keys(process.env)) {
      if (!(key in prevEnv)) delete process.env[key]
    }
    Object.assign(process.env, prevEnv)
  }
}
