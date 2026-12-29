/*
| Gumawa o mag-reset ng Super Admin ng platform.
|
|   SA_USERNAME=superadmin SA_PASSWORD='mahabang-password' npm run superadmin
|
| Pwede ring ilagay PANSAMANTALA sa .env (burahin pagkatapos).
|  SA_USERNAME  username (3–32: letters, numbers, . _ -)
|  SA_PASSWORD  hindi bababa sa 12 characters
|  SA_NAME      pangalan (opsyonal)
| Kapag mayroon na: papalitan ang password at mala-logout ang lahat ng session niya.
| Para sa embedded DB ng dev:local, i-set ang MONGODB_URI=mongodb://127.0.0.1:27027/kainan
*/
import 'dotenv/config'
import mongoose from 'mongoose'
import bcrypt from 'bcryptjs'
import SuperAdmin from '../models/SuperAdmin.js'

const username = String(process.env.SA_USERNAME || '').trim().toLowerCase()
const password = String(process.env.SA_PASSWORD || '')
const name = String(process.env.SA_NAME || '').trim()

if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
  console.error('HINDI NATULOY: i-set ang SA_USERNAME (3–32: letters, numbers, . _ -).')
  process.exit(1)
}
if (password.length < 12) {
  console.error('HINDI NATULOY: ang SA_PASSWORD ay dapat 12 characters pataas.')
  process.exit(1)
}

await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/kainan')
try {
  const passwordHash = await bcrypt.hash(password, 10)
  const existing = await SuperAdmin.findOne({ username })
  if (existing) {
    existing.passwordHash = passwordHash
    existing.isActive = true
    existing.sessionsValidAfter = new Date(Math.floor(Date.now() / 1000) * 1000)
    if (name) existing.name = name
    await existing.save()
    console.log(`OK: na-reset ang password ng Super Admin '${username}'. Na-logout ang lahat ng session niya.`)
  } else {
    await SuperAdmin.create({ username, passwordHash, name: name || username })
    console.log(`OK: nagawa ang Super Admin '${username}'. Mag-login nang blangko ang store code.`)
  }
  const others = await SuperAdmin.find({ username: { $ne: username }, isActive: true }).select('username').lean()
  if (others.length) console.log(`PAALALA: may iba pang aktibong Super Admin: ${others.map(o => o.username).join(', ')}`)
} finally {
  await mongoose.disconnect()
}
