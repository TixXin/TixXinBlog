/**
 * @file api-idempotency-record.entity.ts
 * @description 外部自动化写入的幂等记录：按业务域与客户端幂等键绑定规范化请求摘要及目标资源编号，防止重试或唤醒补跑重复创建。
 */
import { Entity, Index, OptionalProps, PrimaryKey, Property, Unique } from '@mikro-orm/core'
import { randomUUID } from 'node:crypto'

@Entity({ tableName: 'api_idempotency_record' })
@Unique({ properties: ['scope', 'idempotencyKey'] })
export class ApiIdempotencyRecord {
  [OptionalProps]?: 'id' | 'createdAt'

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID()

  @Property({ type: 'text' })
  scope!: string

  @Property({ type: 'text' })
  idempotencyKey!: string

  @Property({ type: 'text' })
  payloadHash!: string

  @Property({ type: 'text' })
  resourceId!: string

  @Property({ type: 'datetime' })
  @Index()
  createdAt: Date = new Date()
}
