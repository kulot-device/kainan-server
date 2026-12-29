import mongoose from 'mongoose'
import { clientIp } from '../utils/rateLimit.js'

/*
| Talaan ng platform: login ng tenant users at Super Admin, maling login,
| at mga ginawa ng Super Admin (pag-edit ng tenant, Access as, reset...).
| Cross-tenant ito, kaya Super Admin lang ang nakakabasa.
*/
export const ACTIVITY_EVENTS = [
  'LOGIN', 'FAILED_LOGIN', 'BLOCKED_LOGIN',
  'SA_LOGIN', 'SA_FAILED_LOGIN',
  'REGISTERED', 'REGISTRATION_APPROVED', 'REGISTRATION_REJECTED',
  'IMPERSONATE', 'TENANT_CREATED', 'TENANT_UPDATED', 'PASSWORD_RESET', 'FORCED_MESSAGE', 'ANNOUNCEMENT',
  'PAYMENT_SUBMITTED', 'PAYMENT_VERIFIED', 'PAYMENT_REJECTED', 'PAYMENT_RECORDED',
  'EXPANSION_REQUESTED', 'EXPANSION_APPROVED', 'EXPANSION_REJECTED'
]

const activityLogSchema = new mongoose.Schema({
  tenant: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', default: null },
  user: { type: mongoose.Schema.Types.ObjectId, default: null },
  username: { type: String, default: '' },
  // Super Admin na gumawa (para sa SA events)
  actor: { type: String, default: '' },
  event: { type: String, enum: ACTIVITY_EVENTS, required: true },
  detail: { type: String, default: '' },
  ip: { type: String, default: '' },
  userAgent: { type: String, default: '' },
  at: { type: Date, default: Date.now }
})

activityLogSchema.index({ at: -1 })
activityLogSchema.index({ tenant: 1, at: -1 })
activityLogSchema.index({ event: 1, at: -1 })

const ActivityLog = mongoose.model('ActivityLog', activityLogSchema)

export const clientInfo = req => ({
  ip: clientIp(req),
  userAgent: String(req.get?.('user-agent') || '').slice(0, 300)
})

// Hindi dapat bumagsak ang aksyon dahil lang hindi naitala
export async function logActivity (req, data) {
  try {
    await ActivityLog.create({ ...clientInfo(req), ...data })
  } catch (err) {
    console.error('Activity log failed', data?.event, err)
  }
}

export default ActivityLog
