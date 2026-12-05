/**
 * @file site-rebuild.mjs
 * @description 仅限空库的站点重建维护命令（不进后台界面与 HTTP 路由）：
 *              默认只做内容包校验与空库状态预览；加 --apply 才在空库事务内写入并同步序列。
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const require = createRequire(import.meta.url)
const backend = fileURLToPath(new URL('../', import.meta.url))

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      pack: { type: 'string' },
      apply: { type: 'boolean' },
    },
  })
  if (!values.pack) {
    throw new Error('用法：corepack pnpm --filter server-main site:rebuild --pack <内容包.json> [--apply]')
  }
  const packPath = resolve(values.pack)
  const buffer = readFileSync(packPath)

  process.chdir(backend)
  require('reflect-metadata')
  require('../dist/config/environment.js').loadLocalEnvironment(backend)
  const { MikroORM } = require('@mikro-orm/postgresql')
  const { ConfigService } = require('@nestjs/config')
  const { mikroOrmOptions } = require('../dist/config/mikro-orm.options.js')
  const { LocalMediaStorage } = require('../dist/modules/media/media-storage.js')
  const { previewSiteRebuild, executeSiteRebuild } = require('../dist/modules/backup/site-rebuild.js')

  const orm = await MikroORM.init({ ...mikroOrmOptions, debug: false })
  try {
    if (!values.apply) {
      const preview = await previewSiteRebuild(orm.em, buffer)
      process.stdout.write(JSON.stringify(preview, null, 2) + '\n')
      if (!preview.ready) process.exitCode = 1
      return
    }
    const storage = new LocalMediaStorage(new ConfigService())
    const result = await executeSiteRebuild(orm.em, storage, buffer)
    process.stdout.write(JSON.stringify(result, null, 2) + '\n')
  } finally {
    await orm.close(true)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`[site:rebuild] ${message}\n`)
    process.exitCode = 1
  })
}
