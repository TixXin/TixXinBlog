/**
 * @file audit-request.ts
 * @description 单次请求中的最小审计上下文，不持有凭据副本。
 */
import type { AuthedRequest } from '../../common/guards/admin-auth.guard'
import { formatApiTokenAuditActor } from '../../common/guards/api-token-verifier'
import type { AuditActor } from './audit.service'
export interface AuditRequest extends AuthedRequest {
  auditId?: string
  auditActor?: AuditActor
  auditResourceId?: string
  auditFinished?: boolean
  auditHandlerStarted?: boolean
}
export function requestAuditActor(request: AuditRequest): AuditActor | undefined {
  const admin = request.adminUser
  if (!admin) return request.auditActor
  if (admin.authType === 'api_token' && admin.apiToken) {
    return {
      id: admin.id,
      name: formatApiTokenAuditActor(admin.username, admin.apiToken.name, admin.apiToken.prefix),
    }
  }
  return { id: admin.id, name: admin.username, sessionId: admin.sessionId || undefined }
}
