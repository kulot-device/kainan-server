/*
| Patakbuhin ang API kahit walang naka-install na MongoDB.
| Gumagamit ng embedded MongoDB (mongodb-memory-server) at sine-save
| ang data sa server/.data para hindi mawala pag-restart.
|
|   npm run dev:local
*/
import 'dotenv/config'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import mongoose from 'mongoose'
import { MongoMemoryServer } from 'mongodb-memory-server'
import { createApp } from '../app.js'
import { upgradeIndexes } from '../utils/indexes.js'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const dbPath = path.join(root, '.data')
fs.mkdirSync(dbPath, { recursive: true })

process.env.JWT_SECRET ||= 'local-dev-secret-palitan-sa-production'

const DB_PORT = 27027
// Isang proseso lang ang pwedeng gumamit ng .data. Kung wala ito, magulong SyntaxError ang lalabas.
const inUse = await new Promise(resolve => {
  const s = net.connect(DB_PORT, '127.0.0.1')
  s.once('connect', () => { s.destroy(); resolve(true) })
  s.once('error', () => resolve(false))
})
if (inUse) {
  console.error(`❌ May tumatakbo nang local server (gamit na ang port ${DB_PORT}). Isara muna iyon (Ctrl+C sa terminal nito), tapos ulitin.`)
  process.exit(1)
}

const mongo = await MongoMemoryServer.create({
  instance: { dbPath, storageEngine: 'wiredTiger', port: DB_PORT }
})
await mongoose.connect(mongo.getUri('kainan'))
await upgradeIndexes()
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
