/**
 * @file site-rebuild-moments.ts
 * @description 空库站点重建：朋友圈动态（含回复层级）与留言板写入。
 */
import type { EntityManager } from '@mikro-orm/postgresql'
import { createHash, randomUUID } from 'node:crypto'
import { GuestbookMessage } from '../../entities/guestbook-message.entity'
import { Moment } from '../../entities/moment.entity'
import { MomentComment } from '../../entities/moment-comment.entity'
import { Post } from '../../entities/post.entity'
import { synchronizeMediaReferences } from '../media/media-references'
import type { ContentPackage, PackageMoment } from './content-package'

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
        { moment: note },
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
