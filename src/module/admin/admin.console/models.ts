import { Schema, model } from 'mongoose'

// Separate append-only events; the existing AdminAudit is an attribution mixin.
export const SecurityAudit = model('SecurityAudit', new Schema({
  actor: { type: Schema.Types.ObjectId, ref: 'AuthUser' },
  action: { type: String, required: true },
  target: { type: String, required: true },
  details: { type: Schema.Types.Mixed, default: {} },
  createdAt: { type: Date, default: Date.now, immutable: true }
}, { collection: 'SecurityAudit' }).index({ createdAt: -1, _id: -1 }))

export const AdminToken = model('AdminToken', new Schema({
  purpose: { type: String, enum: ['trainer_invitation', 'password_reset'], required: true },
  email: { type: String, required: true },
  firstname: String,
  lastname: String,
  user: { type: Schema.Types.ObjectId, ref: 'AuthUser' },
  userVersion: Number,
  tokenHash: { type: String, required: true, select: false },
  expiresAt: { type: Date, required: true },
  state: { type: String, enum: ['pending', 'sent', 'failed', 'accepted', 'revoked'], required: true },
  createdBy: { type: Schema.Types.ObjectId, ref: 'AuthUser' },
  consumedAt: Date,
  sentAt: Date
}, { collection: 'AdminToken', timestamps: true }).index({ purpose: 1, email: 1 }, { unique: true }))

// Serialize administrator membership changes so concurrent demotions cannot remove
// every administrator. This document is created at deployment (see documentation).
export const AdminLock = model('AdminSecurityLock', new Schema({
  _id: String,
  revision: { type: Number, default: 0 }
}, { collection: 'AdminSecurityLock' }))
