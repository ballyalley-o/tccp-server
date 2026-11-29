import jwt                    from 'jsonwebtoken'
import GLOBAL                 from '@config/global.config'
import { AUTH_KEY }           from '@common/constant'
import { Code }               from '@common/constant/enum'

import asyncHandler           from '@common/middleware/async-handler'
import ErrorResponse          from '@common/util/error-response'
import AuthUser               from '@module/auth/auth.user/model/AuthUser'
/**
 * Protect routes
 */
const protect = asyncHandler(async (req: any, res, next) => {
  let token

  if (req.cookies?.token) {
    token = req.cookies.token
  } else if (req.headers.authorization && req.headers.authorization.startsWith(AUTH_KEY.BEARER)) {
    token = req.headers.authorization.split(' ')[1]
  }

  if (!token) {
    return next(ErrorResponse.localized((res.statusCode = Code.UNAUTHORIZED), 'UNAUTHORIZED', 'server.response.error.status_401'))
  }

  try {
    const decoded = jwt.verify(token, GLOBAL.JWT_SECRET as string) as { id: string; tokenVersion: number }
    if (!Number.isInteger(decoded.tokenVersion)) throw new Error('Invalid session version')
    // Read authoritative status/version/role on every request. Process-local
    // caches cannot safely revoke sessions across multiple server instances.
    const user = await AuthUser.findById(decoded.id).populate('role').select('-password').lean()
    if (!user || user.archivedAt || user.deletedAt) {
      return next(ErrorResponse.localized(Code.UNAUTHORIZED, 'UNAUTHORIZED', 'server.response.error.status_401'))
    }
    const populatedRole = user.role as any
    ;(user as any)._role = populatedRole
    ;(user as any).role = populatedRole?.name
    ;(user as any).roleActions = populatedRole && !populatedRole.archivedAt && Array.isArray(populatedRole.actions) ? populatedRole.actions : []

    if (user.status !== 'active') {
      return next(ErrorResponse.localized(Code.UNAUTHORIZED, 'ACCOUNT_DELETED', 'server.response.error.account_deleted'))
    }

    if (user.tokenVersion !== decoded.tokenVersion) {
      return next(ErrorResponse.localized(Code.UNAUTHORIZED, 'SESSION_EXPIRED', 'server.response.error.session_expired'))
    }

    req.user = { ...user, id: user._id.toString() }
    next()
  } catch (err) {
    return next(ErrorResponse.localized((res.statusCode = Code.UNAUTHORIZED), 'UNAUTHORIZED', 'server.response.error.status_401'))
  }
})

export { protect }
