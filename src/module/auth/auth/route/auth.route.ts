import { Router }     from 'express'
import { PathDir }    from '@config/dir.config'
import { protect }    from '@common/security/protect'

import AuthController from '@module/auth/auth/controller/auth.controller'

import { authLimiter, registration, input, profile, forgotInput, passwordInput, resetInput, authErrors } from '../security-input'
import { mutationOrigin } from '@module/admin/admin.console/route'
import asyncHandler from '@common/middleware/async-handler'

const router = Router()

router.post(PathDir.REGISTER, authLimiter, input(registration), asyncHandler(AuthController.register))
router.post(PathDir.LOG_IN, authLimiter, AuthController.login)
router.post(PathDir.LOG_OUT, AuthController.logout)
router.get(PathDir.ACCOUNT, protect, AuthController.myAccount)
router.put(PathDir.ACCOUNT_UPDATE, protect, mutationOrigin, input(profile), asyncHandler(AuthController.updateAccount))
router.put(PathDir.UPDATE_PASSWORD, protect, mutationOrigin, passwordInput, asyncHandler(AuthController.updatePassword))
router.post(PathDir.FORGOT_PASSWORD, authLimiter, forgotInput, asyncHandler(AuthController.forgotPassword))
router.put(PathDir.RESET_PASSWORD, authLimiter, resetInput, asyncHandler(AuthController.resetPassword))

/**
 * @path - {baseUrl}/api/{appVer}/auth/...
 */
router.use(authErrors)
export default router
