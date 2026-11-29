import type { Request, Response, NextFunction }                          from 'express'
import AuthRole from '@module/auth/auth.role/model/AuthRole'
import { password as passwordSchema } from '@module/admin/admin.console/validation'
import { issueToken, makeToken, consumeToken, deliveryResult, transaction, audit } from '@module/admin/admin.console/service'
import { deliver, securityLink } from '@module/admin/admin.console/mail'
import bcrypt from 'bcryptjs'
import goodlog                                                           from 'good-logs'
import { AuthUser }                                                      from '@module/auth/auth.user'
import { RESPONSE, thirtyDaysFromNow, fiveSecFromNow, AUTH_KEY } from '@common/constant'
import { Code }                                                          from '@common/constant/enum'
import { ErrorResponse }                         from '@common/util'

/**
 * @path {baseUrl}/auth
 */
class AuthController {
  /**
   * _sendTokenResponse - Send Token Response
   *
   * @param user - AuthUser
   * @param statusCode - Status Code
   * @param res - Response
   * @returns void
   */
  private static _sendTokenResponse = async (user: import('mongoose').HydratedDocument<IAuthUser>, statusCode: number, res: any) => {

    if (user.status !== 'active') {
      throw new ErrorResponse(RESPONSE.error.ACCOUNT_DELETED, (res.statusCode = Code.UNAUTHORIZED))
    }

    await user.populate('role')
    const token   = user.getSignedJwtToken()
    const options = {
      expires : thirtyDaysFromNow,
      httpOnly: true,
      secure  : process.env.NODE_ENV === 'production'
    }

    res
      .status(statusCode)
      .cookie(AUTH_KEY.TOKEN, token, options)
      .json({
        success: true,
        user
    })
  }

  //@desc   Register user
  //@route  POST /register
  //@access PUBLIC
  public static async register(req: Request, res: Response, next: NextFunction) {
    const { email, username, password } = req.body

    try {
      const [emailExists, usernameExists] = await Promise.all([
        AuthUser.findOne({ email }).lean(),
        AuthUser.findOne({ username }).lean()
      ])

      if (emailExists) {
        return next(new ErrorResponse(RESPONSE.error.ALREADY_EXISTS(email), (res.statusCode = Code.FORBIDDEN)))
      }

      if (usernameExists) {
        return next(new ErrorResponse(RESPONSE.error.ALREADY_EXISTS(username), (res.statusCode = Code.FORBIDDEN)))
      }

      const role = await AuthRole.findOne({ name: 'student', archivedAt: null })
      if (!role) return next(new ErrorResponse('Student role is not configured', (res.statusCode = 503)))
      const user = await AuthUser.create({ ...req.body, role: role._id, status: 'active' })
      await AuthController._sendTokenResponse(user, Code.CREATED, res)
    } catch (error: any) {
      goodlog.error(error?.message)
      res.status(Code.BAD_REQUEST).json({
        success: false,
        message: error?.message || RESPONSE.error.FAILED_REGISTER,
        error
      })
    }
  }

  //@desc   Login user
  //@route  POST /api/v1/auth/login
  //@access PUBLIC
  public static async login(req: Request, res: Response, next: NextFunction) {
    const { email, password } = req.body

    try {
      if (!email || !password) {
        return next(ErrorResponse.localized((res.statusCode = Code.BAD_REQUEST), 'INVALID_CREDENTIAL', 'server.response.error.invalid_credential'))
      }

      const user = await AuthUser.findOne({ email, archivedAt: null }).select('+password')

      if (!user || !(await user.matchPassword(password))) {
        return next(ErrorResponse.localized((res.statusCode = Code.UNAUTHORIZED), 'INVALID_CREDENTIAL', 'server.response.error.invalid_credential'))
      }

      await AuthController._sendTokenResponse(user, Code.OK, res)
    } catch (error: any) {
      if (error instanceof Error) {
        goodlog.log(error.message)
        return next(ErrorResponse.localized((res.statusCode = Code.BAD_REQUEST), 'INVALID_CREDENTIAL', 'server.response.error.invalid_credential'))
      }
    }
  }

  //@desc     Get Log out AuthUser
  //@route    GET /auth/log-out
  //@access   PRIVATE
  public static async logout(req: Request, res: Response, _next: NextFunction) {
    res.cookie(AUTH_KEY.TOKEN, 'none', {
      expires : fiveSecFromNow,
      httpOnly: true
    })

    try {
      res.status(Code.OK).json({
        success: true,
        messageKey: 'server.response.success.logout',
        message: req.t('server.response.success.logout'),
        data: {}
      })
    } catch (error: any) {
      goodlog.error(error?.message)
      res.status(Code.BAD_REQUEST).json({
        success: false,
        message: error?.message || RESPONSE.error.FAILED_LOGOUT,
        error
      })
    }
  }

  //@desc   Get current logged in user
  //@route  GET /account
  //@access PRIVATE
  public static async myAccount(req: any, res: Response, _next: NextFunction) {
    try {
      const user = (await AuthUser.findById(req.user.id).populate('role')) || null

      if (!user) {
        return new ErrorResponse(RESPONSE.error[404], (res.statusCode = Code.NOT_FOUND))
      }
      res.status(Code.OK).json({
        success: true,
        message: RESPONSE.success[200],
        data: user
      })
    } catch (error) {
      if (error instanceof Error) {
        goodlog.log(error.message)
        return new ErrorResponse(RESPONSE.error[500], (res.statusCode = Code.INTERNAL_SERVER_ERROR))
      }
    }
  }

  //@desc   Update user details
  //@route  PUT /update
  //@access PRIVATE
  public static async updateAccount(req: Request, res: Response, _next: NextFunction) {
    const userId = req.user.id

    const fieldsToUpdate = {
      firstname: req.body.firstname,
      lastname : req.body.lastname,
      username : req.body.username,
      avatar   : req.body.avatar,
      location : req.body.location,
    }

    try {
      const user = await AuthUser.findByIdAndUpdate(userId, fieldsToUpdate, {
        new          : true,
        runValidators: true
      }).populate('role')

      res.status(Code.OK).json({
        success: true,
        message: RESPONSE.success.UPDATED,
        data: user
      })
    } catch (error: any) {
      goodlog.error(error?.message)
      res.status(Code.BAD_REQUEST).json({
        success: false,
        message: error?.message || RESPONSE.error.FAILED_UPDATE,
        error
      })
    }
  }

  //@desc   Update Password
  //@route  PUT /update-password
  //@access PRIVATE
  public static async updatePassword(req: Request, res: Response, next: NextFunction) {
    const userId = req.user.id
    const user   = await AuthUser.findById(userId).select('+password')

    if (!user) {
      return next(new ErrorResponse(RESPONSE.error.NOT_FOUND(userId), (res.statusCode = Code.NOT_FOUND)))
    }

    if (!(await user?.matchPassword(req.body.currentPassword))) {
      return next(new ErrorResponse(RESPONSE.error.INVALID_CREDENTIAL, (res.statusCode = Code.UNAUTHORIZED)))
    }

    const hashed = await bcrypt.hash(passwordSchema.parse(req.body.password), 10)
    const updated = await transaction(async session => {
      const updated = await AuthUser.findOneAndUpdate({ _id: userId, password: user.password, tokenVersion: user.tokenVersion, status: 'active' }, {
        $set: { password: hashed }, $inc: { tokenVersion: 1 }, $unset: { resetPasswordToken: '', resetPasswordExpire: '' }
      }, { session, new: true })
      if (!updated) throw new ErrorResponse('Account changed; sign in and retry', (res.statusCode = 409))
      await audit(session, userId, 'user.password_changed', userId)
      return updated
    })
    await AuthController._sendTokenResponse(updated, Code.OK, res)
  }

  //@desc   Forgot Password
  //@route  POST /forgot-password
  //@access PUBLIC
  public static async forgotPassword(req: Request, res: Response, next: NextFunction) {
    // Keep the same response for known and unknown addresses. Delivery errors
    // must not expose account existence through status or response data.
    const user = await AuthUser.findOne({ email: req.body.email, status: 'active', archivedAt: null, deletedAt: null })
    if (user) {
      const raw = makeToken()
      try {
        const link = securityLink('password_reset', raw)
        const record = await issueToken(undefined, 'password_reset', { email: user.email, user: String(user._id) }, raw, 'Self-service password reset requested')
        try {
          await deliver(user.email, 'password_reset', link)
          await deliveryResult(String(record._id), raw, true, undefined)
        } catch {
          await deliveryResult(String(record._id), raw, false, undefined)
        }
      } catch { /* Generic response; failures are not credentials or account data. */ }
    }
    res.json({ success: true, message: 'If the account is eligible, password reset instructions will be emailed.' })
  }

  //@desc   Reset Password
  //@route PUT /reset-password/:resetToken
  //@access PUBLIC
  public static async resetPassword(req: Request, res: Response, next: NextFunction) {
    await consumeToken('password_reset', req.params.resetToken, passwordSchema.parse(req.body.password))
    res.json({ success: true, message: 'Password reset complete. Sign in with your new password.' })
  }
}

export default AuthController
