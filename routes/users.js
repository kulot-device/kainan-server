import { Router } from 'express'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import User, { ROLES } from '../models/User.js'
import Branch from '../models/Branch.js'
import { protect, requireRole } from '../middleware/auth.js'
import { publicUser } from './auth.js'
import { badRequest, notFound } from '../utils/http.js'

const router = Router()
router.use(protect, requireRole('Owner'))

const view = u => ({ ...publicUser(u), isActive: u.isActive, lastLoginAt: u.lastLoginAt, createdAt: u.createdAt })

async function validBranchIds (tenantId, ids) {
  const list = (Array.isArray(ids) ? ids : []).filter(id => mongoose.isValidObjectId(id))
  const rows = await Branch.find({ tenant: tenantId, _id: { $in: list } }).select('_id').lean()
  return rows.map(r => r._id)
}

router.get('/', async (req, res) => {
  const users = await User.find({ tenant: req.tenantId }).sort({ role: 1, username: 1 })
  res.json(users.map(view))
})

router.post('/', async (req, res) => {
  const b = req.body || {}
  const username = String(b.username || '').trim().toLowerCase()
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) throw badRequest('Username: 3–32 characters (letters, numbers, . _ -).')
  if (String(b.password || '').length < 6) throw badRequest('Ang password ay dapat 6 characters pataas.')
  if (!ROLES.includes(b.role)) throw badRequest('Invalid na role.')

  const branches = await validBranchIds(req.tenantId, b.branches)
  const allBranches = b.role === 'Owner' || !!b.allBranches
  if (!allBranches && !branches.length) throw badRequest('Pumili ng kahit isang branch.')

  const limit = req.tenant.limits?.users || 0
  if (limit && await User.countDocuments({ tenant: req.tenantId, isActive: true }) >= limit) {
    throw badRequest(`Hanggang ${limit} user lang ang plan ninyo. Makipag-ugnayan sa admin para dagdagan.`)
  }

  try {
    const user = await User.create({
      tenant: req.tenantId,
      name: String(b.name || '').trim(),
      username,
      passwordHash: await bcrypt.hash(b.password, 10),
      role: b.role,
      allBranches,
      branches
    })
    res.status(201).json(view(user))
  } catch (e) {
    if (e.code === 11000) throw badRequest('May gumagamit na ng username na ito.')
    throw e
  }
})

router.put('/:id', async (req, res) => {
  const b = req.body || {}
  const user = await User.findOne({ _id: req.params.id, tenant: req.tenantId })
  if (!user) throw notFound('Hindi nahanap ang user.')

  const isSelf = String(user._id) === String(req.user._id)

  if (b.role !== undefined) {
    if (!ROLES.includes(b.role)) throw badRequest('Invalid na role.')
    if (isSelf && b.role !== 'Owner') throw badRequest('Hindi mo pwedeng tanggalin ang sarili mong Owner role.')
    user.role = b.role
  }
  if (b.isActive !== undefined) {
    if (isSelf && !b.isActive) throw badRequest('Hindi mo pwedeng i-deactivate ang sarili mong account.')
    const limit = req.tenant.limits?.users || 0
    if (b.isActive && !user.isActive && limit &&
        await User.countDocuments({ tenant: req.tenantId, isActive: true }) >= limit) {
      throw badRequest(`Hanggang ${limit} user lang ang plan ninyo. Makipag-ugnayan sa admin para dagdagan.`)
    }
    user.isActive = !!b.isActive
  }
  if (b.name !== undefined) user.name = String(b.name).trim()
  if (b.branches !== undefined) user.branches = await validBranchIds(req.tenantId, b.branches)
  if (b.allBranches !== undefined) user.allBranches = !!b.allBranches
  if (user.role === 'Owner') user.allBranches = true
  if (!user.allBranches && !user.branches.length) throw badRequest('Pumili ng kahit isang branch.')

  if (b.password) {
    if (String(b.password).length < 6) throw badRequest('Ang password ay dapat 6 characters pataas.')
    user.passwordHash = await bcrypt.hash(b.password, 10)
  }

  // Siguraduhing may natitirang aktibong Owner
  if (user.role !== 'Owner' || !user.isActive) {
    const owners = await User.countDocuments({
      tenant: req.tenantId, role: 'Owner', isActive: true, _id: { $ne: user._id }
    })
    if (!owners) throw badRequest('Kailangang may kahit isang aktibong Owner.')
  }

  await user.save()
  res.json(view(user))
})

export default router
