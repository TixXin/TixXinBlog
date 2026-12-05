/**
 * @file site-rebuild-social.ts
 * @description 空库站点重建：受管媒体、分类标签、文章（保留原编号/状态/地址/修订时间）、闪念、朋友圈与留言写入。
 */
import type { EntityManager } from '@mikro-orm/postgresql'
import { createHash, randomUUID } from 'node:crypto'
import { SITE_OWNER_ID } from '../../common/constants/site'
import { Comment } from '../../entities/comment.entity'
import { FlashComment } from '../../entities/flash-comment.entity'
import { FlashNote } from '../../entities/flash-note.entity'
import { GuestbookMessage } from '../../entities/guestbook-message.entity'
import { MediaAsset } from '../../entities/media-asset.entity'
import { Moment } from '../../entities/moment.entity'
import { MomentComment } from '../../entities/moment-comment.entity'
import { Post } from '../../entities/post.entity'
import { PostAddress } from '../../entities/post-address.entity'
import { PostFolder } from '../../entities/post-folder.entity'
import { PostRevision } from '../../entities/post-revision.entity'
import { PostTag } from '../../entities/post-tag.entity'
import { visibleCommentWhere } from '../comment/comment-visibility'
import { synchronizeMediaReferences } from '../media/media-references'
import type { MediaStorage } from '../media/media-storage'
import { parsePostMarkdown } from '../post/post-markdown'
import { postSnapshot } from '../post/post-snapshot'
import { canonicalTaxonomyLabel } from '../post/taxonomy-aliases'
import type { ContentPackage, PackageMoment, PackagePost } from './content-package'

export async function rebuildMediaAndTaxonomies(
  em: EntityManager,
  storage: MediaStorage,
  payload: ContentPackage,
  written: string[],
): Promise<void> {
  for (const source of payload.media) {
    if (source.base64) {
      await storage.put(`${source.id}.webp`, Buffer.from(source.base64, 'base64'))
      written.push(`${source.id}.webp`)
    }
    em.create(MediaAsset, {
      id: source.id,
      originalName: source.name,
      storageKey: `${source.id}.webp`,
      mimeType: 'image/webp',
      byteSize: source.byteSize,
      width: source.width,
      height: source.height,
      sha256: source.sha256,
      alt: source.alt,
      description: source.description ?? '',
      createdAt: new Date(source.createdAt),
      deletedAt: source.deleted ? new Date(source.createdAt) : undefined,
    })
  }
  for (const folder of payload.folders) {
    const label = await canonicalTaxonomyLabel(em, 'folders', folder)
    if (!(await em.findOne(PostFolder, { label }))) em.create(PostFolder, { label })
  }
  for (const tag of payload.tags) {
    const label = await canonicalTaxonomyLabel(em, 'tags', tag.label)
    if (!(await em.findOne(PostTag, { label }))) em.create(PostTag, { label, slug: label, color: tag.color, count: 0 })
  }
  await em.flush()
}

async function rebuildPostComments(em: EntityManager, post: Post, comments: PackagePost['comments']): Promise<void> {
  const bySource = new Map(comments.map((item) => [item.sourceId, item]))
  const depth = (item: PackagePost['comments'][number]) =>
    item.parentId === null ? 0 : bySource.get(item.parentId)?.parentId === null ? 1 : 2
  const ordered = [...comments].sort((a, b) => depth(a) - depth(b) || a.sourceId - b.sourceId)
  const created = new Map<number, Comment>()
  for (const item of ordered) {
    const parent = item.parentId === null ? undefined : created.get(item.parentId)
    const comment = em.create(Comment, {
      id: item.sourceId,
      post,
      parent,
      depth: parent ? parent.depth + 1 : 0,
      authorSnapshot: { name: item.author, avatar: item.avatar || '/avatar.svg' },
      content: item.content,
      isOwner: item.isOwner,
      status: item.status,
      likes: 0,
      createdAt: new Date(item.createdAt),
    })
    created.set(item.sourceId, comment)
  }
  await em.flush()
  for (const comment of created.values()) {
    await synchronizeMediaReferences(em, `comment:${comment.id}`, 'comment', [comment.authorSnapshot.avatar], {
      post,
      comment,
    })
  }
  post.commentCount = await em.count(Comment, { post, ...visibleCommentWhere() })
}

async function resolvePostTaxonomy(em: EntityManager, rawFolder: string, rawTags: string[]) {
  const folder = await canonicalTaxonomyLabel(em, 'folders', rawFolder)
  if (!(await em.findOne(PostFolder, { label: folder }))) em.create(PostFolder, { label: folder })
  const labels = [...new Set(await Promise.all(rawTags.map((t) => canonicalTaxonomyLabel(em, 'tags', t.trim()))))]
    .filter(Boolean)
    .sort()
  const tags: PostTag[] = []
  for (const label of labels) {
    const existing = await em.findOne(PostTag, { label })
    tags.push(existing ?? em.create(PostTag, { label, slug: label, color: 'sky', count: 0 }))
  }
  await em.flush()
  return { folder, tags }
}

export async function rebuildPosts(em: EntityManager, payload: ContentPackage): Promise<void> {
  const claimedSlugs = new Set<string>()
  const ordered = [...payload.posts].sort((a, b) => Number(a.deleted) - Number(b.deleted) || a.sourceId - b.sourceId)
  for (const source of ordered) {
    const { folder, tags } = await resolvePostTaxonomy(em, source.values.folder, source.values.tags ?? [])
    const slug = source.values.slug?.trim() || undefined
    const publishedAt = new Date(source.publishedAt)
    const createdAt = new Date(source.createdAt)
    const post = em.create(Post, {
      id: source.sourceId,
      revision: 1,
      slug: slug && (!source.deleted || !claimedSlugs.has(slug)) ? slug : undefined,
      title: source.values.title,
      summary: source.values.summary ?? '',
      cover: source.values.cover || undefined,
      coverAlt: source.values.coverAlt,
      seoTitle: source.values.seoTitle,
      seoDescription: source.values.seoDescription,
      seoNoindex: Boolean(source.values.seoNoindex),
      category: source.values.category,
      folder,
      contentRaw: source.values.contentRaw,
      contentSections: parsePostMarkdown(source.values.contentRaw),
      readTimeMinutes: source.values.readTimeMinutes,
      status: source.values.status,
      pinned: Boolean(source.values.pinned),
      views: 0,
      likes: 0,
      commentCount: 0,
      publishedAt,
      createdAt,
      updatedAt: publishedAt,
      deletedAt: source.deleted ? createdAt : undefined,
      relatedContent: [],
    })
    post.tags.set(tags)
    await em.flush()
    if (post.slug && !claimedSlugs.has(post.slug)) {
      claimedSlugs.add(post.slug)
      em.create(PostAddress, { slug: post.slug, post })
    }
    await synchronizeMediaReferences(
      em,
      `post:${post.id}`,
      'post',
      [post.cover, post.contentRaw, post.contentSections],
      { post },
    )
    await rebuildPostComments(em, post, source.comments)
    em.create(PostRevision, {
      post,
      revision: 1,
      snapshot: postSnapshot(post),
      reason: '站点重建',
      createdAt: publishedAt,
    })
    await em.flush()
  }
}

export async function rebuildFlashes(em: EntityManager, payload: ContentPackage): Promise<void> {
  for (const source of payload.flashes) {
    const createdAt = new Date(source.createdAt)
    const note = em.create(FlashNote, {
      id: source.sourceId,
      userId: SITE_OWNER_ID,
      content: source.values.content ?? '',
      tags: source.values.tags ?? [],
      images: source.values.images ?? [],
      type: source.values.type ?? 'memo',
      likes: 0,
      isPinned: Boolean(source.values.isPinned),
      isArchived: Boolean(source.values.isArchived),
      isDraft: Boolean(source.values.isDraft),
      createdAt,
      updatedAt: createdAt,
    })
    await em.flush()
    await synchronizeMediaReferences(em, `flash:${note.id}`, 'flash', [note.content, note.images], { flashNote: note })
    for (const comment of source.comments) {
      const created = em.create(FlashComment, {
        flashNote: note,
        authorId: createHash('sha256').update(randomUUID()).digest('hex'),
        authorName: comment.author,
        authorAvatar: comment.avatar || '/avatar.svg',
        content: comment.content,
        status: comment.status ?? 'published',
        createdAt: new Date(comment.createdAt),
      })
      await em.flush()
      await synchronizeMediaReferences(em, `flash-comment:${created.id}`, 'flash-comment', [created.authorAvatar], {
        flashNote: note,
        flashComment: created,
      })
    }
  }
}

async function rebuildMomentComments(em: EntityManager, note: Moment, comments: PackageMoment['comments']) {
  const created = new Map<string, MomentComment>()
  for (const item of comments) {
    const comment = em.create(MomentComment, {
      id: item.sourceId,
      moment: note,
      content: item.content,
      author: item.author,
      avatar: item.avatar || '/avatar.svg',
      isOwner: item.isOwner,
      status: item.status,
      createdAt: new Date(item.createdAt),
      deletedAt: item.deleted ? new Date(item.createdAt) : null,
      visitorIdHash: createHash('sha256').update(randomUUID()).digest('hex'),
    })
    await em.flush()
    if (!item.deleted) {
      await synchronizeMediaReferences(em, `moment-comment:${comment.id}`, 'moment-comment', [comment.avatar], {
        moment: note,
        momentComment: comment,
      })
    }
    created.set(item.sourceId, comment)
  }
  for (const item of comments) {
    const own = created.get(item.sourceId)
    const reply = item.replyToId ? created.get(item.replyToId) : undefined
    if (own && reply) own.replyTo = reply
  }
  await em.flush()
}

export async function rebuildMoments(em: EntityManager, payload: ContentPackage): Promise<void> {
  for (const source of payload.moments) {
    const { linkedArticleId, ...values } = source.values
    const createdAt = new Date(source.createdAt)
    const note = em.create(Moment, {
      ...values,
      id: source.sourceId,
      content: values.content ?? '',
      status: values.status ?? 'draft',
      isPinned: Boolean(values.isPinned),
      linkedArticle: linkedArticleId ? em.getReference(Post, linkedArticleId) : null,
      publishedAt: source.publishedAt ? new Date(source.publishedAt) : null,
      deletedAt: source.deleted ? createdAt : null,
      createdAt,
      updatedAt: source.publishedAt ? new Date(source.publishedAt) : createdAt,
    })
    await em.flush()
    if (!source.deleted) {
      await synchronizeMediaReferences(
        em,
        `moment:${note.id}`,
        'moment',
        [note.content, note.images, note.linkedLink],
        {
          moment: note,
        },
      )
    }
    await rebuildMomentComments(em, note, source.comments)
  }
}

export async function rebuildGuestbook(em: EntityManager, payload: ContentPackage): Promise<void> {
  const guestbookMap = new Map<number, GuestbookMessage>()
  for (const source of payload.guestbook) {
    const createdAt = new Date(source.createdAt)
    const msg = em.create(GuestbookMessage, {
      id: source.sourceId,
      author: source.author,
      avatar: source.avatar,
      content: source.content,
      isOwner: source.isOwner,
      status: source.status,
      isPinned: source.isPinned,
      browser: source.browser || null,
      region: source.region || null,
      createdAt,
      updatedAt: createdAt,
      deletedAt: source.deleted ? createdAt : null,
      visitorIdHash: createHash('sha256').update(randomUUID()).digest('hex'),
    })
    guestbookMap.set(source.sourceId, msg)
  }
  await em.flush()
  for (const source of payload.guestbook) {
    const own = guestbookMap.get(source.sourceId)!
    if (source.replyToId !== null) own.replyTo = guestbookMap.get(source.replyToId) ?? null
    if (!source.deleted) {
      await synchronizeMediaReferences(em, `guestbook:${own.id}`, 'guestbook', [own.avatar], { guestbookMessage: own })
    }
  }
  await em.flush()
}
