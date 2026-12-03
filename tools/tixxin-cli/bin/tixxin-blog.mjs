#!/usr/bin/env node
/**
 * @file tixxin-blog.mjs
 * @description TixXinBlog 极薄命令行发布工具：默认草稿优先，自动携带 X-Content-Context 与幂等键，支持 --dry-run 与 --json。
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { TixXinApiError, TixXinBlogClient } from '../lib/client.mjs'
import { loadCliConfig, maskToken, saveCliConfig } from '../lib/config.mjs'

function splitList(raw) {
  if (!raw) return []
  return String(raw)
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function readContentOption(values) {
  if (values.file) return readFileSync(values.file, 'utf8')
  if (values.content !== undefined) return values.content
  return undefined
}

function printOutput(data, asJson, humanText) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`)
    return
  }
  process.stdout.write(`${humanText}\n`)
}

function printHelp() {
  process.stdout.write(
    [
      '用法：tixxin-blog <命令> [子命令] [选项]',
      '',
      '全局选项：--url <地址>  --token <PAT>  --config <路径>  --json  --dry-run',
      '',
      '命令：',
      '  config set --url <地址> --token <PAT>    保存站点地址与 PAT（0600 权限）',
      '  config show                               查看当前生效配置（令牌已脱敏）',
      '  whoami                                    验证连通性、管理员身份与 PAT 权限域',
      '  taxonomy list                             列出站内现有专栏与标签',
      '  post list [--status draft|published]      列出文章',
      '  post create --title <标题> [--file <md>|--content <文本>] [--summary <摘要>]',
      '              [--folder <专栏>] [--category tech|life] [--tags a,b]',
      '              [--draft|--publish] [--preview-link] [--idempotency-key <键>]',
      '  post preview-link <文章编号>              为草稿签发 7 天免登录预览链接',
      '  moment list [--status draft|published]    列出朋友圈动态',
      '  moment create (--content <文本>|--file <路径>) [--topics a,b] [--mood <心情>]',
      '                [--device <设备>] [--location <地点>] [--images u1,u2]',
      '                [--linked-article <id>] [--request-id <uuid>] [--draft|--publish]',
      '  flash list [--status draft|published]     列出闪念',
      '  flash create (--content <文本>|--file <路径>) [--type idea|todo|memo]',
      '               [--tags a,b] [--draft|--publish] [--idempotency-key <键>]',
      '  media upload <文件路径> [--alt <说明>]     上传受管图片',
      '',
    ].join('\n'),
  )
}

export async function runCli(argv = process.argv.slice(2), deps = {}) {
  if (!argv.length || argv[0] === '-h' || argv[0] === '--help' || argv[0] === 'help') {
    printHelp()
    return 0
  }

  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      url: { type: 'string' },
      token: { type: 'string' },
      config: { type: 'string' },
      json: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      title: { type: 'string' },
      file: { type: 'string' },
      content: { type: 'string' },
      summary: { type: 'string' },
      folder: { type: 'string' },
      category: { type: 'string' },
      slug: { type: 'string' },
      cover: { type: 'string' },
      tags: { type: 'string' },
      topics: { type: 'string' },
      images: { type: 'string' },
      mood: { type: 'string' },
      device: { type: 'string' },
      location: { type: 'string' },
      type: { type: 'string' },
      alt: { type: 'string' },
      status: { type: 'string' },
      page: { type: 'string' },
      'page-size': { type: 'string' },
      'linked-article': { type: 'string' },
      'request-id': { type: 'string' },
      'idempotency-key': { type: 'string' },
      'preview-link': { type: 'boolean', default: false },
      draft: { type: 'boolean', default: false },
      publish: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })

  if (parsed.values.help) {
    printHelp()
    return 0
  }

  const [group, subcommand, targetArg] = parsed.positionals
  const v = parsed.values
  const asJson = Boolean(v.json)
  const dryRun = Boolean(v['dry-run'])

  if (group === 'config') {
    if (subcommand === 'set') {
      const saved = saveCliConfig({ url: v.url, token: v.token, configPath: v.config })
      printOutput(saved, asJson, `已保存配置到 ${saved.configPath}（站点：${saved.url}）`)
      return 0
    }
    const cfg = loadCliConfig({ url: v.url, token: v.token, configPath: v.config, env: deps.env })
    const safe = { url: cfg.url || '(未配置)', token: maskToken(cfg.token), configPath: cfg.configPath }
    printOutput(safe, asJson, `配置文件：${safe.configPath}\n站点地址：${safe.url}\n令牌前缀：${safe.token}`)
    return 0
  }

  const cfg = loadCliConfig({ url: v.url, token: v.token, configPath: v.config, env: deps.env })
  const makeClient = () => new TixXinBlogClient({ url: cfg.url, token: cfg.token, fetchImpl: deps.fetchImpl ?? fetch })

  if (group === 'whoami') {
    const data = await makeClient().whoami()
    const scopes = data.token?.scopes?.join(', ') || '(浏览器会话)'
    printOutput(data, asJson, `账号：${data.username}\n认证方式：${data.authType ?? 'session'}\n权限域：${scopes}`)
    return 0
  }

  if (group === 'taxonomy' && subcommand === 'list') {
    const data = await makeClient().listTaxonomy()
    const folders = (data.folders ?? []).map((item) => item.label).join('、') || '(无)'
    const tags = (data.tags ?? []).map((item) => item.label).join('、') || '(无)'
    printOutput(data, asJson, `专栏：${folders}\n标签：${tags}`)
    return 0
  }

  if (group === 'post') {
    if (subcommand === 'list') {
      const data = await makeClient().listPosts({ status: v.status, page: v.page, pageSize: v['page-size'] })
      const lines = (data.items ?? []).map((item) => `#${item.id} [${item.status}] ${item.title}`)
      printOutput(data, asJson, lines.length ? lines.join('\n') : '暂无文章')
      return 0
    }
    if (subcommand === 'preview-link') {
      const id = Number(targetArg)
      if (!Number.isInteger(id) || id < 1) throw new Error('请提供有效的文章编号，例如：post preview-link 12')
      const data = await makeClient().createPostPreviewLink(id)
      const previewUrl = `${cfg.url}/posts/preview?token=${encodeURIComponent(data.token)}`
      printOutput({ ...data, url: previewUrl }, asJson, `预览链接：${previewUrl}\n过期时间：${data.expiresAt}`)
      return 0
    }
    if (subcommand === 'create') {
      if (!v.title?.trim()) throw new Error('创建文章必须提供 --title')
      const status = v.publish && !v.draft ? 'published' : 'draft'
      const payload = {
        title: v.title.trim(),
        summary: v.summary ?? '',
        contentRaw: readContentOption(v) ?? '',
        folder: v.folder ?? '随笔日记',
        category: v.category ?? 'life',
        status,
        tags: splitList(v.tags),
        ...(v.slug ? { slug: v.slug } : {}),
        ...(v.cover ? { cover: v.cover } : {}),
      }
      if (dryRun) {
        const result = { dryRun: true, endpoint: 'POST /api/v1/admin/posts', idempotencyKey: v['idempotency-key'] ?? null, payload }
        printOutput(result, asJson, `[dry-run] 将创建文章「${payload.title}」（状态：${payload.status}）`)
        return 0
      }
      const client = makeClient()
      const post = await client.createPost(payload, { idempotencyKey: v['idempotency-key'] })
      let preview = null
      if (v['preview-link'] && post.status === 'draft') {
        const issued = await client.createPostPreviewLink(post.id)
        preview = { ...issued, url: `${cfg.url}/posts/preview?token=${encodeURIComponent(issued.token)}` }
      }
      const output = preview ? { post, preview } : post
      const msg = preview
        ? `已创建文章草稿 #${post.id}「${post.title}」\n预览链接：${preview.url}`
        : `已创建文章 #${post.id}「${post.title}」（状态：${post.status}）`
      printOutput(output, asJson, msg)
      return 0
    }
  }

  if (group === 'moment') {
    if (subcommand === 'list') {
      const data = await makeClient().listMoments({ status: v.status, page: v.page, pageSize: v['page-size'] })
      const lines = (data.items ?? []).map((item) => `${item.id} [${item.status}] ${(item.content ?? '').slice(0, 60)}`)
      printOutput(data, asJson, lines.length ? lines.join('\n') : '暂无朋友圈动态')
      return 0
    }
    if (subcommand === 'create') {
      const content = readContentOption(v)?.trim()
      if (!content) throw new Error('创建朋友圈必须提供 --content 或 --file')
      const status = v.publish && !v.draft ? 'published' : 'draft'
      const payload = {
        requestId: v['request-id'] ?? randomUUID(),
        content,
        status,
        topics: splitList(v.topics),
        images: splitList(v.images),
        ...(v.mood ? { mood: v.mood } : {}),
        ...(v.device ? { device: v.device } : {}),
        ...(v.location ? { location: v.location } : {}),
        ...(v['linked-article'] ? { linkedArticleId: Number(v['linked-article']) } : {}),
      }
      if (dryRun) {
        const result = { dryRun: true, endpoint: 'POST /api/v1/admin/moments', payload }
        printOutput(result, asJson, `[dry-run] 将创建朋友圈（状态：${payload.status}，长度：${content.length} 字）`)
        return 0
      }
      const moment = await makeClient().createMoment(payload)
      printOutput(moment, asJson, `已创建朋友圈 ${moment.id}（状态：${moment.status}）`)
      return 0
    }
  }

  if (group === 'flash') {
    if (subcommand === 'list') {
      const data = await makeClient().listFlashes({ status: v.status, page: v.page, pageSize: v['page-size'] })
      const lines = (data.items ?? []).map((item) => `${item.id} [${item.isDraft ? 'draft' : 'published'}] ${(item.content ?? '').slice(0, 60)}`)
      printOutput(data, asJson, lines.length ? lines.join('\n') : '暂无闪念')
      return 0
    }
    if (subcommand === 'create') {
      const content = readContentOption(v)?.trim()
      if (!content) throw new Error('创建闪念必须提供 --content 或 --file')
      const isDraft = !(v.publish && !v.draft)
      const payload = {
        content,
        type: v.type ?? 'memo',
        tags: splitList(v.tags),
        images: splitList(v.images),
        isDraft,
      }
      if (dryRun) {
        const result = { dryRun: true, endpoint: 'POST /api/v1/admin/flashes', idempotencyKey: v['idempotency-key'] ?? null, payload }
        printOutput(result, asJson, `[dry-run] 将创建闪念（草稿：${payload.isDraft}，类型：${payload.type}）`)
        return 0
      }
      const flash = await makeClient().createFlash(payload, { idempotencyKey: v['idempotency-key'] })
      printOutput(flash, asJson, `已创建闪念 ${flash.id}（草稿：${flash.isDraft}）`)
      return 0
    }
  }

  if (group === 'media' && subcommand === 'upload') {
    if (!targetArg) throw new Error('请指定待上传图片路径，例如：media upload ./cover.png')
    if (dryRun) {
      const result = { dryRun: true, endpoint: 'POST /api/v1/admin/media', file: targetArg, alt: v.alt ?? '' }
      printOutput(result, asJson, `[dry-run] 将上传图片 ${targetArg}`)
      return 0
    }
    const media = await makeClient().uploadMedia(targetArg, { alt: v.alt ?? '' })
    printOutput(media, asJson, `已上传媒体 ${media.id}：${media.url}`)
    return 0
  }

  throw new Error(`未知命令：${argv.join(' ')}（运行 --help 查看用法）`)
}

const isMain = process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]
if (isMain) {
  runCli().catch((error) => {
    const message =
      error instanceof TixXinApiError
        ? `API 错误 [${error.status}${error.code !== null ? `/${error.code}` : ''}]：${error.message}${error.traceId ? ` (traceId: ${error.traceId})` : ''}`
        : error instanceof Error
          ? error.message
          : String(error)
    process.stderr.write(`${message}\n`)
    process.exitCode = 1
  })
}
