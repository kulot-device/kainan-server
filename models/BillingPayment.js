import mongoose from 'mongoose'

/*
| Bayad ng tindahan para sa subscription ng Kainan POS.
| Isinusumite ng Owner (Pending) → vine-verify ng Super Admin:
|  Verified: nadadagdagan ang "bayad hanggang" ng tindahan
|  Rejected: may dahilan na makikita ng Owner
| Ang Super Admin ay pwede ring direktang magtala (hal. cash) — Verified agad.
*/
export const PAYMENT_STATUSES = ['Pending', 'Verified', 'Rejected']
export const BILLING_METHODS = ['GCash', 'Maya', 'Bank', 'Cash', 'Iba pa']

const billingPaymentSchema = new mongoose.Schema({
  tenant: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  method: { type: String, enum: BILLING_METHODS, default: 'GCash' },
  referenceNumber: { type: String, trim: true, default: '' },
  amount: { type: Number, required: true, min: 0 },
  // Ilang buwan ang binabayaran
  months: { type: Number, default: 1, min: 1, max: 24 },
  // Petsa ng bayad, YYYY-MM-DD
  paymentDate: { type: String, default: '' },
  note: { type: String, trim: true, default: '' },
  status: { type: String, enum: PAYMENT_STATUSES, default: 'Pending', index: true },

  submittedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  submittedByName: { type: String, default: '' },
  // Itinala mismo ng Super Admin (hindi galing sa tindahan)
  recordedBySuperAdmin: { type: Boolean, default: false },

  reviewedBy: { type: String, default: '' },
  reviewedAt: { type: Date, default: null },
  rejectReason: { type: String, default: '' },
  // Ang "bayad hanggang" bago at pagkatapos ma-verify
  previousEndsAt: { type: String, default: null },
  extendedTo: { type: String, default: null }
}, { timestamps: true })

billingPaymentSchema.index({ createdAt: -1 })
// Iwas-dobleng reference number sa iisang tindahan (blangko = walang reference, pwede)
billingPaymentSchema.index(
  { tenant: 1, referenceNumber: 1 },
  { unique: true, partialFilterExpression: { referenceNumber: { $gt: '' } } }
)

export default mongoose.model('BillingPayment', billingPaymentSchema)
