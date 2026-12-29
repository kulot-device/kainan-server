import mongoose from 'mongoose'
import { businessScoped, tenantScoped } from './plugins.js'

const branchSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    code: { type: String, trim: true, uppercase: true, default: '' },
    address: { type: String, trim: true, default: '' },
    contactNumber: { type: String, trim: true, default: '' },

    // Ilang mesa ang meron sa branch na ito (0 = walang table numbers)
    tableCount: { type: Number, default: 10, min: 0, max: 200 },

    isActive: { type: Boolean, default: true },

    // Dagdag na bayad kada buwan (0 = kasama na sa plan, hal. ang unang branch)
    extraFee: { type: Number, default: 0, min: 0 }
  },
  { timestamps: true }
)

branchSchema.plugin(tenantScoped)
branchSchema.plugin(businessScoped)
branchSchema.index({ tenant: 1, business: 1, name: 1 }, { unique: true })

export default mongoose.model('Branch', branchSchema)
