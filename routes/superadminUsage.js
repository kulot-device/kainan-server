import { Router } from 'express'
import mongoose from 'mongoose'
import Tenant from '../models/Tenant.js'
import User from '../models/User.js'
import Branch from '../models/Branch.js'
import Order from '../models/Order.js'
import { usageByDay, sumUsage } from '../utils/usage.js'
import { toBusinessDate, addDays } from '../utils/dates.js'

/*
| GET /api/superadmin/usage — gamit kumpara sa limits ng free tier.
| Kinukuha lang kapag pinindot ang Load. Mapapalitan ang limits sa env:
|  USAGE_DB_MB, USAGE_DB_CONNECTIONS, USAGE_RAM_MB, USAGE_INSTANCE_HOURS, USAGE_BANDWIDTH_GB
*/
const router = Router()
const MB = 1024 * 1024
const limit = (key, fallback) => Number(process.env[key]) || fallback
const r1 = n => Math.round(n * 10) / 10

router.get('/', async (req, res) => {
  const db = mongoose.connection.db
  const today = toBusinessDate()
  const monthStart = `${today.slice(0, 7)}-01`
  const since7 = addDays(today, -6)
  const countBy = Model => Model.aggregate([{ $group: { _id: '$tenant', n: { $sum: 1 } } }])

  const [st, connections, tenants, users, branches, orders, byDay] = await Promise.all([
    db.stats(),
    // Hindi pinapayagan sa ilang free cluster
    db.admin().command({ serverStatus: 1 }).then(s => s.connections?.current ?? null, () => null),
    Tenant.find().select('name slug status').lean(),
    countBy(User), countBy(Branch), countBy(Order),
    usageByDay(monthStart < since7 ? monthStart : since7)
  ])

  const map = rows => new Map(rows.map(r => [String(r._id), r.n]))
  const [U, B, O] = [map(users), map(branches), map(orders)]
  const month = sumUsage(byDay, monthStart)
  const traffic = u => ({ requests: u.requests, mbOut: r1(u.bytesOut / MB), errors5xx: u.errors5xx })

  res.json({
    at: new Date(),
    limits: {
      dbMb: limit('USAGE_DB_MB', 512),
      dbConnections: limit('USAGE_DB_CONNECTIONS', 500),
      ramMb: limit('USAGE_RAM_MB', 512),
      instanceHours: limit('USAGE_INSTANCE_HOURS', 750),
      bandwidthGb: limit('USAGE_BANDWIDTH_GB', 5)
    },
    mongo: {
      usedMb: r1(((st.dataSize || 0) + (st.indexSize || 0)) / MB),
      storageMb: r1((st.storageSize || 0) / MB),
      objects: st.objects || 0,
      connections
    },
    server: {
      rssMb: r1(process.memoryUsage().rss / MB),
      uptimeHours: r1(process.uptime() / 3600),
      node: process.version,
      awakeHoursMonth: r1(month.awakeSeconds / 3600)
    },
    traffic: {
      today: traffic(sumUsage(byDay, today)),
      last7: traffic(sumUsage(byDay, since7)),
      month: { ...traffic(month), gbOut: Math.round(month.bytesOut / (1024 * MB) * 1000) / 1000 }
    },
    perTenant: tenants
      .map(t => {
        const k = String(t._id)
        return { _id: t._id, name: t.name, slug: t.slug, status: t.status || 'Active', users: U.get(k) || 0, branches: B.get(k) || 0, orders: O.get(k) || 0 }
      })
      .sort((a, b) => b.orders - a.orders || b.users - a.users)
      .slice(0, 20)
  })
})

export default router
