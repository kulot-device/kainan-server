import 'dotenv/config'
import mongoose from 'mongoose'
import { createApp } from './app.js'

if (!process.env.JWT_SECRET) {
  console.error('❌ Walang JWT_SECRET sa .env. Kopyahin ang .env.example papuntang .env.')
  process.exit(1)
}

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/kainan'
const PORT = process.env.PORT || 5000

try {
  await mongoose.connect(uri)
  console.log('✅ Connected to MongoDB')
} catch (err) {
  console.error('❌ Hindi maka-connect sa MongoDB:', err.message)
  process.exit(1)
}

createApp().listen(PORT, () => {
  console.log(`🍽️  Kainan API running on http://localhost:${PORT}`)
})
