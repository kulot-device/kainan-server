import mongoose from 'mongoose'

/*
| Mga setting ng buong platform (hindi ng isang tindahan), key → value.
|  billing: kung saan magbabayad ang mga tindahan (GCash, Maya, bangko, QR)
|  vapid:   keys ng web push (kusang ginagawa kapag walang VAPID_* sa .env)
*/
const platformSettingSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  value: { type: mongoose.Schema.Types.Mixed, default: {} }
}, { timestamps: true, minimize: false })

const PlatformSetting = mongoose.model('PlatformSetting', platformSettingSchema)

export async function getSetting (key, fallback = {}) {
  const doc = await PlatformSetting.findOne({ key }).lean()
  return doc ? doc.value : fallback
}

export async function setSetting (key, value) {
  await PlatformSetting.updateOne({ key }, { $set: { value } }, { upsert: true })
  return value
}

export default PlatformSetting
