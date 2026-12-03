/**
 * @file admin-auth.guard.ts
 * @description 管理员守卫:校验 Authorization Bearer access token 或受限个人访问令牌（PAT），过期与非法分别映射错误码 21/20
 * @author TixXin
 * @since 2026-07-20
 */

import {
  CanActivate,
  ConflictException,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import type { Request } from 'express'
import { ErrorCode } from '../constants/error-codes'
import { BusinessException } from '../exceptions/business.exception'
import type { AccessTokenPayload } from '../../modules/auth/auth.service'
import { EntityManager } from '@mikro-orm/postgresql'
import { AdminSession } from '../../entities/admin-session.entity'
import { isUUID } from 'class-validator'
import { ContentContext } from '../../entities/content-context.entity'
import { API_TOKEN_PREFIX } from '../../entities/admin-api-token.entity'
import type { ApiTokenScope } from '../../entities/admin-api-token.entity'
import { msg } from '../i18n'
import { verifyApiTokenRequest } from './api-token-verifier'

export interface AuthedApiToken {
  id: string
  name: string
  prefix: string
  scopes: ApiTokenScope[]
  expiresAt: string | null
}

export interface AuthedAdminUser {
  id: string
  username: string
  sessionVersion: number
  sessionId: string
  authType?: 'session' | 'api_token'
  apiToken?: AuthedApiToken
}

export interface AuthedRequest extends Request {
  adminUser?: AuthedAdminUser
}

@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly em: EntityManager,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>()
    const header = request.headers.authorization
    if (!header?.startsWith('Bearer ')) {
      throw new BusinessException(ErrorCode.Unauthorized, msg('common.bearerMissing'), HttpStatus.UNAUTHORIZED)
    }

    const token = header.slice('Bearer '.length)
    request.adminUser = token.startsWith(API_TOKEN_PREFIX)
      ? await this.verifyApiToken(token, request)
      : await this.verifySessionJwt(token)

    if (request.path.startsWith('/api/v1/admin/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      await this.assertContentContext(request)
    }
    return true
  }

  private async verifyApiToken(token: string, request: AuthedRequest): Promise<AuthedAdminUser> {
    const verified = await verifyApiTokenRequest(this.em, token, {
      method: request.method,
      path: request.path,
      body: request.body,
    })
    return {
      id: verified.admin.id,
      username: verified.admin.username,
      sessionVersion: verified.admin.sessionVersion,
      sessionId: '',
      authType: 'api_token',
      apiToken: verified.token,
    }
  }

  private async verifySessionJwt(token: string): Promise<AuthedAdminUser> {
    let payload: AccessTokenPayload
    try {
      payload = await this.jwtService.verifyAsync<AccessTokenPayload>(token)
      if (
        typeof payload.sub !== 'string' ||
        !isUUID(payload.sub) ||
        typeof payload.sid !== 'string' ||
        !isUUID(payload.sid) ||
        !Number.isInteger(payload.version)
      )
        throw new Error('invalid identity')
    } catch (error) {
      const expired = error instanceof Error && error.name === 'TokenExpiredError'
      throw new BusinessException(
        expired ? ErrorCode.AccessTokenExpired : ErrorCode.Unauthorized,
        msg(expired ? 'common.accessTokenExpired' : 'common.accessTokenInvalid'),
        HttpStatus.UNAUTHORIZED,
      )
    }
    let session: AdminSession | null
    try {
      session = await this.em.findOne(
        AdminSession,
        { id: payload.sid, adminUser: payload.sub, revokedAt: null, expiresAt: { $gt: new Date() } },
        { populate: ['adminUser'], refresh: true },
      )
    } catch {
      throw new ServiceUnavailableException(msg('common.sessionCheckUnavailable'))
    }
    if (!session || session.adminUser.sessionVersion !== payload.version)
      throw new BusinessException(ErrorCode.Unauthorized, msg('common.sessionExpired'), HttpStatus.UNAUTHORIZED)
    const admin = session.adminUser
    return {
      id: admin.id,
      username: admin.username,
      sessionVersion: admin.sessionVersion,
      sessionId: session.id,
    }
  }

  private async assertContentContext(request: AuthedRequest): Promise<void> {
    const content = await this.em.findOneOrFail(ContentContext, { id: 'default' }, { refresh: true })
    const supplied = request.headers['x-content-context']
    if (content.requireContext && !supplied)
      throw new HttpException(msg('common.contentRestored'), HttpStatus.PRECONDITION_REQUIRED)
    if (supplied && supplied !== content.generation)
      throw new ConflictException(msg('common.contentContextChangedEdit'))
  }
}
