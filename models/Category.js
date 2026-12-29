import mongoose from 'mongoose'
import { tenantScoped } from './plugins.js'

const categorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    icon: { type: String, default: '', trim: true },
    sortOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true }
  },
  { timestamps: true }
)

categorySchema.plugin(tenantScoped)
categorySchema.index({ tenant: 1, name: 1 }, { unique: true })

export default mongoose.model('Category', categorySchema)
