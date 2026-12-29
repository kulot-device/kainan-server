/*
| Patakbuhin ang API kahit walang naka-install na MongoDB.
| Gumagamit ng embedded MongoDB (mongodb-memory-server) at sine-save
| ang data sa server/.data para hindi mawala pag-restart.
|
|   npm run dev:local
*/
import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import mongoose from 'mongoose'
import { MongoMemoryServer } from 'mongodb-memory-server'
import { createApp } from '../app.js'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const dbPath = path.join(root, '.data')
fs.mkdirSync(dbPath, { recursive: true })

process.env.JWT_SECRET ||= 'local-dev-secret-palitan-sa-production'

const mongo = await MongoMemoryServer.create({
  instance: { dbPath, storageEngine: 'wiredTiger', port: 27027 }
})
await mongoose.connect(mongo.getUri('kainan'))
console.log(`✅ Embedded MongoDB (${dbPath})`)

const PORT = process.env.PORT || 5000
const server = createApp().listen(PORT, () => {
  console.log(`🍽️  Kainan API (local) on http://localhost:${PORT}`)
})

const stop = async () => {
  server.close()
  await mongoose.disconnect()
  await mongo.stop({ doCleanup: false })
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
