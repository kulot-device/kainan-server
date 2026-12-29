import mongoose from 'mongoose'
import { tenantScoped } from './plugins.js'

/*
| Hiling ng Owner na magdagdag ng branch o negosyo. May dagdag na buwanang
| bayad, kaya malilikha lang ito kapag inaprubahan ng Super Admin.
|  branch:     bagong branch ng isang negosyo
|  business:   bagong negosyo kasama ang unang branch nito (isang dagdag lang)
|  reactivate: buksan ulit ang na-deactivate na may dagdag na bayad
*/
export const EXPANSION_KINDS = ['branch', 'business', 'reactivate']
export const EXPANSION_STATUSES = ['Pending', 'Approved', 'Rejected', 'Cancelled']

const expansionRequestSchema = new mongoose.Schema({
  kind: { type: String, enum: EXPANSION_KINDS, required: true },
  status: { type: String, enum: EXPANSION_STATUSES, default: 'Pending', index: true },
  // Negosyong dadagdagan ng branch (null = pangunahin); o ang nalikhang negosyo
  business: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', default: null },
  // Bubuksan ulit, o ang nalikhang branch
  branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', default: null },
  data: {
    businessName: { type: String, default: '' },
    businessType: { type: String, default: '' },
    withSampleMenu: { type: Boolean, default: false },
    branchName: { type: String, default: '' },
    code: { type: String, default: '' },
    address: { type: String, default: '' },
    contactNumber: { type: String, default: '' },
    tableCount: { type: Number, default: 0 }
  },
  note: { type: String, default: '' },
  // Dagdag na bayad kada buwan: ang nakita ng Owner, at pwedeng baguhin sa approval
  fee: { type: Number, default: 0, min: 0 },
  requestedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
  requestedByName: { type: String, default: '' },
  reviewedBy: { type: String, default: '' },
  reviewedAt: { type: Date, default: null },
  rejectReason: { type: String, default: '' },
  // Nakita na ng Owner ang resulta
  seenAt: { type: Date, default: null }
}, { timestamps: true })

expansionRequestSchema.plugin(tenantScoped)
expansionRequestSchema.index({ createdAt: -1 })

export default mongoose.model('ExpansionRequest', expansionRequestSchema)
