import mongoose from 'mongoose'

/*
| Super Admin ng platform: walang tenant, hindi kasama sa User ng tenant.
| Nagla-login gamit ang blangkong store code.
| Gumawa / mag-reset: npm run superadmin (tingnan ang scripts/superadmin.js)
*/
const superAdminSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, default: '' },
    username: { type: String, required: true, unique: true, trim: true, lowercase: true, match: /^[a-z0-9._-]{3,32}$/ },
    passwordHash: { type: String, required: true, select: false },
    isActive: { type: Boolean, default: true },
    lastLoginAt: { type: Date, default: null },
    // Lahat ng token na mas luma rito ay hindi na tatanggapin (pagkatapos mag-reset)
    sessionsValidAfter: { type: Date, default: null }
  },
  { timestamps: true }
)

export default mongoose.model('SuperAdmin', superAdminSchema)
