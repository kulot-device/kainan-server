import mongoose from 'mongoose'
import { tenantScoped } from './plugins.js'
import { tenantSettingsSchema } from './Tenant.js'
import { BUSINESS_TYPES } from '../presets/index.js'

/*
| Karagdagang negosyo ng isang tindahan (hal. burgeran ng may-ari ng lomihan).
| Ang PANGUNAHING negosyo ay ang Tenant mismo: `business: null` (o wala) ang
| mga branch, menu at sangkap nito, kaya hindi kailangang galawin ang dating data.
| Pareho ang pangalan ng fields dito at sa Tenant, para iisa ang gamit sa Settings.
*/
const businessSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  businessType: { type: String, enum: BUSINESS_TYPES, default: 'kainan' },
  tagline: { type: String, default: '', trim: true },
  themeColor: { type: String, default: '#b45309', trim: true },
  settings: { type: tenantSettingsSchema, default: () => ({}) }
}, { timestamps: true })

businessSchema.plugin(tenantScoped)

export default mongoose.model('Business', businessSchema)
