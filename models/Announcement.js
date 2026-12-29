import mongoose from 'mongoose'

/*
| Announcement mula sa Super Admin: para sa lahat (tenant = null)
| o para sa isang tenant. Pwedeng ipakita rin sa login page.
*/
export const ANNOUNCEMENT_TYPES = ['Info', 'Paalala', 'Maintenance', 'Bago']

const announcementSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ANNOUNCEMENT_TYPES, default: 'Info' },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    body: { type: String, default: '', trim: true, maxlength: 2000 },
    tenant: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', default: null },
    active: { type: Boolean, default: true },
    showOnLogin: { type: Boolean, default: false },
    startsAt: { type: Date, default: null },
    endsAt: { type: Date, default: null },
    createdBy: { type: String, default: '' }
  },
  { timestamps: true }
)

announcementSchema.index({ active: 1, tenant: 1 })

// Mga aktibo ngayon: global + para sa tenant na ito
export function activeAnnouncements (tenantId, extra = {}) {
  const now = new Date()
  return Announcement.find({
    active: true,
    tenant: { $in: tenantId ? [null, tenantId] : [null] },
    $and: [
      { $or: [{ startsAt: null }, { startsAt: { $lte: now } }] },
      { $or: [{ endsAt: null }, { endsAt: { $gt: now } }] }
    ],
    ...extra
  }).sort({ createdAt: -1 }).limit(10).select('type title body createdAt').lean()
}

const Announcement = mongoose.model('Announcement', announcementSchema)
export default Announcement
