import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import User from '../models/User.js'
import Tenant, { canLogin } from '../models/Tenant.js'
import SuperAdmin from '../models/SuperAdmin.js'
import Branch from '../models/Branch.js'
import Business from '../models/Business.js'
import { touchOnline } from '../utils/online.js'
import { HttpError, forbidden } from '../utils/http.js'

export const IMPERSONATION_SECONDS = 60 * 60

export function signToken (user) {
  return jwt.sign(
    { sub: String(user._id), tid: String(user.tenant), role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  )
}

// "Access as" ng Super Admin: token ng tenant user na may tatak na `imp`, 1 oras lang
export function signImpersonationToken (user, superAdmin) {
  return jwt.sign(
    { sub: String(user._id), tid: String(user.tenant), role: user.role, imp: superAdmin.username },
    process.env.JWT_SECRET,
    { expiresIn: IMPERSONATION_SECONDS }
  )
}

export function signSuperToken (sa) {
  return jwt.sign(
    { sub: String(sa._id), sa: true },
    process.env.JWT_SECRET,
    { expiresIn: process.env.SA_JWT_EXPIRES_IN || '12h' }
  )
}

// Bakit hindi makapag-login ang tindahan
export function blockedMessage (tenant) {
  if (tenant.status === 'Pending') return 'Hinihintay pa ang approval ng registration ng tindahang ito. Subukan ulit mamaya.'
  if (tenant.status === 'Rejected') return `Hindi na-approve ang registration ng tindahang ito.${tenant.rejectReason ? ` Dahilan: ${tenant.rejectReason}` : ''}`
  return 'Naka-suspend ang account ng negosyong ito. Makipag-ugnayan sa admin ng Kainan POS.'
}

function readToken (req) {
  const header = req.headers.authorization || ''
  if (!header.startsWith('Bearer ')) {
    throw new HttpError(401, 'Kailangan mag-login para ma-access ito.')
  }
  try {
    return jwt.verify(header.slice(7), process.env.JWT_SECRET)
  } catch {
    throw new HttpError(401, 'Invalid o expired ang login session.')
  }
}

// Para sa /api/superadmin lang
export async function protectSuper (req, res, next) {
  const payload = readToken(req)
  if (!payload.sa) throw forbidden('Super Admin lang ang may access dito.')
  const sa = await SuperAdmin.findById(payload.sub)
  if (!sa || !sa.isActive) throw new HttpError(401, 'Hindi na aktibo ang Super Admin account na ito.')
  if (sa.sessionsValidAfter && payload.iat * 1000 < sa.sessionsValidAfter.getTime()) {
    throw new HttpError(401, 'Na-reset ang account. Mag-login ulit.')
  }
  req.superAdmin = sa
  next()
}

/*
| protect: i-verify ang JWT at i-load ang user at tenant.
| Laging galing sa database ang role at branch access para
| agad na mag-apply ang pagbabago (hal. na-deactivate na user).
*/
/*
| Aling negosyo ang gamit: ang may-ari ng branch na nasa X-Branch-Id.
|  req.shop       → Business, o ang Tenant kung pangunahing negosyo
|  req.businessId → null kung pangunahin
|  req.settings   → settings ng negosyong iyon (ito ang gamitin, hindi req.tenant.settings)
*/
async function useShopOf (req, branch) {
  const business = branch?.business ? await Business.findOne({ _id: branch.business, tenant: req.tenantId }) : null
  req.shop = business || req.tenant
  req.businessId = business?._id || null
  req.settings = req.shop.settings
}

export async function protect (req, res, next) {
  const payload = readToken(req)
  if (payload.sa) throw forbidden('Para sa mga tindahan ang page na ito. Gamitin ang Access as sa Super Admin.')

  const user = await User.findOne({ _id: payload.sub, tenant: payload.tid })
  if (!user || !user.isActive) {
    throw new HttpError(401, 'Hindi na aktibo ang account na ito.')
  }

  const tenant = await Tenant.findById(user.tenant)
  if (!tenant || !tenant.isActive) {
    throw new HttpError(401, 'Hindi na aktibo ang negosyong ito.')
  }
  // Agad na epekto ang suspend (pero tuloy ang Access as ng Super Admin)
  if (!canLogin(tenant) && !payload.imp) throw new HttpError(401, blockedMessage(tenant))

  if (!payload.imp) touchOnline(user)

  req.user = user
  req.impersonatedBy = payload.imp || null
  req.tenant = tenant
  req.tenantId = tenant._id

  const raw = req.get('x-branch-id')
  if (raw && mongoose.isValidObjectId(raw)) {
    const branch = await Branch.findOne({ _id: raw, tenant: tenant._id })
    if (branch && user.canAccessBranch(branch._id)) req.headerBranch = branch
    else req.badBranch = true
  }
  await useShopOf(req, req.headerBranch)
  next()
}

// Para sa mga route na kada negosyo ang laman (menu, sangkap, settings) pero hindi
// kada branch: huwag tumuloy sa pangunahing negosyo kung mali ang branch na ipinadala.
export const knownShop = (req, res, next) => {
  if (req.badBranch) throw new HttpError(400, 'Wala na o wala kang access sa napiling branch. I-refresh ang app.')
  next()
}

export const requireRole = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user?.role)) throw forbidden()
  next()
}

/*
| withBranch: basahin ang `X-Branch-Id` header (o ?branch=) at
| siguraduhing kasama ito sa tenant at may access ang user.
| Kapag `allowAll` at "all" ang value, req.branchId = null
| (para sa reports ng Owner / multi-branch managers).
*/
export const withBranch = ({ allowAll = false } = {}) => async (req, res, next) => {
  const raw = req.get('x-branch-id') || req.query.branch || ''

  if (allowAll && raw === 'all') {
    req.branchId = null
    req.branchIds = await accessibleBranchIds(req.user)
    return next()
  }

  // Lahat ng branch ng isang negosyo: "biz:main" o "biz:<id>"
  if (allowAll && raw.startsWith('biz:')) {
    const key = raw.slice(4)
    if (key !== 'main' && !mongoose.isValidObjectId(key)) throw new HttpError(400, 'Invalid na negosyo.')
    req.branchId = null
    req.branchIds = await accessibleBranchIds(req.user, { business: key === 'main' ? null : key })
    if (!req.branchIds.length) throw new HttpError(404, 'Hindi nahanap ang negosyo.')
    return next()
  }

  if (!raw || !mongoose.isValidObjectId(raw)) {
    throw new HttpError(400, 'Pumili muna ng branch.')
  }

  const branch = String(req.headerBranch?._id) === raw ? req.headerBranch : await Branch.findOne({ _id: raw, tenant: req.tenantId })
  if (!branch) throw new HttpError(404, 'Hindi nahanap ang branch.')
  if (!branch.isActive) throw new HttpError(400, 'Naka-deactivate ang branch na ito.')
  if (!req.user.canAccessBranch(branch._id)) throw forbidden('Wala kang access sa branch na ito.')

  if (branch !== req.headerBranch) await useShopOf(req, branch)
  req.branch = branch
  req.branchId = branch._id
  req.branchIds = [branch._id]
  next()
}

export async function accessibleBranchIds (user, extra = {}) {
  const filter = { tenant: user.tenant, ...extra }
  if (!(user.role === 'Owner' || user.allBranches)) {
    filter._id = { $in: user.branches }
  }
  const rows = await Branch.find(filter).select('_id').lean()
  return rows.map(r => r._id)
}
