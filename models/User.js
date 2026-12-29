import mongoose from 'mongoose'
import { tenantScoped } from './plugins.js'

/*
| Roles:
|  Owner   - lahat ng branches, users, settings, reports
|  Manager - admin ng mga branch na naka-assign (menu availability,
|            expenses, reports, void)
|  Cashier - POS, orders, bayad
|  Kitchen - kitchen display lang
*/
export const ROLES = ['Owner', 'Manager', 'Cashier', 'Kitchen']

const userSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, default: '' },

    username: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      match: /^[a-z0-9._-]{3,32}$/
    },

    passwordHash: { type: String, required: true, select: false },

    role: { type: String, enum: ROLES, default: 'Cashier' },

    // true = access sa lahat ng branch (laging true para sa Owner)
    allBranches: { type: Boolean, default: false },

    branches: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Branch' }],

    isActive: { type: Boolean, default: true },

    lastLoginAt: { type: Date, default: null },

    // Setup wizard: mga hakbang na minarkahan (o nilaktawan) at kung kailan natapos
    onboarding: {
      steps: { type: [String], default: [] },
      doneAt: { type: Date, default: null }
    }
  },
  { timestamps: true }
)

userSchema.plugin(tenantScoped)

// Unique ang username sa loob lang ng isang tenant
userSchema.index({ tenant: 1, username: 1 }, { unique: true })

userSchema.methods.canAccessBranch = function (branchId) {
  if (this.role === 'Owner' || this.allBranches) return true
  return this.branches.some(b => String(b) === String(branchId))
}

export default mongoose.model('User', userSchema)
