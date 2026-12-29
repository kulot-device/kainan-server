import mongoose from 'mongoose'
import { tenantScoped, branchScoped } from './plugins.js'

export const MOVEMENT_TYPES = [
  'Stock In',     // bili / dating ng supply
  'Sale',         // nabawas dahil sa order (recipe)
  'Void',         // ibinalik dahil na-void ang order
  'Wastage',      // nasira / natapon / expired
  'Adjustment',   // pagwawasto (hal. physical count)
  'Transfer In',  // galing sa ibang branch
  'Transfer Out'  // ipinadala sa ibang branch
]

const inventoryTransactionSchema = new mongoose.Schema(
  {
    item: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryItem', required: true },
    type: { type: String, enum: MOVEMENT_TYPES, required: true },
    direction: { type: String, enum: ['IN', 'OUT'], required: true },
    quantity: { type: Number, required: true, min: 0 },
    unit: { type: String, default: '' },
    unitCost: { type: Number, default: 0, min: 0 },
    totalCost: { type: Number, default: 0, min: 0 },
    balanceAfter: { type: Number, required: true },
    businessDate: { type: String, required: true },

    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
    // Para sa transfers: ang kabilang branch
    otherBranch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', default: null },
    expense: { type: mongoose.Schema.Types.ObjectId, ref: 'Expense', default: null },

    reason: { type: String, default: '', trim: true },
    performedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
)

inventoryTransactionSchema.plugin(tenantScoped)
inventoryTransactionSchema.plugin(branchScoped)
inventoryTransactionSchema.index({ tenant: 1, branch: 1, item: 1, createdAt: -1 })
inventoryTransactionSchema.index({ tenant: 1, branch: 1, businessDate: 1, type: 1 })
inventoryTransactionSchema.index({ order: 1 })

export default mongoose.model('InventoryTransaction', inventoryTransactionSchema)
