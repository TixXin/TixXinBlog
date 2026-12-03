/**
 * @file audit-gate.guard.ts
 * @description 限流后记录写入意图；审计存储不可用时不开始管理写入。
 */
import { Injectable, Optional } from '@nestjs/common'
import type { CanActivate, ExecutionContext } from '@nestjs/common'
import { EntityManager } from '@mikro-orm/postgresql'
import { JwtService } from '@nestjs/jwt'
import type { Response } from 'express'
import { isUUID } from 'class-validator'
import { API_TOKEN_PREFIX } from '../../entities/admin-api-token.entity'
import { formatApiTokenAuditActor, lookupActiveApiToken } from '../../common/guards/api-token-verifier'
import { AuditService } from './audit.service'
import type { AuditActor } from './audit.service'
import { auditDescriptor } from './audit-description'
import { requestAuditActor } from './audit-request'
import type { AuditRequest } from './audit-request'

@Injectable()
export class AuditGateGuard implements CanActivate {
  constructor(
    private readonly audit: AuditService,
    private readonly jwt: JwtService,
    @Optional() private readonly em?: EntityManager,
  ) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuditRequest>()
    const response = context.switchToHttp().getResponse<Response>()
    const descriptor = auditDescriptor(request.path, request.method)
    if (!descriptor) return true

    request.auditActor = await this.resolveBearerActor(request.headers.authorization)
    if (!request.auditActor && !['auth.login', 'auth.logout'].includes(descriptor.action)) return true
    if (descriptor.resourceType === 'account' && request.auditActor) descriptor.resourceId = request.auditActor.id
    const ticket = (request.body as { ticket?: unknown } | undefined)?.ticket
    if (descriptor.resourceType === 'post-batch' && typeof ticket === 'string' && isUUID(ticket))
      descriptor.resourceId = ticket.toLowerCase()
    const trace = String(request.id ?? '')
    request.auditId = await this.audit.begin(descriptor, request.auditActor, isUUID(trace) ? trace : undefined)
    request.auditResourceId = descriptor.resourceId
    response.setHeader('X-Audit-Id', request.auditId)
    this.attachCompletionListeners(request, response)
    return true
  }

  private async resolveBearerActor(header: string | undefined): Promise<AuditActor | undefined> {
    if (!header?.startsWith('Bearer ')) return undefined
    const token = header.slice(7)
    try {
      if (token.startsWith(API_TOKEN_PREFIX)) {
        if (!this.em) return undefined
        const matched = await lookupActiveApiToken(this.em, token)
        if (!matched) return undefined
        return {
          id: matched.admin.id,
          name: formatApiTokenAuditActor(matched.admin.username, matched.token.name, matched.token.prefix),
        }
      }
      const payload = await this.jwt.verifyAsync<{ sub?: string; username?: string; sid?: string }>(token)
      if (typeof payload.sub !== 'string' || !isUUID(payload.sub)) return undefined
      return {
        id: payload.sub,
        name: typeof payload.username === 'string' ? payload.username.slice(0, 80) : undefined,
        sessionId: typeof payload.sid === 'string' && isUUID(payload.sid) ? payload.sid : undefined,
      }
    } catch {
      /* 非法令牌交给认证守卫拒绝，不让匿名管理探测产生数据库写放大。 */
      return undefined
    }
  }

  private attachCompletionListeners(request: AuditRequest, response: Response): void {
    response.once('finish', () => {
      if (request.auditFinished || request.auditHandlerStarted) return
      request.auditFinished = true
      void this.audit.complete(request.auditId!, {
        actor: requestAuditActor(request),
        resourceId: request.auditResourceId,
        state: response.statusCode < 400 ? 'unknown' : 'failure',
        statusCode: response.statusCode,
        summary: { fields: [] },
      })
    })
    response.once('close', () => {
      if (request.auditFinished || request.auditHandlerStarted) return
      request.auditFinished = true
      void this.audit.complete(request.auditId!, {
        actor: requestAuditActor(request),
        resourceId: request.auditResourceId,
        state: 'unknown',
        summary: { fields: [] },
      })
    })
  }
}
