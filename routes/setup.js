import { Router } from 'express'
import bcrypt from 'bcryptjs'
import Tenant from '../models/Tenant.js'
import Branch from '../models/Branch.js'
import User from '../models/User.js'
import Category from '../models/Category.js'
import MenuItem from '../models/MenuItem.js'
import AddOn from '../models/AddOn.js'
import { presetSummaries, getPreset, BUSINESS_TYPES, DEFAULT_BUSINESS_TYPE } from '../presets/index.js'
import { applyPresetMenu } from '../utils/applyPreset.js'
import { badRequest, slugify } from '../utils/http.js'
import { logActivity } from '../models/ActivityLog.js'
import { alertRegistration } from '../utils/push.js'
import { getSetting } from '../models/PlatformSetting.js'
import { parseMessengerId, messengerPageOf } from '../utils/messenger.js'
import { rateLimit } from '../utils/rateLimit.js'
import { toBusinessDate, addDays } from '../utils/dates.js'

const router = Router()

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/
const RESERVED = new Set(['admin', 'api', 'login', 'setup', 'register', 'app', 'www'])

router.get('/presets', (req, res) => {
  res.json({ defaultType: DEFAULT_BUSINESS_TYPE, presets: presetSummaries() })
})

const registerLimit = rateLimit({ name: 'register', windowMs: 60 * 60 * 1000, limit: () => Number(process.env.REGISTER_RATE_LIMIT) || 5 })
const slugLimit = rateLimit({ name: 'slug', windowMs: 60 * 1000, limit: () => Number(process.env.SLUG_RATE_LIMIT) || 30 })

// Facebook Page na sinusulatan pagka-register; blangko = walang Messenger na hakbang
router.get('/register-info', async (req, res) => {
  res.set('Cache-Control', 'no-store')
  res.json({ messengerPage: messengerPageOf(await getSetting('billing')) })
})

router.get('/slug-available', slugLimit, async (req, res) => {
  const slug = slugify(req.query.slug)
  if (!SLUG_RE.test(slug) || RESERVED.has(slug)) {
    return res.json({ slug, available: false, reason: 'invalid' })
  }
  const exists = await Tenant.exists({ slug })
  res.json({ slug, available: !exists })
})

/*
|--------------------------------------------------------------------------
| POST /api/setup/register
|--------------------------------------------------------------------------
| Initial setup: gagawa ng bagong Tenant, unang Branch, Owner account
| at (opsyonal) sample menu base sa napiling business type.
| Pending muna ito: hindi makakapag-login hangga't hindi ina-approve ng Super Admin.
*/
router.post('/register', registerLimit, async (req, res) => {
  if (String(req.body?.password || '').length < 8) throw badRequest('Ang password ay dapat 8 characters pataas.')
  const { tenant, owner, seeded } = await createTenantWithOwner(req.body || {}, { status: 'Pending', messengerRequired: true })
  await logActivity(req, { event: 'REGISTERED', tenant: tenant._id, user: owner._id, username: owner.username, detail: tenant.slug })
  alertRegistration(tenant, owner)
  res.status(201).json({ pending: true, tenant: { name: tenant.name, slug: tenant.slug }, seeded })
})

export const TRIAL_DAYS = 30
export const trialEnd = () => addDays(toBusinessDate(), TRIAL_DAYS)

/*
| Gumagawa ng Tenant + unang Branch + Owner (+ sample menu).
| Ginagamit ng Setup page at ng Super Admin.
*/
export async function createTenantWithOwner (b, { status = 'Trial', plan = 'Trial', messengerRequired = false } = {}) {

  const businessType = BUSINESS_TYPES.includes(b.businessType) ? b.businessType : DEFAULT_BUSINESS_TYPE
  const preset = getPreset(businessType)

  const name = String(b.businessName || '').trim()
  if (name.length < 2) throw badRequest('Ilagay ang pangalan ng negosyo.')

  const slug = slugify(b.slug || name)
  if (!SLUG_RE.test(slug) || RESERVED.has(slug)) {
    throw badRequest('Invalid ang store code. Letters, numbers at gitling (-) lang, 3–40 characters.')
  }
  if (await Tenant.exists({ slug })) throw badRequest('May gumagamit na ng store code na ito.')

  const ownerName = String(b.ownerName || '').trim()
  const username = String(b.username || '').trim().toLowerCase()
  const password = String(b.password || '')
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    throw badRequest('Username: 3–32 characters (letters, numbers, . _ -).')
  }
  if (password.length < 6) throw badRequest('Ang password ay dapat 6 characters pataas.')

  const messengerId = parseMessengerId(b.messengerId, { required: messengerRequired })

  const branchName = String(b.branchName || 'Main Branch').trim() || 'Main Branch'

  // Settings: preset defaults + anumang binago sa wizard
  const s = { ...preset.settings, ...(b.settings || {}) }
  const settings = {
    payFirst: !!s.payFirst,
    useTables: !!s.useTables,
    kitchenEnabled: !!s.kitchenEnabled,
    orderTypes: Array.isArray(s.orderTypes) && s.orderTypes.length ? s.orderTypes : preset.settings.orderTypes,
    defaultOrderType: s.defaultOrderType
  }
  if (!settings.orderTypes.includes(settings.defaultOrderType)) {
    settings.defaultOrderType = settings.orderTypes[0]
  }

  const tableCount = settings.useTables
    ? Math.max(0, Math.min(200, Number(b.tableCount ?? preset.tableCount) || 0))
    : 0

  let tenant
  try {
    tenant = await Tenant.create({
      status,
      plan,
      trialEndsAt: status === 'Trial' ? trialEnd() : null,
      contactNumber: String(b.contactNumber || '').trim().slice(0, 40),
      messengerId,
      email: String(b.email || '').trim().slice(0, 120),
      name,
      slug,
      businessType,
      tagline: String(b.tagline || '').trim(),
      themeColor: /^#[0-9a-f]{6}$/i.test(b.themeColor || '') ? b.themeColor : preset.themeColor,
      settings
    })

    const branch = await Branch.create({
      tenant: tenant._id,
      name: branchName,
      code: String(b.branchCode || 'MAIN').slice(0, 10),
      address: String(b.branchAddress || '').trim(),
      tableCount
    })

    const owner = await User.create({
      tenant: tenant._id,
      name: ownerName || username,
      username,
      passwordHash: await bcrypt.hash(password, 10),
      role: 'Owner',
      allBranches: true,
      branches: [branch._id]
    })

    let seeded = { categories: 0, items: 0 }
    if (b.withSampleMenu !== false) {
      seeded = await applyPresetMenu(tenant._id, businessType)
    }

    return { tenant, branch, owner, seeded }
  } catch (err) {
    // Best-effort cleanup para walang kalahating tenant
    if (tenant) {
      await Promise.all([
        Tenant.deleteOne({ _id: tenant._id }),
        Branch.deleteMany({ tenant: tenant._id }),
        User.deleteMany({ tenant: tenant._id }),
        Category.deleteMany({ tenant: tenant._id }),
        MenuItem.deleteMany({ tenant: tenant._id }),
        AddOn.deleteMany({ tenant: tenant._id })
      ]).catch(() => {})
    }
    if (err?.code === 11000) throw badRequest('May gumagamit na ng store code na ito.')
    throw err
  }
}

export default router
