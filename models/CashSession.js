import mongoose from 'mongoose'
import { tenantScoped, branchScoped } from './plugins.js'

/*
| Kaha ng isang branch sa isang araw: opening cash at pagsasara
| (bilang ng pera vs inaasahan).
*/
const cashSessionSchema = new mongoose.Schema(
  {
    businessDate: { type: String, required: true },
    openingCash: { type: Number, required: true, min: 0, default: 0 },
    openedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    openedAt: { type: Date, default: Date.now },
    remarks: { type: String, default: '', trim: true },

    status: { type: String, enum: ['Open', 'Closed'], default: 'Open' },

    // Mga bilang habang bukas (hal. tanghali, palitan ng cashier); hindi nabubura
    counts: [{
      _id: false,
      countedCash: Number,
      denominations: { type: [{ _id: false, value: Number, count: Number }], default: undefined },
      expectedCash: Number,
      variance: Number,
      remarks: { type: String, default: '' },
      countedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      countedAt: Date
    }],

    closing: {
      countedCash: { type: Number, default: null, min: 0 },
      // hal. [{ value: 1000, count: 2 }, { value: 20, count: 10 }]
      denominations: {
        type: [{ _id: false, value: Number, count: Number }],
        default: undefined
      },
      expectedCash: { type: Number, default: null },
      // countedCash − expectedCash (negative = kulang)
      variance: { type: Number, default: null },
      closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      closedAt: { type: Date, default: null },
      remarks: { type: String, default: '', trim: true }
    }
  },
  { timestamps: true }
)

cashSessionSchema.plugin(tenantScoped)
cashSessionSchema.plugin(branchScoped)
cashSessionSchema.index({ tenant: 1, branch: 1, businessDate: 1 }, { unique: true })

export default mongoose.model('CashSession', cashSessionSchema)
