import { HttpError } from './http.js'

// Tunay na IP ng user: nasa likod ng Cloudflare ang Render, kaya sa req.ip ay proxy lang ang makikita
export const clientIp = req => String(req.get?.('cf-connecting-ip') || req.ip || '').slice(0, 64)

/*
| Simpleng limit kada IP, nasa memory (sapat sa iisang instance), gaya ng sa Retail at LPG.
| Ang limit ay binabasa kada request para mabago sa env.
*/
const buckets = new Map() // "name:ip" → [timestamps]
export const rateLimit = ({ name, limit, windowMs }) => (req, res, next) => {
  const now = Date.now()
  if (buckets.size > 5000) for (const [k, v] of buckets) if (now - v.at(-1) > 3600000) buckets.delete(k)
  const key = `${name}:${clientIp(req)}`
  const hits = (buckets.get(key) || []).filter(t => now - t < windowMs)
  if (hits.length >= limit()) {
    res.set('Retry-After', String(Math.ceil((windowMs - (now - hits[0])) / 1000)))
    throw new HttpError(429, 'Masyadong maraming subok. Subukan ulit mamaya.')
  }
  hits.push(now)
  buckets.set(key, hits)
  next()
}
