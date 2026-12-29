import mongoose from 'mongoose'
import { tenantScoped, branchScoped } from './plugins.js'

const expenseSchema = new mongoose.Schema(
  {
    description: { type: String, required: true, trim: true },
    category: { type: String, required: true, trim: true },
    amount: { type: Number, required: true, min: 0 },
    quantity: { type: Number, default: 1, min: 0 },
    unit: { type: String, default: '', trim: true },
    // YYYY-MM-DD
    date: { type: String, required: true, index: true },
    // Store = galing sa kaha; Owner = personal na pera ng may-ari
    paidFrom: { type: String, enum: ['Store', 'Owner'], default: 'Store' },
    remarks: { type: String, default: '', trim: true },
    recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
  },
  { timestamps: true }
)

expenseSchema.plugin(tenantScoped)
expenseSchema.plugin(branchScoped)
expenseSchema.index({ tenant: 1, branch: 1, date: -1 })

export default mongoose.model('Expense', expenseSchema)
