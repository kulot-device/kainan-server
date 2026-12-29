import mongoose from 'mongoose'
import UsageDaily from '../models/UsageDaily.js'
import { toBusinessDate } from './dates.js'

/*
| Usage meter (hinango sa Retail). Magaan para hindi makadagdag sa limits ng
| free tier: sa memory binibilang ang request, at isang $inc kada 10 minuto lang
| ang isinusulat sa database.
*/
const FLUSH_MS = 10 * 60 * 1000
const HEADER_BYTES = 300 // tantiya ng HTTP headers kada sagot
const KEYS = ['requests', 'bytesOut', 'errors5xx', 'awakeSeconds']
const blank = () => ({ requests: 0, bytesOut: 0, errors5xx: 0, awakeSeconds: 0 })

let pending = new Map() // day → bilang
let lastAwake = Date.now()
let timer = null

const bucket = day => {
  if (!pending.has(day)) pending.set(day, blank())
  return pending.get(day)
}
const add = (to, from) => { for (const k of KEYS) to[k] += from[k] || 0; return to }

const sizeOf = (chunk, enc) =>
  !chunk || typeof chunk === 'function' ? 0 : typeof chunk === 'string' ? Buffer.byteLength(chunk, typeof enc === 'string' ? enc : 'utf8') : chunk.length

export function usageMeter (req, res, next) {
  let written = 0
  const { write, end } = res
  res.write = function (chunk, enc, cb) { written += sizeOf(chunk, enc); return write.call(this, chunk, enc, cb) }
  res.end = function (chunk, enc, cb) { written += sizeOf(chunk, enc); return end.call(this, chunk, enc, cb) }
  res.on('finish', () => {
    const b = bucket(toBusinessDate())
    b.requests++
    b.bytesOut += written + HEADER_BYTES
    if (res.statusCode >= 500) b.errors5xx++
  })
  next()
}

function markAwake () {
  const now = Date.now()
  const secs = Math.round((now - lastAwake) / 1000)
  if (secs <= 0) return
  lastAwake = now
  bucket(toBusinessDate()).awakeSeconds += secs
}

export async function flushUsage () {
  markAwake()
  if (mongoose.connection.readyState !== 1 || !pending.size) return
  const batch = pending
  pending = new Map()
  for (const [day, inc] of batch) {
    try {
      await UsageDaily.updateOne({ day }, { $inc: inc }, { upsert: true })
    } catch {
      add(bucket(day), inc) // subukan ulit sa susunod
    }
  }
}

// Sa production lang (server.js) para hindi maihalo ang gamit ng sariling computer
export function startUsageFlush () {
  if (timer) return
  timer = setInterval(() => { flushUsage().catch(() => {}) }, FLUSH_MS)
  timer.unref()
  // Nagse-SIGTERM ang Render kapag natutulog o nagde-deploy: isulat muna ang naipon
  process.once('SIGTERM', () => { flushUsage().catch(() => {}).finally(() => process.exit(0)) })
}

// Bilang kada araw mula `since`: naka-save + hindi pa naisusulat
export async function usageByDay (since) {
  markAwake()
  const out = new Map()
  for (const d of await UsageDaily.find({ day: { $gte: since } }).lean()) out.set(d.day, add(blank(), d))
  for (const [day, p] of pending) if (day >= since) out.set(day, add(out.get(day) || blank(), p))
  return out
}

export const sumUsage = (byDay, since) =>
  [...byDay].filter(([d]) => d >= since).reduce((t, [, v]) => add(t, v), blank())
