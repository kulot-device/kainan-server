import mongoose from 'mongoose'
import { tenantScoped, branchScoped } from './plugins.js'
import { ORDER_TYPES } from './Tenant.js'

const orderAddOnSchema = new mongoose.Schema(
  {
    addOn: { type: mongoose.Schema.Types.ObjectId, ref: 'AddOn' },
    name: { type: String, required: true },
    price: { type: Number, required: true, min: 0 }
  },
  { _id: false }
)

const orderOptionSchema = new mongoose.Schema(
  {
    group: { type: String, required: true },
    choice: { type: String, required: true },
    price: { type: Number, default: 0, min: 0 }
  },
  { _id: false }
)

const orderItemSchema = new mongoose.Schema({
  menuItem: { type: mongoose.Schema.Types.ObjectId, ref: 'MenuItem', required: true },
  // Kasama na ang laki sa pangalan, hal. "Iced Latte (16oz)"
  name: { type: String, required: true },
  size: { type: mongoose.Schema.Types.ObjectId, default: null },
  options: { type: [orderOptionSchema], default: [] },
  quantity: { type: Number, required: true, min: 1 },
  unitPrice: { type: Number, required: true, min: 0 },
  addOns: { type: [orderAddOnSchema], default: [] },
  notes: { type: String, default: '', trim: true },
  lineTotal: { type: Number, required: true, min: 0 },
  // true = nabawasan ang menu stock (servings) para sa line na ito
  stockDeducted: { type: Boolean, default: false }
})

const paymentSchema = new mongoose.Schema({
  method: { type: String, required: true },
  amount: { type: Number, required: true, min: 0 },
  tendered: { type: Number, default: 0, min: 0 },
  change: { type: Number, default: 0, min: 0 },
  reference: { type: String, default: '', trim: true },
  receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  paidAt: { type: Date, default: Date.now },
  // Araw na pumasok ang pera (para sa cash ledger)
  businessDate: { type: String, default: null }
})

export const DISCOUNT_TYPES = ['None', 'Senior', 'PWD', 'Promo']
export const KITCHEN_STATUSES = ['Queued', 'Preparing', 'Ready', 'Served']

// Ibinalik na pera (hal. nabawasan ang order pagkatapos bayaran)
const refundSchema = new mongoose.Schema({
  method: { type: String, required: true },
  amount: { type: Number, required: true, min: 0.01 },
  reason: { type: String, default: '', trim: true },
  refundedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  refundedAt: { type: Date, default: Date.now },
  businessDate: { type: String, required: true }
})

const editSnapshotSchema = new mongoose.Schema({
  items: [{ _id: false, name: String, quantity: Number, addOns: [String], lineTotal: Number }],
  subtotal: Number,
  discount: Number,
  total: Number
}, { _id: false })

// Kasaysayan ng pag-edit (para sa audit)
const editSchema = new mongoose.Schema({
  at: { type: Date, default: Date.now },
  by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  reason: { type: String, default: '' },
  before: editSnapshotSchema,
  after: editSnapshotSchema,
  // Dagdag na bayad (+) o refund (−)
  settlement: {
    kind: { type: String, enum: ['None', 'Payment', 'Refund'], default: 'None' },
    method: { type: String, default: '' },
    amount: { type: Number, default: 0 }
  }
})

const orderSchema = new mongoose.Schema(
  {
    // Daily sequence kada branch (nagre-reset araw-araw)
    orderNumber: { type: Number, required: true },

    // YYYY-MM-DD sa APP_TIMEZONE, para sa daily grouping
    businessDate: { type: String, required: true, index: true },

    orderType: { type: String, enum: ORDER_TYPES, required: true },
    tableNumber: { type: Number, default: null, min: 1 },
    customerName: { type: String, default: '', trim: true },
    notes: { type: String, default: '', trim: true },

    items: {
      type: [orderItemSchema],
      validate: { validator: v => v.length > 0, message: 'Walang laman ang order.' }
    },

    subtotal: { type: Number, required: true, min: 0 },

    discount: {
      type: { type: String, enum: DISCOUNT_TYPES, default: 'None' },
      // Para sa Promo: fixed amount
      value: { type: Number, default: 0, min: 0 },
      amount: { type: Number, default: 0, min: 0 },
      reference: { type: String, default: '', trim: true }
    },

    deliveryFee: { type: Number, default: 0, min: 0 },
    total: { type: Number, required: true, min: 0 },

    // Open = hindi pa tapos; Completed = bayad na at served;
    // Void = kinansela
    status: { type: String, enum: ['Open', 'Completed', 'Void'], default: 'Open', index: true },
    kitchenStatus: { type: String, enum: KITCHEN_STATUSES, default: 'Queued' },
    paymentStatus: { type: String, enum: ['Unpaid', 'Paid'], default: 'Unpaid' },

    payments: { type: [paymentSchema], default: [] },
    // Net na bayad = payments − refunds
    amountPaid: { type: Number, default: 0, min: 0 },
    refunds: { type: [refundSchema], default: [] },

    // Offline: ID na gawa ng device (para hindi madoble kapag inulit ang sync)
    clientId: { type: String, default: undefined },
    offlineCreatedAt: { type: Date, default: null },
    syncedAt: { type: Date, default: null },
    edits: { type: [editSchema], default: [] },
    paidAt: { type: Date, default: null },

    cashier: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },

    voidReason: { type: String, default: '', trim: true },
    voidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    voidedAt: { type: Date, default: null },
    // Araw ng void (para sa refund sa cash ledger)
    voidBusinessDate: { type: String, default: null },

    completedAt: { type: Date, default: null }
  },
  { timestamps: true }
)

orderSchema.plugin(tenantScoped)
orderSchema.plugin(branchScoped)
orderSchema.index({ tenant: 1, branch: 1, businessDate: 1, orderNumber: 1 }, { unique: true })
orderSchema.index({ tenant: 1, branch: 1, status: 1, createdAt: -1 })
orderSchema.index({ tenant: 1, branch: 1, 'payments.businessDate': 1 })
orderSchema.index({ tenant: 1, branch: 1, voidBusinessDate: 1 })
orderSchema.index({ tenant: 1, clientId: 1 }, { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } })
orderSchema.index({ tenant: 1, branch: 1, 'refunds.businessDate': 1 })

export default mongoose.model('Order', orderSchema)
