import mongoose from 'mongoose'

/*
| Para sa daily order numbers kada branch.
| key halimbawa: "order:2026-12-16"
*/
const counterSchema = new mongoose.Schema({
  tenant: { type: mongoose.Schema.Types.ObjectId, required: true },
  branch: { type: mongoose.Schema.Types.ObjectId, required: true },
  key: { type: String, required: true },
  seq: { type: Number, default: 0 }
})

counterSchema.index({ tenant: 1, branch: 1, key: 1 }, { unique: true })

export async function nextSequence (tenant, branch, key) {
  const doc = await Counter.findOneAndUpdate(
    { tenant, branch, key },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  )
  return doc.seq
}

const Counter = mongoose.model('Counter', counterSchema)
export default Counter
