import mongoose from 'mongoose'
import { tenantScoped } from './plugins.js'

/*
| Empleyado (hiwalay sa User: hindi lahat ng staff ay may login).
| Naka-assign sa isang home branch.
*/
const employeeSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    code: { type: String, default: '', trim: true, maxlength: 20 },
    position: { type: String, default: '', trim: true, maxlength: 40 },
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', required: true },
    // Para sa tantiyang sahod (0 = hindi ginagamit)
    dailyRate: { type: Number, default: 0, min: 0 },
    contactNumber: { type: String, default: '', trim: true, maxlength: 30 },
    isActive: { type: Boolean, default: true }
  },
  { timestamps: true }
)

employeeSchema.plugin(tenantScoped)
employeeSchema.index({ tenant: 1, branch: 1, isActive: 1, name: 1 })

export default mongoose.model('Employee', employeeSchema)
