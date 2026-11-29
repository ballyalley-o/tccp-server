import bcrypt                                       from 'bcryptjs'
import crypto                                       from 'crypto'
import jwt                                          from 'jsonwebtoken'
import { Schema, model }                            from 'mongoose'
import GLOBAL                                       from '@config/global.config'
import { MODULE_KEY }                               from '@config/module.config'
import { SECURITY }                                 from '@config/security.config'
import { DATABASE_INDEX }                           from '@db'
import { SCHEMA, USER_STATUS, DEFAULT_USER_STATUS } from '@common/constant'
import { REGEX }                                    from '@common/constant/regex'

import AdminAudit from '@module/admin/admin.audit/model/AdminAudit'
const TAG = MODULE_KEY.AUTH_USER

const AuthUserSchema = new Schema<IAuthUser>(
  {
    firstname: {
      type    : String,
      required: [true, SCHEMA.FIRST_NAME],
      min     : 3,
      max     : 60,
      validate: {
        validator: function (v: string) {
          return v.length >= 3 && v.length <= 60
        },
        message: (props) => `Firstname length (${props.value.length}) exceeds the limit of 60 characters`
      }
    },
    lastname: {
      type    : String,
      max     : 60,
      validate: {
        validator: function (v: string) {
          return v.length <= 60
        },
        message: (props) => `Lastname length (${props.value.length}) exceeds the limit of 60 characters`
      }
    },
    email: {
      type    : String,
      required: [true, SCHEMA.EMAIL],
      unique  : true,
      lowercase: true,
      trim: true,
      match   : [REGEX.EMAIL, SCHEMA.EMAIL]
    },
    password: {
      type     : String,
      required : [true, SCHEMA.PASSWORD],
      minlength: 6,
      select   : false
    },
    // TODO: #68
    organization: {
      type    : String,
    },
    username: {
      type    : String,
      required: true,
      unique  : true
    },
    role: {
      type: Schema.Types.ObjectId,
      ref : MODULE_KEY.AUTH_ROLE
    },
    avatar: {
      type   : String,
      default: SCHEMA.DEFAULT_AVATAR
    },
    location: {
      type: String
    },
    status: {
      type   : String,
      enum   : USER_STATUS,
      default: DEFAULT_USER_STATUS
    },
    deletedAt: {
      type   : Date,
      default: null
    },
    deletedBy: {
      type   : Schema.Types.ObjectId,
      ref    : TAG,
      default: null
    },
    deleteScheduledAt: {
      type   : Date,
      default: null
    },
    tokenVersion: {
      type   : Number,
      default: 0
    },
    resetPasswordToken : { type: String, select: false },
    resetPasswordExpire: { type: Date, select: false }
  },
  {
    toJSON    : { virtuals: true, transform: (_doc, value: any) => {
      delete value.password
      delete value.resetPasswordToken
      delete value.resetPasswordExpire
      delete value.tokenVersion
      return value
    } },
    toObject  : { virtuals: true },
    collection: TAG,
    timestamps: true
  }
)

AuthUserSchema.pre('save', async function (next) {
  if (!this.isModified('password')) {
    return next()
  }

  const salt    = await bcrypt.genSalt(10)
  this.password = await bcrypt.hash(this.password, salt)
  next()
})

AuthUserSchema.methods.getSignedJwtToken = function () {
  return jwt.sign({ id: this._id, tokenVersion: this.tokenVersion }, GLOBAL.JWT_SECRET || '', {
    expiresIn: GLOBAL.JWT_EXP
  })
}

AuthUserSchema.methods.matchPassword = async function (enteredPassword: string) {
  return await bcrypt.compare(enteredPassword, this.password)
}

AuthUserSchema.methods.getResetPasswordToken = function () {
  const resetToken = crypto.randomBytes(32).toString('hex')

  this.resetPasswordToken  = crypto.createHash(SECURITY.CRYPTO.HASH_256).update(resetToken).digest(SECURITY.HEX)
  this.resetPasswordExpire = new Date(Date.now() + 60 * 60 * 1000)

  return resetToken
}

AuthUserSchema.index(DATABASE_INDEX.USER)

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
AuthUserSchema.add(AdminAudit.obj)

const User = model(TAG, AuthUserSchema)
export default User
