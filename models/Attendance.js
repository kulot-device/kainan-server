import mongoose from 'mongoose'
import { tenantScoped, branchScoped } from './plugins.js'

export const ATTENDANCE_STATUSES = ['Present', 'Half Day', 'OT', 'Absent', 'Day Off', 'Vacation Leave', 'Sick Leave']

// Ilang araw ng sahod ang katumbas ng bawat status
export const PAY_DAYS = { Present: 1, OT: 1, 'Half Day': 0.5 }

const attendanceSchema = new mongoose.Schema(
  {
    employee: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    status: { type: String, enum: ATTENDANCE_STATUSES, required: true },
    // Para sa OT
    otHours: { type: Number, default: 0, min: 0, max: 24 },
    remarks: { type: String, default: '', trim: true, maxlength: 200 },
    recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
)

attendanceSchema.plugin(tenantScoped)
attendanceSchema.plugin(branchScoped) // branch kung saan pumasok
attendanceSchema.index({ tenant: 1, employee: 1, date: 1 }, { unique: true })
attendanceSchema.index({ tenant: 1, branch: 1, date: 1 })

export default mongoose.model('Attendance', attendanceSchema)
