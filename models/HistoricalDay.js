import mongoose from 'mongoose'
import { tenantScoped, branchScoped } from './plugins.js'

/*
| Na-import na buod ng isang araw (bago gumamit ng POS, hal. mula sa
| lumang Excel/notebook). Hiwalay sa live data; isinasama lang sa Reports
| sa mga araw na WALANG live na benta o gastos sa branch na iyon.
*/
const historicalDaySchema = new mongoose.Schema(
  {
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },

    // Benta (null = hindi kasama sa import)
    sales: { type: Number, default: null, min: 0 },
    orders: { type: Number, default: 0, min: 0 },
    discounts: { type: Number, default: 0, min: 0 },
    byOrderType: {
      type: [{ _id: false, orderType: String, sales: { type: Number, default: 0 }, orders: { type: Number, default: 0 } }],
      default: []
    },

    expenses: {
      type: [{ _id: false, category: String, description: String, amount: { type: Number, default: 0 } }],
      default: []
    },

    items: {
      type: [{ _id: false, name: String, quantity: { type: Number, default: 0 }, sales: { type: Number, default: 0 } }],
      default: []
    },

    source: { type: String, default: '', trim: true },
    importedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
)

historicalDaySchema.plugin(tenantScoped)
historicalDaySchema.plugin(branchScoped)
historicalDaySchema.index({ tenant: 1, branch: 1, date: 1 }, { unique: true })

export default mongoose.model('HistoricalDay', historicalDaySchema)
