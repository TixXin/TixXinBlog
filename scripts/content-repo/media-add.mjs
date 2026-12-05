/**
 * @file media-add.mjs
 * @description 向内容仓库新增受管图片：按后端同一规范校验 PNG/JPEG/WebP、去元信息重编码为 WebP，
 *              按 SHA-256 幂等复用已有条目，写入 media/<UUID>.webp 与 media/index.yaml。
 * @author TixXin
 * @since 2026-12-05
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'
import { MANIFEST } from './layout.mjs'
import { fromYaml, toYaml } from './markdown.mjs'
import { sha256 } from './media.mjs'

const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_INPUT_PIXELS = 40_000_000
const MAX_MEDIA_ITEMS = 300

const backendRequire = createRequire(new URL('../../src/backend/server-main/package.json', import.meta.url))

function detectFormat(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg'
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP')
    return 'webp'
  return null
}

function validateFileName(name) {
  if (
    !name ||
    name.length > 240 ||
    [...name].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127) ||
    /[\\/\u202a-\u202e\u2066-\u2069]/.test(name) ||
    !/\.(?:jpe?g|png|webp)$/i.test(name)
  )
    throw new Error('图片文件名无效，仅支持 .jpg/.jpeg/.png/.webp 且长度不超过 240')
}

export async function normalizeRepoImage(filePath) {
  const full = resolve(filePath)
  if (!existsSync(full)) throw new Error(`图片文件不存在：${full}`)
  const name = basename(full)
  validateFileName(name)
  const bytes = readFileSync(full)
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Error('图片大小必须在 1B 到 8MiB 之间')
  const format = detectFormat(bytes)
  if (!format) throw new Error('图片真实内容不是受支持的 PNG、JPEG 或 WebP')
  const sharp = backendRequire('sharp')
  try {
    const image = sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'warning' })
    const metadata = await image.metadata()
    if (metadata.format !== format || !metadata.width || !metadata.height || (metadata.pages ?? 1) > 1)
      throw new Error('unsupported')
    const result = await image
      .rotate()
      .resize({ width: 4096, height: 4096, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 90 })
      .timeout({ seconds: 8 })
      .toBuffer({ resolveWithObject: true })
    return { name, buffer: result.data, width: result.info.width, height: result.info.height }
  } catch {
    throw new Error('图片解码失败或为多帧动图，请提供单帧静态 PNG、JPEG 或 WebP')
  }
}

export async function addRepoMedia({ dir, file, alt = '', description = '', now = () => new Date().toISOString() }) {
  const root = resolve(dir)
  const manifestPath = join(root, MANIFEST)
  if (!existsSync(manifestPath)) throw new Error(`${root} 没有 ${MANIFEST}，不是内容仓库`)
  if (alt.length > 300) throw new Error('替代文本（--alt）长度不能超过 300 字')
  if (description.length > 1000) throw new Error('说明（--description）长度不能超过 1000 字')

  const manifest = fromYaml(readFileSync(manifestPath, 'utf8'), MANIFEST) ?? {}
  const indexPath = join(root, 'media', 'index.yaml')
  const index = existsSync(indexPath) ? (fromYaml(readFileSync(indexPath, 'utf8'), 'media/index.yaml') ?? []) : []
  if (!Array.isArray(index)) throw new Error('media/index.yaml 必须是列表')
  if (manifest.mediaIncluded === false && index.length > 0)
    throw new Error('当前仓库导出时未附带图片文件（mediaIncluded: false），请先导出含图片的内容包后再添加新图片')

  const normalized = await normalizeRepoImage(file)
  const digest = sha256(normalized.buffer)
  const existing = index.find(
    (entry) => entry && !entry.deleted && entry.sha256 === digest && existsSync(join(root, 'media', `${entry.id}.webp`)),
  )
  if (existing) return { reused: true, item: existing, url: `/api/v1/media/${existing.id}.webp` }
  if (index.length >= MAX_MEDIA_ITEMS) throw new Error(`内容包最多支持 ${MAX_MEDIA_ITEMS} 张受管图片`)

  const id = randomUUID()
  const item = {
    id,
    description,
    name: normalized.name,
    alt,
    sha256: digest,
    byteSize: normalized.buffer.length,
    width: normalized.width,
    height: normalized.height,
    createdAt: now(),
    deleted: false,
  }
  mkdirSync(join(root, 'media'), { recursive: true })
  writeFileSync(join(root, 'media', `${id}.webp`), normalized.buffer)
  writeFileSync(indexPath, toYaml([...index, item]))
  if (manifest.mediaIncluded !== true) {
    manifest.mediaIncluded = true
    writeFileSync(manifestPath, toYaml(manifest))
  }
  return { reused: false, item, url: `/api/v1/media/${id}.webp` }
}
