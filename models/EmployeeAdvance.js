import mongoose from 'mongoose'
import { tenantScoped, branchScoped } from './plugins.js'
import { round2 } from '../utils/http.js'

/*
| Cash advance (bale) ng empleyado. Utang ito, hindi gastos, hangga't hindi
| naikakaltas sa sahod.
|  Advance: ibinigay na pera
|    source Store = mula sa kaha o e-wallet (tingnan ang method)
|           Owner = sariling pera ng may-ari
|           Old   = dati nang utang bago gamitin ang app; walang galaw ng pera
|  Payment: bawas sa utang
|    source Store  = ibinalik ng empleyado sa kaha o e-wallet
|           Salary = kaltas sa sahod; dito nagiging gastos (sahod) ang advance
| Ang Store na record ay direktang binabasa ng kaha (computeLedger).
*/
export const ADVANCE_SOURCES = { Advance: ['Store', 'Owner', 'Old'], Payment: ['Store', 'Salary'] }

const schema = new mongoose.Schema(
  {
    employee: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true },
    kind: { type: String, enum: ['Advance', 'Payment'], required: true },
    source: { type: String, enum: ['Store', 'Owner', 'Old', 'Salary'], required: true },
    // 'Cash' o e-wallet; para lang sa Store
    method: { type: String, default: '' },
    amount: { type: Number, required: true, min: 0.01 },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    remarks: { type: String, default: '', trim: true, maxlength: 200 },
    recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
)

schema.plugin(tenantScoped)
schema.plugin(branchScoped) // branch ng kaha; sa kaltas, ang home branch ng empleyado
schema.index({ tenant: 1, employee: 1, date: -1 })
schema.index({ tenant: 1, branch: 1, date: -1 })

const EmployeeAdvance = mongoose.model('EmployeeAdvance', schema)
export default EmployeeAdvance

// Natitirang utang kada empleyado, mula sa lahat ng branch: Map(id → halaga)
export async function advanceBalances (tenant, employees) {
  const rows = await EmployeeAdvance.aggregate([
    { $match: { tenant, ...(employees && { employee: { $in: employees } }) } },
    { $group: { _id: '$employee', balance: { $sum: { $cond: [{ $eq: ['$kind', 'Advance'] }, '$amount', { $multiply: ['$amount', -1] }] } } } }
  ])
  return new Map(rows.map(r => [String(r._id), round2(r.balance)]))
}

// Category ng kaltas sa Gastos at Reports: ang "Sahod" ng tindahan
export const salaryCategory = settings =>
  (settings?.expenseCategories || []).find(c => /sahod|sweldo|suweldo|salary|payroll/i.test(c)) || 'Sahod'
