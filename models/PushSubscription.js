import mongoose from 'mongoose'

/*
| Web push subscription ng Super Admin (isa kada device/browser).
| prefs: aling alerts ang gusto sa device na ito.
*/
const pushSubscriptionSchema = new mongoose.Schema({
  superAdmin: { type: mongoose.Schema.Types.ObjectId, ref: 'SuperAdmin', required: true, index: true },
  endpoint: { type: String, required: true, unique: true },
  keys: {
    p256dh: { type: String, required: true },
    auth: { type: String, required: true }
  },
  prefs: {
    registrations: { type: Boolean, default: true },
    logins: { type: Boolean, default: true },
    payments: { type: Boolean, default: true }
  },
  userAgent: { type: String, default: '' },
  lastSentAt: { type: Date, default: null }
}, { timestamps: true })

export default mongoose.model('PushSubscription', pushSubscriptionSchema)
