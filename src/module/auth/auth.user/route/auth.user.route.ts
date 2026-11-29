import { Router }                       from 'express'
import { PathDir }                      from '@config/dir.config'
import { MODULE }                       from '@config/module.config'
import { AuthUser, AuthUserController } from '@module/auth'
import { advancedResult }               from '@common/middleware'
import { authorizeAction }              from '@common/security/guard'
import { protect }                      from '@common/security/protect'

import { input, profile } from '@module/auth/auth/security-input'
import { mutationOrigin } from '@module/admin/admin.console/route'

const router = Router({ mergeParams: true })

router.get(
  PathDir.ROOT,
  protect,
  authorizeAction('manage:user'),
  advancedResult(AuthUser, '', {
    select : ['_id', 'firstname', 'lastname', 'email', 'organization', 'username', 'role', 'avatar', 'location', 'status', 'createdAt', 'updatedAt'],
    sort   : ['firstname', 'lastname', 'email', 'username', 'status', 'createdAt', 'updatedAt'],
    include: {
      role: {
        path  : MODULE.Auth.submodule.AuthRole.name,
        select: '_id name label actions'
      }
    }
  }),
  AuthUserController.getUsers
)
router.get(PathDir.ID, protect, authorizeAction('manage:user'), AuthUserController.getUser)
router.post(PathDir.ROOT, protect, authorizeAction('manage:any'), (_req, res) => { res.status(409).json({ success: false, message: 'Use student registration or the audited trainer invitation workflow' }) })
router.put(PathDir.ID, protect, authorizeAction('update:user'), mutationOrigin, input(profile), AuthUserController.updateUser)
router.delete(PathDir.ID, protect, authorizeAction('manage:any'), (_req, res) => { res.status(409).json({ success: false, message: 'Use audited account suspension; permanent deletion is unavailable' }) })

router.put(PathDir.UPLOAD_AVATAR, protect, AuthUserController.uploadUserAvatar)

/**
 * @path - {baseUrl}/api/{apiVer}/auth/user/...
 */
export default router
