/**
 * @file tools.mjs
 * @description TixXinBlog 极薄 MCP Server 的 8 个精选工具定义与分发实现；复用同一套 PAT HTTP 客户端，默认草稿优先。
 */
import { randomUUID } from 'node:crypto'

export const MCP_TOOLS = [
  {
    name: 'tixxin_whoami',
    description: '校验当前 TixXinBlog PAT 令牌的连通性、管理员身份与可用最小权限域。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'tixxin_list_taxonomy',
    description: '查询站内现有专栏（folders）与标签（tags），便于创建文章前对齐分类。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'tixxin_list_recent_content',
    description: '读取最近的文章、朋友圈或闪念列表，用于查重或衔接上下文。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['posts', 'moments', 'flashes'], default: 'posts' },
        status: { type: 'string', enum: ['draft', 'published', 'archived'] },
        pageSize: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tixxin_create_post_draft',
    description: '在 TixXinBlog 创建文章草稿（可选同时签发 7 天免登录预览链接），始终以 draft 写入保障安全。',
    inputSchema: {
      type: 'object',
      required: ['title', 'contentRaw'],
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 200 },
        contentRaw: { type: 'string', maxLength: 200000 },
        summary: { type: 'string', maxLength: 1000 },
        folder: { type: 'string', maxLength: 64 },
        category: { type: 'string', enum: ['tech', 'life'] },
        tags: { type: 'array', items: { type: 'string' }, maxItems: 20 },
        slug: { type: 'string', maxLength: 120 },
        cover: { type: 'string', maxLength: 2048 },
        idempotencyKey: { type: 'string', maxLength: 128 },
        issuePreviewLink: { type: 'boolean', default: true },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tixxin_get_post_preview_link',
    description: '为指定草稿文章签发 7 天免登录预览链接。',
    inputSchema: {
      type: 'object',
      required: ['postId'],
      properties: {
        postId: { type: 'integer', minimum: 1 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tixxin_create_moment',
    description: '创建一条朋友圈动态（默认 status=draft；若要直接发布须令牌拥有 moments:publish 权限）。',
    inputSchema: {
      type: 'object',
      required: ['content'],
      properties: {
        content: { type: 'string', minLength: 1, maxLength: 10000 },
        topics: { type: 'array', items: { type: 'string' }, maxItems: 10 },
        images: { type: 'array', items: { type: 'string' }, maxItems: 9 },
        mood: { type: 'string', maxLength: 80 },
        device: { type: 'string', maxLength: 80 },
        location: { type: 'string', maxLength: 160 },
        linkedArticleId: { type: 'integer', minimum: 1 },
        status: { type: 'string', enum: ['draft', 'published'], default: 'draft' },
        requestId: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tixxin_create_flash',
    description: '创建一条闪念笔记（默认 isDraft=true；若要直接发布须令牌拥有 flashes:publish 权限）。',
    inputSchema: {
      type: 'object',
      required: ['content'],
      properties: {
        content: { type: 'string', minLength: 1, maxLength: 50000 },
        type: { type: 'string', enum: ['idea', 'todo', 'memo'], default: 'memo' },
        tags: { type: 'array', items: { type: 'string' }, maxItems: 20 },
        images: { type: 'array', items: { type: 'string' }, maxItems: 9 },
        isDraft: { type: 'boolean', default: true },
        idempotencyKey: { type: 'string', maxLength: 128 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tixxin_upload_media',
    description: '上传本机图片到 TixXinBlog 受管媒体库，返回站内图片地址供文章/朋友圈/闪念引用。',
    inputSchema: {
      type: 'object',
      required: ['filePath'],
      properties: {
        filePath: { type: 'string', minLength: 1 },
        alt: { type: 'string', maxLength: 300 },
      },
      additionalProperties: false,
    },
  },
]

export async function dispatchMcpTool(client, name, args = {}) {
  switch (name) {
    case 'tixxin_whoami':
      return client.whoami()
    case 'tixxin_list_taxonomy':
      return client.listTaxonomy()
    case 'tixxin_list_recent_content': {
      const kind = args.kind ?? 'posts'
      const query = { status: args.status, page: 1, pageSize: args.pageSize ?? 10 }
      if (kind === 'moments') return client.listMoments(query)
      if (kind === 'flashes') return client.listFlashes(query)
      return client.listPosts(query)
    }
    case 'tixxin_create_post_draft': {
      const post = await client.createPost(
        {
          title: args.title,
          contentRaw: args.contentRaw,
          summary: args.summary ?? '',
          folder: args.folder ?? '随笔日记',
          category: args.category ?? 'life',
          tags: args.tags ?? [],
          slug: args.slug,
          cover: args.cover,
          status: 'draft',
        },
        { idempotencyKey: args.idempotencyKey },
      )
      if (args.issuePreviewLink !== false) {
        const preview = await client.createPostPreviewLink(post.id)
        return {
          post,
          preview: { ...preview, url: `${client.baseUrl}/posts/preview?token=${encodeURIComponent(preview.token)}` },
        }
      }
      return { post }
    }
    case 'tixxin_get_post_preview_link': {
      const preview = await client.createPostPreviewLink(args.postId)
      return { ...preview, url: `${client.baseUrl}/posts/preview?token=${encodeURIComponent(preview.token)}` }
    }
    case 'tixxin_create_moment':
      return client.createMoment({
        requestId: args.requestId ?? randomUUID(),
        content: args.content,
        topics: args.topics ?? [],
        images: args.images ?? [],
        mood: args.mood,
        device: args.device,
        location: args.location,
        linkedArticleId: args.linkedArticleId,
        status: args.status ?? 'draft',
      })
    case 'tixxin_create_flash':
      return client.createFlash(
        {
          content: args.content,
          type: args.type ?? 'memo',
          tags: args.tags ?? [],
          images: args.images ?? [],
          isDraft: args.isDraft !== undefined ? Boolean(args.isDraft) : true,
        },
        { idempotencyKey: args.idempotencyKey },
      )
    case 'tixxin_upload_media':
      return client.uploadMedia(args.filePath, { alt: args.alt ?? '' })
    default:
      throw new Error(`未知 MCP 工具：${name}`)
  }
}
