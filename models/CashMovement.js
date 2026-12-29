import mongoose from 'mongoose'
import { tenantScoped, branchScoped } from './plugins.js'

/*
| Mga galaw ng pera na hindi benta o gastos:
|  Cash In   - dagdag na pera sa kaha (hal. panukli mula sa owner)
|  Cash Out  - kinuhang pera (hal. remit sa owner, deposito)
|  Payout    - maliit na bayad mula sa kaha na hindi gastos (hal. rider)
|  Exchange  - palitan ng cash ↔ e-wallet (dalawang record, iisang group)
*/
export const CASH_MOVEMENT_TYPES = ['Cash In', 'Cash Out', 'Payout', 'Exchange']

const cashMovementSchema = new mongoose.Schema(
  {
    businessDate: { type: String, required: true },
    type: { type: String, enum: CASH_MOVEMENT_TYPES, required: true },
    direction: { type: String, enum: ['IN', 'OUT'], required: true },
    // 'Cash' o pangalan ng e-wallet (GCash, Maya...)
    method: { type: String, required: true, default: 'Cash' },
    amount: { type: Number, required: true, min: 0.01 },
    reason: { type: String, default: '', trim: true },
    // Pera ng may-ari: Cash In = inilagay niya, Cash Out = kinuha niya (hindi benta o gastos)
    owner: { type: Boolean, default: false },
    exchangeGroup: { type: String, default: '' },
    performedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
)

cashMovementSchema.plugin(tenantScoped)
cashMovementSchema.plugin(branchScoped)
cashMovementSchema.index({ tenant: 1, branch: 1, businessDate: 1 })

export default mongoose.model('CashMovement', cashMovementSchema)
