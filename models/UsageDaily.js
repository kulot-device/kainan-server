import mongoose from 'mongoose'

// Gamit ng buong platform kada araw (Super Admin → Usage). Isang maliit na document kada araw.
const usageDailySchema = new mongoose.Schema({
  day: { type: String, required: true, unique: true }, // YYYY-MM-DD
  requests: { type: Number, default: 0 },
  bytesOut: { type: Number, default: 0 },
  errors5xx: { type: Number, default: 0 },
  awakeSeconds: { type: Number, default: 0 }
})

export default mongoose.model('UsageDaily', usageDailySchema)
