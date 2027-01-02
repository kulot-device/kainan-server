import mongoose from 'mongoose'
import { tenantScoped } from './plugins.js'

/*
| Talaan ng mga sensitibong aksyon (hindi nababago o nabubura).
*/
export const AUDIT_ACTIONS = [
  'order.edit', 'order.void', 'order.delete',
  'cash.reopen', 'cash.opening', 'cash.movement.delete', 'cash.movement.owner',
  'advance.delete'
]

const auditLogSchema = new mongoose.Schema(
  {
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', default: null },
    action: { type: String, enum: AUDIT_ACTIONS, required: true },
    businessDate: { type: String, required: true },
    // hal. "Order #12"
    subject: { type: String, default: '' },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
    summary: { type: String, default: '' },
    reason: { type: String, default: '' },
    // Epekto sa pera (+ dagdag, − bawas)
    amount: { type: Number, default: 0 },
    details: { type: mongoose.Schema.Types.Mixed, default: null },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // Username ng Super Admin kapag ginawa habang naka-"Access as"
    impersonatedBy: { type: String, default: null }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
)

auditLogSchema.plugin(tenantScoped)
auditLogSchema.index({ tenant: 1, branch: 1, businessDate: -1 })
auditLogSchema.index({ tenant: 1, order: 1 })

export default mongoose.model('AuditLog', auditLogSchema)
