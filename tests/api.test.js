/*
| Integration tests gamit ang in-memory MongoDB.
| Patakbuhin: npm test
*/
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { MongoMemoryServer } from 'mongodb-memory-server'
import { createApp } from '../app.js'
import { BUSINESS_TYPES } from '../presets/index.js'

let mongo, server, base

before(async () => {
  process.env.JWT_SECRET = 'test-secret'
  process.env.REGISTER_RATE_LIMIT = '1000'
  mongo = await MongoMemoryServer.create()
  await mongoose.connect(mongo.getUri())
  await mongoose.connection.syncIndexes()
  server = createApp().listen(0)
  base = `http://127.0.0.1:${server.address().port}/api`
})

after(async () => {
  server?.close()
  await mongoose.disconnect()
  await mongo?.stop()
})

async function api (method, path, { token, branch, body } = {}) {
  const headers = { 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  if (branch) headers['x-branch-id'] = branch
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const data = await res.json().catch(() => null)
  return { status: res.status, data }
}

// Super Admin para sa mga test na may approval
let saToken = null
async function superToken () {
  if (saToken) return saToken
  const { default: SuperAdmin } = await import('../models/SuperAdmin.js')
  const bcrypt = (await import('bcryptjs')).default
  await SuperAdmin.create({ username: 'tagaapruba', passwordHash: await bcrypt.hash('super-secret-456', 4) })
  saToken = (await api('POST', '/auth/login', { body: { store: '', username: 'tagaapruba', password: 'super-secret-456' } })).data.token
  return saToken
}
// Humiling at aprubahan: { status, data: branch }
async function addBranch (token, body) {
  const r = await api('POST', '/expansions', { token, body: { kind: 'branch', branchName: body.name, tableCount: body.tableCount } })
  if (r.status !== 201) return r
  const ok = await api('POST', `/superadmin/expansions/${r.data._id}/approve`, { token: await superToken(), body: {} })
  assert.equal(ok.status, 200, JSON.stringify(ok.data))
  const list = (await api('GET', '/branches', { token })).data
  return { status: 201, data: list.find(b => b.name === body.name) }
}

const submitRegistration = (over = {}) => api('POST', '/setup/register', {
  body: {
    businessName: 'Test Kainan',
    username: 'owner',
    password: 'secret123',
    messengerId: 'Juan Dela Cruz',
    ...over
  }
})
// Magrehistro, aprubahan ng Super Admin, at mag-login: { status, data: session + seeded }
async function register (over = {}) {
  const r = await submitRegistration(over)
  if (r.status !== 201) return r
  const sa = await superToken()
  const row = (await api('GET', '/superadmin/tenants', { token: sa })).data.rows.find(t => t.slug === r.data.tenant.slug)
  const ok = await api('POST', `/superadmin/tenants/${row._id}/approve`, { token: sa })
  assert.equal(ok.status, 200, JSON.stringify(ok.data))
  const s = await api('POST', '/auth/login', { body: { store: r.data.tenant.slug, username: over.username || 'owner', password: over.password || 'secret123' } })
  assert.equal(s.status, 200, JSON.stringify(s.data))
  return { status: 201, data: { ...s.data, seeded: r.data.seeded } }
}

test('presets: lahat ng 8 business types, kainan ang default', async () => {
  const { status, data } = await api('GET', '/setup/presets')
  assert.equal(status, 200)
  assert.equal(data.defaultType, 'kainan')
  assert.deepEqual(data.presets.map(p => p.key).sort(), [...BUSINESS_TYPES].sort())
  assert.equal(BUSINESS_TYPES.length, 8)
})

test('register: bawat preset ay gumagawa ng tenant + branch + menu', async () => {
  for (const type of BUSINESS_TYPES) {
    const { status, data } = await register({ businessName: `Shop ${type}`, businessType: type })
    assert.equal(status, 201, JSON.stringify(data))
    assert.equal(data.tenant.businessType, type)
    assert.equal(data.branches.length, 1)
    assert.ok(data.seeded.items > 0)

    const menu = await api('GET', '/menu/pos', { token: data.token, branch: data.branches[0]._id })
    assert.equal(menu.status, 200)
    assert.equal(menu.data.items.length, data.seeded.items)
  }
})

test('register: walang businessType = kainan; blank menu option', async () => {
  const { data } = await register({ businessName: 'Default Shop', withSampleMenu: false })
  assert.equal(data.tenant.businessType, 'kainan')
  assert.equal(data.seeded.items, 0)
  const dup = await register({ businessName: 'Default Shop' })
  assert.equal(dup.status, 400)
})

test('registration: Pending muna, approve/reject ng Super Admin', async () => {
  const sa = await superToken()
  const find = async slug => (await api('GET', '/superadmin/tenants', { token: sa })).data.rows.find(t => t.slug === slug)
  const login = (store, password = 'secret123') => api('POST', '/auth/login', { body: { store, username: 'owner', password } })
  const pendingN = async () => (await api('GET', '/superadmin/registrations/pending-count', { token: sa })).data.n
  const n0 = await pendingN()

  const r = await submitRegistration({ businessName: 'Hintay Kainan', contactNumber: '0917 000 0000' })
  assert.equal(r.status, 201)
  assert.equal(r.data.token, undefined) // walang kusang login
  assert.equal(r.data.pending, true)
  assert.equal(await pendingN(), n0 + 1)
  let t = await find('hintay-kainan')
  assert.equal(t.status, 'Pending')
  assert.equal(t.trialEndsAt, null)
  assert.equal(t.contactNumber, '0917 000 0000')

  // Gaya ng Retail at LPG: kailangan ang Messenger, 8 letra ang password, may Page na sinusulatan
  assert.equal(t.messengerId, 'Juan Dela Cruz')
  assert.match((await submitRegistration({ businessName: 'Walang Msgr', messengerId: '' })).data.message, /Messenger/)
  assert.equal((await submitRegistration({ businessName: 'Email Msgr', messengerId: 'juan@email.com' })).status, 400)
  assert.equal((await submitRegistration({ businessName: 'Ikli Kainan', password: 'abc1234' })).status, 400)
  const link = await submitRegistration({ businessName: 'Link Kainan', messengerId: 'https://facebook.com/Juan.DelaCruz?x=1' })
  assert.equal(link.status, 201)
  assert.equal((await find('link-kainan')).messengerId, 'juan.delacruz')
  const page = async () => (await api('GET', '/setup/register-info')).data.messengerPage
  const setPage = messengerPage => api('PUT', '/superadmin/billing/settings', { token: sa, body: { gcashName: 'RDT', messengerPage } })
  assert.equal(await page(), 'rdtsystemsph')
  assert.equal((await setPage('m.me/IbangPage')).status, 200)
  assert.equal(await page(), 'ibangpage')
  assert.equal((await setPage('hindi page!')).status, 400)
  assert.equal((await setPage(undefined)).data.messengerPage, 'ibangpage') // hindi nabubura ng lumang client
  assert.equal((await setPage('')).status, 200)
  assert.equal(await page(), '')

  // Limit kada IP
  process.env.REGISTER_RATE_LIMIT = '1'
  assert.equal((await submitRegistration({ businessName: 'Sobra Na' })).status, 429)
  process.env.REGISTER_RATE_LIMIT = '1000'

  // Tamang password: sasabihing naghihintay. Maling password: karaniwang mensahe lang.
  const wait = await login('hintay-kainan')
  assert.equal(wait.status, 403)
  assert.match(wait.data.message, /approval/)
  assert.equal((await login('hintay-kainan', 'mali-ito')).status, 401)
  assert.equal((await api('GET', '/auth/stores?q=hintay')).data.length, 0)

  // Hindi malulusutan sa Edit Status, at Super Admin lang ang makakapag-approve
  assert.equal((await api('PATCH', `/superadmin/tenants/${t._id}`, { token: sa, body: { status: 'Active' } })).status, 400)
  assert.equal((await api('POST', `/superadmin/tenants/${t._id}/approve`)).status, 401)

  assert.equal((await api('POST', `/superadmin/tenants/${t._id}/reject`, { token: sa, body: {} })).status, 400)
  assert.equal((await api('POST', `/superadmin/tenants/${t._id}/reject`, { token: sa, body: { reason: 'Doble ang registration.' } })).status, 200)
  const no = await login('hintay-kainan')
  assert.equal(no.status, 403)
  assert.match(no.data.message, /Doble ang registration/)

  // Nagbago ang isip: approve pa rin, at ngayon nagsisimula ang trial
  assert.equal((await api('POST', `/superadmin/tenants/${t._id}/approve`, { token: sa })).status, 200)
  assert.equal((await api('POST', `/superadmin/tenants/${t._id}/approve`, { token: sa })).status, 400)
  t = await find('hintay-kainan')
  assert.equal(t.status, 'Trial')
  assert.ok(t.trialEndsAt)
  const s = await login('hintay-kainan')
  assert.equal(s.status, 200)
  assert.equal((await api('GET', '/auth/me', { token: s.data.token })).status, 200)
  assert.equal((await api('PATCH', `/superadmin/tenants/${t._id}`, { token: sa, body: { status: 'Pending' } })).status, 400)
})

test('buong order flow, multi-branch at tenant isolation', async () => {
  const reg = await register({ businessName: 'Aling Nena Lomihan', businessType: 'lomihan' })
  const token = reg.data.token
  const main = reg.data.branches[0]._id

  // Login gamit ang store code
  const login = await api('POST', '/auth/login', {
    body: { store: 'aling-nena-lomihan', username: 'OWNER', password: 'secret123' }
  })
  assert.equal(login.status, 200)
  const bad = await api('POST', '/auth/login', {
    body: { store: 'aling-nena-lomihan', username: 'owner', password: 'wrong' }
  })
  assert.equal(bad.status, 401)

  // Pangalawang branch
  const b2 = await addBranch(token, { name: 'Lipa Branch', tableCount: 5 })
  assert.equal(b2.status, 201)
  const lipa = b2.data._id

  // Cashier na sa Lipa lang
  const cashier = await api('POST', '/users', {
    token, body: { username: 'cashier1', password: 'secret123', role: 'Cashier', branches: [lipa] }
  })
  assert.equal(cashier.status, 201)
  const cLogin = await api('POST', '/auth/login', {
    body: { store: 'aling-nena-lomihan', username: 'cashier1', password: 'secret123' }
  })
  const cToken = cLogin.data.token
  assert.equal(cLogin.data.branches.length, 1)

  // Bawal sa Main branch
  const denied = await api('GET', '/orders', { token: cToken, branch: main })
  assert.equal(denied.status, 403)
  // Bawal sa owner-only
  assert.equal((await api('GET', '/users', { token: cToken })).status, 403)

  // Menu
  const menu = await api('GET', '/menu/pos', { token: cToken, branch: lipa })
  const lomi = menu.data.items.find(i => i.name === 'Special Lomi')
  const addOn = menu.data.addOns.find(a => a.name === 'Extra Itlog')
  assert.equal(lomi.prices['Dine-In'], 95)

  // Branch price override (Lipa: 100)
  const ov = await api('PUT', `/menu/items/${lomi._id}/branch`, { token, branch: lipa, body: { price: 100 } })
  assert.equal(ov.status, 200)

  // Order sa Table 2, hindi pa bayad
  const o1 = await api('POST', '/orders', {
    token: cToken,
    branch: lipa,
    body: {
      orderType: 'Dine-In',
      tableNumber: 2,
      items: [{ menuItem: lomi._id, quantity: 2, addOns: [addOn._id], price: 1 }]
    }
  })
  assert.equal(o1.status, 201, JSON.stringify(o1.data))
  assert.equal(o1.data.orderNumber, 1)
  assert.equal(o1.data.total, (100 + 15) * 2) // hindi sinunod ang price mula client
  assert.equal(o1.data.paymentStatus, 'Unpaid')

  // Occupied table
  const o1b = await api('POST', '/orders', {
    token: cToken, branch: lipa,
    body: { orderType: 'Dine-In', tableNumber: 2, items: [{ menuItem: lomi._id, quantity: 1 }] }
  })
  assert.equal(o1b.status, 400)

  // Table na wala
  const o1c = await api('POST', '/orders', {
    token: cToken, branch: lipa,
    body: { orderType: 'Dine-In', tableNumber: 99, items: [{ menuItem: lomi._id, quantity: 1 }] }
  })
  assert.equal(o1c.status, 400)

  // Dagdag order sa table
  const add = await api('POST', `/orders/${o1.data._id}/items`, {
    token: cToken, branch: lipa, body: { items: [{ menuItem: lomi._id, quantity: 1 }] }
  })
  assert.equal(add.data.total, 330)

  // Kulang na bayad
  const under = await api('POST', `/orders/${o1.data._id}/pay`, {
    token: cToken, branch: lipa, body: { payments: [{ method: 'Cash', amount: 330, tendered: 300 }] }
  })
  assert.equal(under.status, 400)

  // Split payment Cash + GCash, may sukli
  const paid = await api('POST', `/orders/${o1.data._id}/pay`, {
    token: cToken, branch: lipa,
    body: { payments: [{ method: 'Cash', amount: 230, tendered: 500 }, { method: 'GCash', amount: 100, reference: 'ABC' }] }
  })
  assert.equal(paid.status, 200, JSON.stringify(paid.data))
  assert.equal(paid.data.payments[0].change, 270)
  assert.equal(paid.data.status, 'Open') // hindi pa naihain

  // Doble bayad
  const again = await api('POST', `/orders/${o1.data._id}/pay`, {
    token: cToken, branch: lipa, body: { payments: [{ method: 'Cash', amount: 330 }] }
  })
  assert.equal(again.status, 409)

  // Kitchen flow → Served = Completed
  await api('PATCH', `/orders/${o1.data._id}/kitchen`, { token: cToken, branch: lipa, body: { kitchenStatus: 'Preparing' } })
  const served = await api('PATCH', `/orders/${o1.data._id}/kitchen`, { token: cToken, branch: lipa, body: { kitchenStatus: 'Served' } })
  assert.equal(served.data.status, 'Completed')

  // Take-out na may Senior discount, bayad agad
  const o2 = await api('POST', '/orders', {
    token: cToken, branch: lipa,
    body: {
      orderType: 'Take-Out',
      items: [{ menuItem: lomi._id, quantity: 1 }],
      discount: { type: 'Senior', reference: 'SC-123' },
      payment: { method: 'Cash', tendered: 100 }
    }
  })
  assert.equal(o2.status, 201, JSON.stringify(o2.data))
  assert.equal(o2.data.orderNumber, 2)
  assert.equal(o2.data.discount.amount, 20)
  assert.equal(o2.data.total, 80)

  // Order na ivo-void (Cashier bawal, Owner pwede)
  const o3 = await api('POST', '/orders', {
    token, branch: lipa, body: { orderType: 'Take-Out', items: [{ menuItem: lomi._id, quantity: 1 }] }
  })
  assert.equal((await api('POST', `/orders/${o3.data._id}/void`, { token: cToken, branch: lipa, body: { reason: 'mali' } })).status, 403)
  assert.equal((await api('POST', `/orders/${o3.data._id}/void`, { token, branch: lipa, body: { reason: 'maling order' } })).status, 200)

  // Order sa main branch: hiwalay ang numbering at presyo (95)
  const m1 = await api('POST', '/orders', {
    token, branch: main, body: { orderType: 'Take-Out', items: [{ menuItem: lomi._id, quantity: 1 }], payment: { method: 'GCash' } }
  })
  assert.equal(m1.data.orderNumber, 1)
  assert.equal(m1.data.total, 95)

  // Expense
  const exp = await api('POST', '/expenses', {
    token: cToken, branch: lipa, body: { description: 'Gas', category: 'Gamit', amount: 50 }
  })
  assert.equal(exp.status, 201, JSON.stringify(exp.data))

  // Reports: Lipa
  const rep = await api('GET', '/reports/summary', { token, branch: lipa })
  assert.equal(rep.status, 200)
  assert.equal(rep.data.sales.orders, 2)
  assert.equal(rep.data.sales.net, 410)
  assert.equal(rep.data.voids.count, 1)
  assert.equal(rep.data.expenses.total, 50)
  assert.equal(rep.data.profit, 360)
  assert.equal(rep.data.expectedCash, 230 + 80 - 50)

  // Reports: lahat ng branch
  const all = await api('GET', '/reports/summary', { token, branch: 'all' })
  assert.equal(all.data.sales.net, 505)
  assert.equal(all.data.byBranch.length, 2)

  // Cashier bawal sa reports
  assert.equal((await api('GET', '/reports/summary', { token: cToken, branch: lipa })).status, 403)

  // Tenant isolation: ibang tenant hindi makita ang branch o order
  const other = await register({ businessName: 'Ibang Negosyo', businessType: 'burgeran' })
  const leak = await api('GET', `/orders/${o1.data._id}`, { token: other.data.token, branch: lipa })
  assert.equal(leak.status, 404)
  const leak2 = await api('GET', '/menu/items', { token: other.data.token })
  assert.ok(!leak2.data.some(i => i._id === lomi._id))
  const leakEdit = await api('PUT', `/menu/items/${lomi._id}`, { token: other.data.token, body: { price: 1 } })
  assert.equal(leakEdit.status, 404)
})

test('payFirst preset (karinderia): kailangan ang bayad sa paggawa ng order', async () => {
  const reg = await register({ businessName: 'Karinderia ni Juan', businessType: 'karinderia' })
  const { token } = reg.data
  const branch = reg.data.branches[0]._id
  const menu = await api('GET', '/menu/pos', { token, branch })
  const item = menu.data.items[0]

  const noPay = await api('POST', '/orders', { token, branch, body: { items: [{ menuItem: item._id, quantity: 1 }] } })
  assert.equal(noPay.status, 400)

  const ok = await api('POST', '/orders', {
    token, branch, body: { items: [{ menuItem: item._id, quantity: 1 }], payment: { method: 'Cash', tendered: 500 } }
  })
  assert.equal(ok.status, 201)
  // Walang kitchen sa karinderia → Completed agad
  assert.equal(ok.data.status, 'Completed')

  // Ubos na sa branch na ito
  await api('PUT', `/menu/items/${item._id}/branch`, { token, branch, body: { isAvailable: false } })
  const soldOut = await api('POST', '/orders', {
    token, branch, body: { items: [{ menuItem: item._id, quantity: 1 }], payment: { method: 'Cash' } }
  })
  assert.equal(soldOut.status, 400)
})

test('allowAddOns: drinks sa burgeran ay walang add-ons', async () => {
  const reg = await register({ businessName: 'Burger Hub', businessType: 'burgeran' })
  const { token } = reg.data
  const branch = reg.data.branches[0]._id
  const menu = await api('GET', '/menu/pos', { token, branch })
  const drink = menu.data.items.find(i => i.name === 'Softdrinks')
  const burger = menu.data.items.find(i => i.name === 'Cheeseburger')
  const cheese = menu.data.addOns.find(a => a.name === 'Extra Cheese')
  assert.equal(drink.allowAddOns, false)
  assert.equal(burger.allowAddOns, true)

  const bad = await api('POST', '/orders', {
    token, branch, body: { items: [{ menuItem: drink._id, quantity: 1, addOns: [cheese._id] }], payment: { method: 'Cash' } }
  })
  assert.equal(bad.status, 400)
  const ok = await api('POST', '/orders', {
    token, branch, body: { items: [{ menuItem: burger._id, quantity: 1, addOns: [cheese._id] }], payment: { method: 'Cash' } }
  })
  assert.equal(ok.status, 201)
  assert.equal(ok.data.total, 84)
})

test('inventory: recipe deduction, servings, void restore, transfer, food cost', async () => {
  const reg = await register({ businessName: 'Inv Lomihan', businessType: 'lomihan' })
  const { token } = reg.data
  const main = reg.data.branches[0]._id
  assert.ok(reg.data.seeded.inventoryItems > 0)

  const b2 = await addBranch(token, { name: 'Branch 2' })
  const second = b2.data._id

  const inv = await api('GET', '/inventory/items', { token, branch: main })
  assert.equal(inv.status, 200)
  const noodles = inv.data.find(i => i.name === 'Lomi Noodles')
  const itlog = inv.data.find(i => i.name === 'Itlog')
  assert.ok(noodles.usedIn.includes('Special Lomi'))
  assert.equal(noodles.quantity, 0)

  // Stock In + gastos
  const sin = await api('POST', '/inventory/movements', {
    token, branch: main,
    body: { item: noodles._id, type: 'Stock In', quantity: 10, unitCost: 100, recordExpense: true, expenseCategory: 'Sangkap' }
  })
  assert.equal(sin.status, 201, JSON.stringify(sin.data))
  assert.equal(sin.data.balanceAfter, 10)
  const exps = await api('GET', '/expenses', { token, branch: main })
  assert.equal(exps.data[0].amount, 1000)
  await api('POST', '/inventory/movements', { token, branch: main, body: { item: itlog._id, type: 'Stock In', quantity: 30 } })

  // Order: 2 Special Lomi + Extra Itlog
  const menu = await api('GET', '/menu/pos', { token, branch: main })
  const lomi = menu.data.items.find(i => i.name === 'Special Lomi')
  const extraItlog = menu.data.addOns.find(a => a.name === 'Extra Itlog')
  const o = await api('POST', '/orders', {
    token, branch: main,
    body: { orderType: 'Take-Out', items: [{ menuItem: lomi._id, quantity: 2, addOns: [extraItlog._id] }] }
  })
  assert.equal(o.status, 201, JSON.stringify(o.data))

  let after = (await api('GET', '/inventory/items', { token, branch: main })).data
  assert.equal(after.find(i => i.name === 'Lomi Noodles').quantity, 9.7) // 10 - 0.15×2
  assert.equal(after.find(i => i.name === 'Itlog').quantity, 26)        // 30 - (1+1)×2
  // Walang stock in ang Kikiam → negative (hindi hinarangan by default)
  assert.equal(after.find(i => i.name === 'Kikiam').quantity, -6)
  assert.equal(after.find(i => i.name === 'Kikiam').status, 'Negative')

  // Food cost: 0.3 kg × 100 + 4 itlog × 9 + kikiam 6 × 2.5 + atay 0.06 × 200
  await api('POST', `/orders/${o.data._id}/pay`, { token, branch: main, body: { payments: [{ method: 'Cash', amount: o.data.total }] } })
  const rep = await api('GET', '/reports/summary', { token, branch: main })
  assert.equal(rep.data.foodCost, 30 + 36 + 15 + 12)
  assert.equal(rep.data.grossProfit, o.data.total - 93)

  // Void → ibinabalik
  await api('POST', `/orders/${o.data._id}/void`, { token, branch: main, body: { reason: 'test void' } })
  after = (await api('GET', '/inventory/items', { token, branch: main })).data
  assert.equal(after.find(i => i.name === 'Lomi Noodles').quantity, 10)
  assert.equal(after.find(i => i.name === 'Kikiam').quantity, 0)
  const rep2 = await api('GET', '/reports/summary', { token, branch: main })
  assert.equal(rep2.data.foodCost, 0)

  // Hiwalay ang stock ng ibang branch
  const other = (await api('GET', '/inventory/items', { token, branch: second })).data
  assert.equal(other.find(i => i.name === 'Lomi Noodles').quantity, 0)

  // Transfer 3 kg papuntang Branch 2
  const tr = await api('POST', '/inventory/transfer', { token, branch: main, body: { item: noodles._id, toBranch: second, quantity: 3 } })
  assert.equal(tr.status, 201, JSON.stringify(tr.data))
  assert.equal(tr.data.out.balanceAfter, 7)
  assert.equal(tr.data.in.balanceAfter, 3)
  // Hindi pwedeng mag-transfer nang higit sa meron
  const tooMuch = await api('POST', '/inventory/transfer', { token, branch: main, body: { item: noodles._id, toBranch: second, quantity: 100 } })
  assert.equal(tooMuch.status, 400)

  // Physical count
  const cnt = await api('POST', '/inventory/movements', { token, branch: main, body: { item: noodles._id, type: 'Count', quantity: 6.5 } })
  assert.equal(cnt.data.type, 'Adjustment')
  assert.equal(cnt.data.balanceAfter, 6.5)

  // Harangin kapag kulang (setting)
  await api('PUT', '/tenant', { token, body: { settings: { blockOnLowIngredients: true } } })
  const blocked = await api('POST', '/orders', {
    token, branch: main, body: { orderType: 'Take-Out', items: [{ menuItem: lomi._id, quantity: 1 }] }
  })
  assert.equal(blocked.status, 400)
  assert.match(blocked.data.message, /Kikiam/)

  // History
  const mv = await api('GET', `/inventory/movements?item=${noodles._id}`, { token, branch: main })
  assert.deepEqual(mv.data.map(m => m.type), ['Adjustment', 'Transfer Out', 'Void', 'Sale', 'Stock In'])
})

test('menu stock (servings): karinderia ulam', async () => {
  const reg = await register({ businessName: 'Servings Karinderia', businessType: 'karinderia' })
  const { token } = reg.data
  const branch = reg.data.branches[0]._id
  const menu = await api('GET', '/menu/pos', { token, branch })
  const adobo = menu.data.items.find(i => i.name === 'Adobo')
  assert.equal(adobo.stock, null) // walang bilang = walang limit
  assert.equal(adobo.available, true)

  // Bilang: 3 servings
  await api('PUT', `/menu/items/${adobo._id}/branch`, { token, branch, body: { stock: 3 } })
  const pay = { method: 'Cash' }
  const o1 = await api('POST', '/orders', { token, branch, body: { items: [{ menuItem: adobo._id, quantity: 2 }], payment: pay } })
  assert.equal(o1.status, 201)
  const tooMany = await api('POST', '/orders', { token, branch, body: { items: [{ menuItem: adobo._id, quantity: 2 }], payment: pay } })
  assert.equal(tooMany.status, 400)
  assert.match(tooMany.data.message, /1 na lang/)

  const o2 = await api('POST', '/orders', { token, branch, body: { items: [{ menuItem: adobo._id, quantity: 1 }], payment: pay } })
  assert.equal(o2.status, 201)
  let m = await api('GET', '/menu/pos', { token, branch })
  assert.equal(m.data.items.find(i => i.name === 'Adobo').available, false) // Ubos na

  // Void → bumalik ang 1
  await api('POST', `/orders/${o2.data._id}/void`, { token, branch, body: { reason: 'test void' } })
  m = await api('GET', '/menu/pos', { token, branch })
  const a = m.data.items.find(i => i.name === 'Adobo')
  assert.equal(a.stock, 1)
  assert.equal(a.available, true)
})

test('cash ledger: open, sales, refund, gastos, cash in/out, exchange, close, blind count', async () => {
  const reg = await register({ businessName: 'Cash Kainan', businessType: 'kainan' })
  const { token } = reg.data
  const branch = reg.data.branches[0]._id
  await api('POST', '/users', { token, body: { username: 'kahera', password: 'secret123', role: 'Cashier', branches: [branch] } })
  const cTok = (await api('POST', '/auth/login', { body: { store: 'cash-kainan', username: 'kahera', password: 'secret123' } })).data.token

  // Bago buksan
  let l = await api('GET', '/cash/ledger', { token: cTok, branch })
  assert.equal(l.status, 200)
  assert.equal(l.data.session, null)
  assert.equal((await api('POST', '/cash/close', { token: cTok, branch, body: { countedCash: 0 } })).status, 400)

  assert.equal((await api('POST', '/cash/open', { token: cTok, branch, body: { openingCash: 1000 } })).status, 201)
  assert.equal((await api('POST', '/cash/open', { token: cTok, branch, body: { openingCash: 1000 } })).status, 409)
  // Cashier: bawal ang ibang petsa
  assert.equal((await api('GET', '/cash/ledger?date=2020-01-01', { token: cTok, branch })).status, 400)

  const menu = await api('GET', '/menu/pos', { token, branch })
  const item = menu.data.items.find(i => i.name === 'Adobong Manok') // 85
  const order = (pay) => api('POST', '/orders', {
    token: cTok, branch, body: { orderType: 'Take-Out', items: [{ menuItem: item._id, quantity: 2 }], payments: pay }
  })
  await order([{ method: 'Cash', amount: 170, tendered: 200 }])                 // cash 170
  await order([{ method: 'Cash', amount: 70 }, { method: 'GCash', amount: 100 }]) // cash 70, gcash 100
  const toVoid = await order([{ method: 'Cash', amount: 170 }])                 // cash 170 → refund
  await api('POST', `/orders/${toVoid.data._id}/void`, { token, branch, body: { reason: 'mali ang order' } })

  await api('POST', '/expenses', { token: cTok, branch, body: { description: 'Yelo', category: 'Gamit', amount: 50 } })
  await api('POST', '/expenses', { token, branch, body: { description: 'Gas', category: 'Gamit', amount: 900, paidFrom: 'Owner' } })
  assert.equal((await api('POST', '/cash/movements', { token: cTok, branch, body: { type: 'Cash In', amount: 500, reason: 'Panukli galing owner' } })).status, 201)
  await api('POST', '/cash/movements', { token: cTok, branch, body: { type: 'Payout', amount: 60, reason: 'Bayad sa rider' } })
  assert.equal((await api('POST', '/cash/movements', { token: cTok, branch, body: { type: 'Cash Out', amount: 10, reason: '' } })).status, 400)
  const ex = await api('POST', '/cash/exchange', { token: cTok, branch, body: { method: 'GCash', direction: 'CashToWallet', amount: 200, reason: 'Empleyado nag-cash out' } })
  assert.equal(ex.status, 201)

  l = await api('GET', '/cash/ledger', { token, branch })
  const s = l.data.summary
  assert.equal(s.opening, 1000)
  assert.equal(s.cashSales, 170 + 70 + 170)
  assert.equal(s.refunds, 170)
  assert.equal(s.expenses, 50)        // Owner-paid ay hindi kasama
  assert.equal(s.cashIn, 500)
  assert.equal(s.cashOut, 60 + 200)
  const expected = 1000 + 410 - 170 - 50 + 500 - 260
  assert.equal(s.expected, expected)
  const gcash = l.data.wallets.find(w => w.method === 'GCash')
  assert.equal(gcash.net, 100 + 200)

  // Blind count para sa Cashier
  await api('PUT', '/tenant', { token, body: { settings: { blindCashCount: true } } })
  const blind = await api('GET', '/cash/ledger', { token: cTok, branch })
  assert.equal(blind.data.blind, true)
  assert.equal(blind.data.summary.expected, undefined)

  // Bilang nang hindi nagsasara
  const count = (t, body) => api('POST', '/cash/count', { token: t, branch, body })
  const b1 = await count(cTok, { countedCash: 1400 })
  assert.equal(b1.status, 201)
  assert.deepEqual(b1.data, { countedCash: 1400 }) // blind: walang resulta
  const bl = (await api('GET', '/cash/ledger', { token: cTok, branch })).data.session.counts[0]
  assert.equal(bl.countedCash, 1400)
  assert.equal(bl.expectedCash ?? bl.variance, undefined)
  const bo = await api('PUT', '/cash/opening', { token: cTok, branch, body: { openingCash: 1000 } })
  assert.equal(bo.data.counts[0].variance, undefined)
  const noNote = await count(token, { countedCash: 1400 })
  assert.equal(noNote.status, 400)
  assert.match(noNote.data.message, /Kulang ng ₱30/)
  assert.equal((await count(token, { countedCash: -5 })).status, 400)
  assert.equal((await count(token, {})).status, 400)
  assert.equal((await count(token, { denominations: { 1000: 1, 200: 2, 20: 1, 10: 1 } })).data.variance, 0)
  const cs = (await api('GET', '/cash/ledger', { token, branch })).data.session
  assert.equal(cs.status, 'Open')
  assert.deepEqual(cs.counts.map(c => [c.countedCash, c.variance]), [[1400, -30], [1430, 0]])
  assert.ok(cs.counts[0].countedBy.username)
  assert.equal((await api('POST', '/cash/close', { token, branch, body: { countedCash: 1400 } })).status, 400)

  // Pagsasara kada denomination: kulang ng 20
  const counted = expected - 20 // 1430
  const close = await api('POST', '/cash/close', {
    token: cTok, branch, body: { denominations: { 1000: 1, 200: 2, 10: 1 } }
  })
  assert.equal(close.status, 200, JSON.stringify(close.data))
  assert.equal(close.data.closing.countedCash, counted)
  assert.equal(close.data.closing.variance, -20)

  // Blind: pagkasara ang paliwanag, isang beses lang
  const note = remarks => api('POST', '/cash/closing-note', { token: cTok, branch, body: { remarks } })
  assert.equal((await note('')).status, 400)
  assert.equal((await note('Mali ang sukli')).status, 200)
  assert.equal((await note('Iba na')).status, 409)
  assert.equal((await count(cTok, { countedCash: 1 })).status, 409)

  // Sarado: bawal ang galaw; Cashier makikita na ang resulta
  assert.equal((await api('POST', '/cash/movements', { token: cTok, branch, body: { type: 'Cash In', amount: 5, reason: 'test test' } })).status, 400)
  const after = await api('GET', '/cash/ledger', { token: cTok, branch })
  assert.equal(after.data.blind, undefined)
  assert.equal(after.data.summary.expected, expected)

  // Benta pagkatapos isara → changedSinceClose
  await order([{ method: 'Cash', amount: 170 }])
  const changed = await api('GET', '/cash/ledger', { token, branch })
  assert.equal(changed.data.changedSinceClose, true)
  assert.equal(changed.data.currentVariance, -190)

  // Reports: variance
  const rep = await api('GET', '/reports/summary', { token, branch })
  assert.equal(rep.data.cash.variance, -20)
  assert.equal(rep.data.cash.shortDays, 1)

  // Reopen (admin lang), tapos burahin ang exchange (parehong leg)
  assert.equal((await api('POST', '/cash/reopen', { token: cTok, branch, body: {} })).status, 403)
  assert.equal((await api('POST', '/cash/reopen', { token, branch, body: {} })).status, 200)
  const exId = ex.data[0]._id
  assert.equal((await api('DELETE', `/cash/movements/${exId}`, { token, branch })).status, 200)
  const l2 = await api('GET', '/cash/ledger', { token, branch })
  assert.equal(l2.data.summary.cashOut, 60)
  assert.equal(l2.data.wallets.find(w => w.method === 'GCash').net, 100)
})

test('employees at attendance: kada branch, cashier today lang, reliever, summary', async () => {
  const reg = await register({ businessName: 'Attendance Kainan', businessType: 'kainan' })
  const { token } = reg.data
  const main = reg.data.branches[0]._id
  const b2 = (await addBranch(token, { name: 'Branch Dos' })).data._id
  await api('POST', '/users', { token, body: { username: 'kahera', password: 'secret123', role: 'Cashier', branches: [main] } })
  await api('POST', '/users', { token, body: { username: 'mgr2', password: 'secret123', role: 'Manager', branches: [b2] } })
  const login = u => api('POST', '/auth/login', { body: { store: 'attendance-kainan', username: u, password: 'secret123' } }).then(r => r.data.token)
  const cTok = await login('kahera')
  const m2Tok = await login('mgr2')

  const mk = (body, t = token) => api('POST', '/employees', { token: t, body })
  const ana = (await mk({ name: 'Ana', position: 'Cook', branch: main, dailyRate: 600 })).data
  const ben = (await mk({ name: 'Ben', position: 'Server', branch: main, dailyRate: 500 })).data
  const cora = (await mk({ name: 'Cora', branch: b2, dailyRate: 550 })).data
  assert.equal((await mk({ name: '', branch: main })).status, 400)
  // Manager ng b2: bawal gumawa sa main; Cashier: bawal sa employees
  assert.equal((await mk({ name: 'X', branch: main }, m2Tok)).status, 403)
  assert.equal((await api('GET', '/employees', { token: cTok, branch: main })).status, 403)
  const m2List = await api('GET', '/employees', { token: m2Tok, branch: 'all' })
  assert.deepEqual(m2List.data.map(e => e.name), ['Cora'])

  // Cashier: ngayong araw lang
  let sheet = await api('GET', '/attendance', { token: cTok, branch: main })
  assert.equal(sheet.status, 200)
  assert.deepEqual(sheet.data.rows.map(r => r.employee.name), ['Ana', 'Ben'])
  assert.equal(sheet.data.rows[0].employee.dailyRate, undefined) // hindi nakikita ng cashier
  assert.equal((await api('GET', '/attendance?date=2020-01-01', { token: cTok, branch: main })).status, 400)

  const save = await api('PUT', '/attendance', { token: cTok, branch: main, body: { entries: [
    { employee: ana._id, status: 'OT', otHours: 3 },
    { employee: ben._id, status: 'Half Day', remarks: 'umuwi nang maaga' }
  ] } })
  assert.equal(save.status, 200)
  assert.equal(save.data.saved, 2)
  assert.equal((await api('PUT', '/attendance', { token: cTok, branch: main, body: { entries: [{ employee: ana._id, status: 'Lasing' }] } })).status, 400)

  // Reliever: si Cora (b2) pumasok sa main
  await api('PUT', '/attendance', { token, branch: main, body: { entries: [{ employee: cora._id, status: 'Present' }] } })
  sheet = await api('GET', '/attendance', { token, branch: main })
  const coraRow = sheet.data.rows.find(r => r.employee.name === 'Cora')
  assert.equal(coraRow.reliever, true)
  assert.equal(coraRow.record.status, 'Present')
  // Sa b2, nakikitang naitala na sa ibang branch at hindi pwedeng i-overwrite
  const sheet2 = await api('GET', '/attendance', { token: m2Tok, branch: b2 })
  assert.equal(sheet2.data.rows.find(r => r.employee.name === 'Cora').elsewhere, true)
  assert.equal((await api('PUT', '/attendance', { token: m2Tok, branch: b2, body: { entries: [{ employee: cora._id, status: 'Absent' }] } })).status, 400)

  // Admin: nakaraang araw
  const yesterday = new Date(Date.now() - 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
  await api('PUT', '/attendance', { token, branch: main, body: { date: yesterday, entries: [
    { employee: ana._id, status: 'Present' }, { employee: ben._id, status: 'Absent' }
  ] } })

  const sum = await api('GET', `/attendance/summary?from=${yesterday}`, { token, branch: main })
  assert.equal(sum.status, 200)
  const byName = Object.fromEntries(sum.data.rows.map(r => [r.employee.name, r]))
  assert.equal(byName.Ana.payDays, 2)
  assert.equal(byName.Ana.otHours, 3)
  assert.equal(byName.Ana.estimatedPay, 1200)
  assert.equal(byName.Ben.payDays, 0.5)
  assert.equal(byName.Ben.counts.Absent, 1)
  assert.equal(byName.Cora.estimatedPay, 550) // reliever, pumasok sa main
  assert.equal(sum.data.totals.estimatedPay, 1200 + 250 + 550)
  assert.equal((await api('GET', '/attendance/summary', { token: cTok, branch: main })).status, 403)

  // Burahin ang record (status null); bawal burahin ang empleyadong may attendance
  const del = await api('PUT', '/attendance', { token, branch: main, body: { entries: [{ employee: ben._id, status: null }] } })
  assert.equal(del.data.removed, 1)
  assert.equal((await api('DELETE', `/employees/${ana._id}`, { token })).status, 400)
  const temp = (await mk({ name: 'Temp', branch: main })).data
  assert.equal((await api('DELETE', `/employees/${temp._id}`, { token })).status, 200)

  // Deactivate: wala na sa sheet ng susunod na araw
  await api('PUT', `/employees/${ben._id}`, { token, body: { isActive: false } })
  sheet = await api('GET', '/attendance', { token, branch: main })
  assert.ok(!sheet.data.rows.some(r => r.employee.name === 'Ben'))
})

test('order edit at audit: dagdag-bayad, refund, servings, sangkap, delete, cashier limits', async () => {
  const reg = await register({ businessName: 'Edit Kainan', businessType: 'karinderia' })
  const { token } = reg.data
  const branch = reg.data.branches[0]._id
  await api('POST', '/users', { token, body: { username: 'kahera', password: 'secret123', role: 'Cashier', branches: [branch] } })
  const cTok = (await api('POST', '/auth/login', { body: { store: 'edit-kainan', username: 'kahera', password: 'secret123' } })).data.token

  const menu = await api('GET', '/menu/pos', { token, branch })
  const adobo = menu.data.items.find(i => i.name.includes('Adobo'))
  const rice = menu.data.items.find(i => i.name === 'Rice')
  assert.ok(adobo && rice)
  const A = adobo.prices['Take-Out']
  const R = rice.prices['Take-Out']
  // Servings: 10 Adobo
  await api('PUT', `/menu/items/${adobo._id}/branch`, { token, branch, body: { stock: 10 } })
  await api('POST', '/cash/open', { token, branch, body: { openingCash: 0 } })

  const paidOrder = await api('POST', '/orders', {
    token: cTok, branch,
    body: { orderType: 'Take-Out', items: [{ menuItem: adobo._id, quantity: 2 }], payments: [{ method: 'Cash', amount: A * 2 }] }
  })
  assert.equal(paidOrder.status, 201, JSON.stringify(paidOrder.data))
  const o = paidOrder.data
  const lineId = o.items[0]._id
  const stockOf = async () => (await api('GET', '/menu/pos', { token, branch })).data.items.find(i => i._id === adobo._id).stock
  assert.equal(await stockOf(), 8)

  // Cashier: bawal i-edit ang bayad na
  assert.equal((await api('POST', `/orders/${o._id}/edit-preview`, { token: cTok, branch, body: { items: [{ lineId, menuItem: adobo._id, quantity: 1 }] } })).status, 403)

  // Preview: dagdag 1 Adobo + 1 kanin
  const items1 = [{ lineId, menuItem: adobo._id, quantity: 3 }, { menuItem: rice._id, quantity: 1 }]
  const pv = await api('POST', `/orders/${o._id}/edit-preview`, { token, branch, body: { items: items1 } })
  assert.equal(pv.status, 200)
  const diff1 = A + R
  assert.equal(pv.data.difference, diff1)
  assert.match(pv.data.changes, /\+1 .*Adobo/)

  // Kailangan ng dahilan at tamang bayad
  assert.equal((await api('POST', `/orders/${o._id}/edit`, { token, branch, body: { items: items1 } })).status, 400)
  assert.equal((await api('POST', `/orders/${o._id}/edit`, { token, branch, body: { items: items1, reason: 'dagdag order', payments: [{ method: 'Cash', amount: 1 }] } })).status, 400)
  const e1 = await api('POST', `/orders/${o._id}/edit`, {
    token, branch, body: { items: items1, reason: 'dagdag order', payments: [{ method: 'Cash', amount: diff1, tendered: 500 }] }
  })
  assert.equal(e1.status, 200, JSON.stringify(e1.data))
  assert.equal(e1.data.total, A * 3 + R)
  assert.equal(e1.data.amountPaid, e1.data.total)
  assert.equal(e1.data.edits.length, 1)
  assert.equal(await stockOf(), 7)

  // Bawasan: 1 Adobo na lang, walang kanin → refund sa GCash
  const line2 = e1.data.items.find(i => i.menuItem === adobo._id || i.menuItem?._id === adobo._id)
  const e2 = await api('POST', `/orders/${o._id}/edit`, {
    token, branch, body: { items: [{ lineId: line2._id, menuItem: adobo._id, quantity: 1 }], reason: 'nagbago isip', refundMethod: 'GCash' }
  })
  assert.equal(e2.status, 200, JSON.stringify(e2.data))
  assert.equal(e2.data.total, A)
  assert.equal(e2.data.refunds.length, 1)
  assert.equal(e2.data.refunds[0].amount, A * 2 + R)
  assert.equal(await stockOf(), 9)

  // Walang binago
  assert.equal((await api('POST', `/orders/${o._id}/edit`, { token, branch, body: { items: [{ lineId: line2._id, menuItem: adobo._id, quantity: 1 }], reason: 'wala lang' } })).status, 400)

  // Kaha: cash 2 Adobo + dagdag; GCash refund
  const ledger = await api('GET', '/cash/ledger', { token, branch })
  assert.equal(ledger.data.summary.cashSales, A * 2 + diff1)
  const gcash = ledger.data.wallets.find(w => w.method === 'GCash')
  assert.equal(gcash.refunds, A * 2 + R)

  // Reports: net sales = bagong total; byPayment net
  const rep = await api('GET', '/reports/summary', { token, branch })
  assert.equal(rep.data.sales.net, A)
  const pay = Object.fromEntries(rep.data.byPayment.map(p => [p.method, p.amount]))
  assert.equal(round(pay.Cash + (pay.GCash || 0)), A)
  assert.equal(rep.data.edited.count, 1)

  // Void pagkatapos ng refund: net lang ang ibinabalik
  await api('POST', `/orders/${o._id}/void`, { token, branch, body: { reason: 'test void' } })
  const l2 = await api('GET', '/cash/ledger', { token, branch })
  const voidRefunds = l2.data.timeline.filter(t => t.kind === 'Refund' && t.label.startsWith('Void'))
  assert.equal(voidRefunds.reduce((s, t) => s + (t.method === 'Cash' ? t.amount : -t.amount), 0), A)
  assert.equal(await stockOf(), 10)

  // Cashier: pwedeng i-edit ang hindi pa bayad niya ngayon
  await api('PUT', '/tenant', { token, body: { settings: { payFirst: false } } })
  const open = await api('POST', '/orders', { token: cTok, branch, body: { orderType: 'Dine-In', items: [{ menuItem: adobo._id, quantity: 1 }] } })
  const ce = await api('POST', `/orders/${open.data._id}/edit`, {
    token: cTok, branch, body: { items: [{ lineId: open.data.items[0]._id, menuItem: adobo._id, quantity: 2 }], reason: 'dagdag isa' }
  })
  assert.equal(ce.status, 200, JSON.stringify(ce.data))
  assert.equal(ce.data.paymentStatus, 'Unpaid')
  assert.equal(await stockOf(), 8)

  // Delete unpaid: cashier bawal, admin ok (ibinabalik ang servings)
  assert.equal((await api('DELETE', `/orders/${open.data._id}`, { token: cTok, branch, body: { reason: 'mali' } })).status, 403)
  assert.equal((await api('DELETE', `/orders/${open.data._id}`, { token, branch, body: {} })).status, 400)
  assert.equal((await api('DELETE', `/orders/${open.data._id}`, { token, branch, body: { reason: 'maling punch' } })).status, 200)
  assert.equal(await stockOf(), 10)

  // Sangkap: net consumption ng binurang order ay 0
  const inv = await api('GET', '/inventory/items', { token, branch })
  for (const i of inv.data) assert.ok(Math.abs(i.quantity) < 1e-9, `${i.name} ${i.quantity}`)

  // Audit
  const au = await api('GET', '/audit', { token, branch })
  assert.equal(au.status, 200)
  const acts = au.data.logs.map(l => l.action)
  assert.equal(acts.filter(a => a === 'order.edit').length, 3)
  assert.ok(acts.includes('order.void'))
  assert.ok(acts.includes('order.delete'))
  assert.equal((await api('GET', '/audit', { token: cTok, branch })).status, 403)
  const hist = await api('GET', `/audit/orders/${o._id}`, { token, branch })
  assert.equal(hist.data.order.edits.length, 2)
})

const round = n => Math.round(n * 100) / 100

test('offline sync: idempotent clientId, petsa ng benta, ubos na item, servings, payFirst', async () => {
  const reg = await register({ businessName: 'Offline Kainan', businessType: 'karinderia' })
  const { token } = reg.data
  const branch = reg.data.branches[0]._id
  const menu = await api('GET', '/menu/pos', { token, branch })
  const adobo = menu.data.items.find(i => i.name === 'Adobo')
  const A = adobo.prices['Take-Out']
  await api('PUT', `/menu/items/${adobo._id}/branch`, { token, branch, body: { stock: 1 } })

  const yesterday = new Date(Date.now() - 24 * 3600000)
  const yKey = yesterday.toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
  const body = {
    clientId: 'dev1-abcdef123456',
    offlineCreatedAt: yesterday.toISOString(),
    orderType: 'Take-Out',
    items: [{ menuItem: adobo._id, quantity: 3 }],
    payments: [{ method: 'Cash', amount: A * 3 }]
  }
  // Sabay na dalawang sync ng parehong order
  const [r1, r2] = await Promise.all([api('POST', '/orders', { token, branch, body }), api('POST', '/orders', { token, branch, body })])
  assert.deepEqual([r1.status, r2.status].sort(), [200, 201], JSON.stringify([r1.data, r2.data]))
  assert.equal(r1.data._id, r2.data._id)
  const r3 = await api('POST', '/orders', { token, branch, body })
  assert.equal(r3.status, 200)
  assert.equal(r3.data.duplicate, true)

  const o = r1.data
  assert.equal(o.businessDate, yKey)
  assert.equal(new Date(o.createdAt).getTime(), yesterday.getTime())
  assert.equal(o.kitchenStatus, 'Served')
  assert.equal(o.payments[0].businessDate, yKey)
  assert.equal(o.status, 'Completed')

  // Servings: 1 lang pero 3 ang naibenta offline → 0, hindi negative
  const after = await api('GET', '/menu/pos', { token, branch })
  assert.equal(after.data.items.find(i => i._id === adobo._id).stock, 0)

  // Online: ubos na → harang; offline: tuloy (naibenta na)
  assert.equal((await api('POST', '/orders', { token, branch, body: { orderType: 'Take-Out', items: [{ menuItem: adobo._id, quantity: 1 }], payments: [{ method: 'Cash', amount: A }] } })).status, 400)
  const off2 = await api('POST', '/orders', { token, branch, body: { ...body, clientId: 'dev1-second-000001', offlineCreatedAt: new Date(Date.now() - 60000).toISOString(), items: [{ menuItem: adobo._id, quantity: 1 }], payments: [{ method: 'Cash', amount: A }] } })
  assert.equal(off2.status, 201, JSON.stringify(off2.data))
  assert.ok(Date.now() - new Date(off2.data.createdAt).getTime() < 5 * 60000)

  // payFirst (karinderia): offline na hindi bayad ay pwede
  const unpaid = await api('POST', '/orders', { token, branch, body: { clientId: 'dev1-unpaid-00001', offlineCreatedAt: new Date().toISOString(), orderType: 'Take-Out', items: [{ menuItem: adobo._id, quantity: 1 }] } })
  assert.equal(unpaid.status, 201, JSON.stringify(unpaid.data))
  assert.equal(unpaid.data.paymentStatus, 'Unpaid')

  // Hindi tugmang bayad (nagbago ang presyo): may code para sa client
  const mm = await api('POST', '/orders', { token, branch, body: { clientId: 'dev1-mismatch-0001', offlineCreatedAt: new Date().toISOString(), orderType: 'Take-Out', items: [{ menuItem: adobo._id, quantity: 1 }], payments: [{ method: 'Cash', amount: 1 }] } })
  assert.equal(mm.status, 400)
  assert.equal(mm.data.details.code, 'PAYMENT_MISMATCH')
  assert.equal(mm.data.details.total, A)

  // Masyadong luma (lampas 3 araw): ngayong araw na lang
  const old = await api('POST', '/orders', { token, branch, body: { ...body, clientId: 'dev1-old-0000001', offlineCreatedAt: new Date(Date.now() - 5 * 86400000).toISOString(), items: [{ menuItem: adobo._id, quantity: 1 }], payments: [{ method: 'Cash', amount: A }] } })
  assert.equal(old.data.businessDate, new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' }))

  assert.equal((await api('POST', '/orders', { token, branch, body: { ...body, clientId: 'x' } })).status, 400)

  // Kaha kahapon: kasama ang offline na benta
  const ledger = await api('GET', `/cash/ledger?date=${yKey}`, { token, branch })
  assert.equal(ledger.data.summary.cashSales, A * 3)
})

test('historical import: kada branch, skip live days, dryRun, reports merge', async () => {
  const reg = await register({ businessName: 'History Kainan', businessType: 'kainan' })
  const { token } = reg.data
  const branch = reg.data.branches[0]._id
  const b2 = (await addBranch(token, { name: 'Branch Dos' })).data._id
  await api('POST', '/users', { token, body: { username: 'mgr', password: 'secret123', role: 'Manager', allBranches: true } })
  const mTok = (await api('POST', '/auth/login', { body: { store: 'history-kainan', username: 'mgr', password: 'secret123' } })).data.token
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })

  // Live na benta ngayon sa main
  const menu = await api('GET', '/menu/pos', { token, branch })
  const item = menu.data.items[0]
  await api('POST', '/orders', { token, branch, body: { orderType: 'Take-Out', items: [{ menuItem: item._id, quantity: 1 }], payments: [{ method: 'Cash', amount: item.prices['Take-Out'] }] } })

  const days = [
    { date: '2026-01-05', sales: '₱12,500.50', orders: 80, discounts: 100, byOrderType: [{ orderType: 'Dine-In', sales: 8000, orders: 50 }, { orderType: 'Take-Out', sales: 4500.5, orders: 30 }] },
    { date: '2026-01-05', expenses: [{ category: 'Sangkap', description: 'Bigas', amount: 1500 }, { category: 'Upa', amount: '5,000' }] },
    { date: '2026-01-05', items: [{ name: 'Lugaw', quantity: 40, sales: 2000 }, { name: 'lugaw', quantity: 10, sales: 500 }] },
    { date: '2026-01-06', sales: 9000, orders: 60 },
    { date: today, sales: 99999, orders: 1 } // may live → skip
  ]
  // Bawal sa Manager
  assert.equal((await api('POST', '/history/import', { token: mTok, branch, body: { days } })).status, 403)
  // Validation
  assert.equal((await api('POST', '/history/import', { token, branch, body: { days: [{ date: '05/01/2026', sales: 1 }] } })).status, 400)
  assert.equal((await api('POST', '/history/import', { token, branch, body: { days: [{ date: '2026-01-07', sales: -5 }] } })).status, 400)
  assert.equal((await api('POST', '/history/import', { token, branch, body: { days: [{ date: '2099-01-01', sales: 5 }] } })).status, 400)

  const dry = await api('POST', '/history/import', { token, branch, body: { days, dryRun: true } })
  assert.equal(dry.status, 200, JSON.stringify(dry.data))
  assert.equal(dry.data.days, 2)
  assert.deepEqual(dry.data.skipped, [today])
  assert.equal(dry.data.sales, 21500.5)
  assert.equal(dry.data.expenses, 6500)
  assert.equal((await api('GET', '/history', { token, branch })).data.length, 0) // dryRun walang sinave

  const imp = await api('POST', '/history/import', { token, branch, body: { days, source: 'lumang-excel.csv' } })
  assert.equal(imp.data.newDays, 2)
  const list = await api('GET', '/history', { token, branch })
  assert.equal(list.data.length, 2)
  const jan5 = list.data.find(d => d.date === '2026-01-05')
  assert.equal(jan5.expenses, 6500)
  assert.equal(jan5.itemCount, 1) // pinagsama ang "Lugaw" at "lugaw"

  // Re-import ng items lang: hindi nabubura ang sales/expenses
  const again = await api('POST', '/history/import', { token, branch, body: { days: [{ date: '2026-01-05', items: [{ name: 'Goto', quantity: 5, sales: 400 }] }] } })
  assert.equal(again.data.replacedDays, 1)

  // Reports
  const rep = await api('GET', '/reports/summary?from=2026-01-01&to=2026-01-31', { token, branch })
  assert.equal(rep.data.sales.net, 21500.5)
  assert.equal(rep.data.sales.orders, 140)
  assert.equal(rep.data.expenses.total, 6500)
  assert.equal(rep.data.expectedCash, 0) // hindi kasama sa kaha
  assert.equal(rep.data.historical.days, 2)
  assert.equal(rep.data.topItems[0].name, 'Goto')
  assert.equal(rep.data.byOrderType.find(o => o.orderType === 'Dine-In').net, 8000)
  assert.equal(rep.data.days.find(d => d.date === '2026-01-06').net, 9000)

  // Ibang branch: hiwalay
  const repB2 = await api('GET', '/reports/summary?from=2026-01-01&to=2026-01-31', { token, branch: b2 })
  assert.equal(repB2.data.sales.net, 0)
  const all = await api('GET', '/reports/summary?from=2026-01-01&to=2026-01-31', { token, branch: 'all' })
  assert.equal(all.data.byBranch.find(b => b.name === 'Main Branch' || String(b.branchId) === branch).net, 21500.5)

  // Kapag nagkaroon ng live na gastos sa petsang iyon: hindi na isasama ang historical
  await api('POST', '/expenses', { token, branch, body: { description: 'Gas', category: 'Gamit', amount: 300, date: '2026-01-06' } })
  const rep2 = await api('GET', '/reports/summary?from=2026-01-06&to=2026-01-06', { token, branch })
  assert.equal(rep2.data.sales.net, 0)
  assert.equal(rep2.data.historical.days, 0)
  const list2 = await api('GET', '/history', { token, branch })
  assert.equal(list2.data.find(d => d.date === '2026-01-06').overridden, true)

  // Burahin
  const del = await api('DELETE', '/history', { token, branch, body: { from: '2026-01-01', to: '2026-01-31' } })
  assert.equal(del.data.deleted, 2)
})

test('onboarding: estado kada user, counts kada branch, validation', async () => {
  const reg = await register({ businessName: 'Onboard Kainan', businessType: 'kainan' })
  const { token } = reg.data
  const main = reg.data.branches[0]._id
  assert.deepEqual(reg.data.user.onboarding, { done: false, steps: [] })

  let st = await api('GET', '/onboarding', { token, branch: main })
  assert.equal(st.status, 200)
  assert.equal(st.data.counts.staff, 0)
  assert.ok(st.data.counts.menuItems > 0)
  assert.equal(st.data.counts.cashSessions, 0)
  assert.equal(st.data.counts.orders, 0)
  assert.equal((await api('GET', '/onboarding', { token })).status, 400)

  await api('POST', '/users', { token, body: { username: 'kahera', password: 'secret123', role: 'Cashier', branches: [main] } })
  st = await api('GET', '/onboarding', { token, branch: main })
  assert.equal(st.data.counts.staff, 1)

  // Pag-save ng hakbang; hindi nadodoble; masamang key = 400
  let r = await api('PUT', '/onboarding', { token, body: { steps: ['settings', 'menu', 'menu'] } })
  assert.deepEqual(r.data, { done: false, steps: ['settings', 'menu'] })
  assert.equal((await api('PUT', '/onboarding', { token, body: { steps: ['<script>'] } })).status, 400)
  assert.equal((await api('PUT', '/onboarding', { token, body: { steps: 'menu' } })).status, 400)
  r = await api('PUT', '/onboarding', { token, body: { done: true } })
  assert.equal(r.data.done, true)
  const me = await api('GET', '/auth/me', { token })
  assert.deepEqual(me.data.user.onboarding, { done: true, steps: ['settings', 'menu'] })
  // Ibalik (mula sa Gabay)
  r = await api('PUT', '/onboarding', { token, body: { done: false } })
  assert.equal(r.data.done, false)

  // Sariling estado ng bawat user; Cashier: walang admin counts
  const cTok = (await api('POST', '/auth/login', { body: { store: 'onboard-kainan', username: 'kahera', password: 'secret123' } })).data.token
  st = await api('GET', '/onboarding', { token: cTok, branch: main })
  assert.equal(st.status, 200)
  assert.deepEqual(st.data.steps, [])
  assert.equal(st.data.counts.menuItems, 0)
  assert.equal(st.data.counts.staff, 0)
})

test('superadmin: login, tenants, suspend, Access as, limits, abiso, activity', async () => {
  const { default: SuperAdmin } = await import('../models/SuperAdmin.js')
  const bcrypt = (await import('bcryptjs')).default
  await SuperAdmin.create({ username: 'platform', passwordHash: await bcrypt.hash('super-secret-123', 10) })

  const reg = await register({ businessName: 'SA Kainan', businessType: 'kainan' })
  const oTok = reg.data.token
  const tid = reg.data.tenant._id
  const main = reg.data.branches[0]._id
  const ownerId = reg.data.user._id
  const login = (store, username, password) => api('POST', '/auth/login', { body: { store, username, password } })

  // Blangkong store code = Super Admin
  const badSuper = await login('', 'platform', 'mali')
  assert.equal(badSuper.status, 401)
  assert.deepEqual(badSuper.data, (await login('walang-ganito', 'platform', 'mali')).data) // walang palatandaan
  const saRes = await login('', 'platform', 'super-secret-123')
  assert.equal(saRes.status, 200)
  assert.equal(saRes.data.superAdmin.role, 'SuperAdmin')
  const sa = saRes.data.token

  // Hiwalay ang mundo ng dalawang token
  assert.equal((await api('GET', '/superadmin/tenants', { token: oTok })).status, 403)
  assert.equal((await api('GET', '/auth/me', { token: sa })).status, 403)

  // Listahan + detalye
  let list = await api('GET', '/superadmin/tenants', { token: sa })
  assert.equal(list.status, 200)
  let row = list.data.rows.find(r => r._id === tid)
  assert.equal(row.status, 'Trial')
  assert.ok(row.trialEndsAt > list.data.today)
  assert.equal(row.branches, 1)
  assert.equal(row.owner.username, 'owner')
  assert.equal((await api('GET', '/superadmin/tenants?q=sa-kainan', { token: sa })).data.rows.length, 1)
  const det = await api('GET', `/superadmin/tenants/${tid}`, { token: sa })
  assert.equal(det.data.users.length, 1)
  assert.equal(det.data.users[0].passwordHash, undefined)

  // Validation
  assert.equal((await api('PATCH', `/superadmin/tenants/${tid}`, { token: sa, body: { status: 'Gone' } })).status, 400)
  assert.equal((await api('PATCH', `/superadmin/tenants/${tid}`, { token: sa, body: { trialEndsAt: '2026-13-45' } })).status, 400)
  assert.equal((await api('PATCH', `/superadmin/tenants/${tid}`, { token: sa, body: { limits: { users: -1 } } })).status, 400)

  // Limits: 1 user lang
  let r = await api('PATCH', `/superadmin/tenants/${tid}`, { token: sa, body: { status: 'Active', plan: 'Basic', subscriptionEndsAt: '2030-01-31', monthlyFee: 999, limits: { users: 1, branches: 1 } } })
  assert.equal(r.status, 200)
  assert.ok(r.data.changed.length >= 3)
  assert.equal((await api('POST', '/users', { token: oTok, body: { username: 'kahera', password: 'secret123', role: 'Cashier', branches: [main] } })).status, 400)
  assert.equal((await api('POST', '/branches', { token: oTok, body: { name: 'B2' } })).status, 400)
  await api('PATCH', `/superadmin/tenants/${tid}`, { token: sa, body: { limits: { users: 0, branches: 0 } } })
  assert.equal((await api('POST', '/users', { token: oTok, body: { username: 'kahera', password: 'secret123', role: 'Cashier', branches: [main] } })).status, 201)

  // Suspend: harang ang login at ang lumang token
  await api('PATCH', `/superadmin/tenants/${tid}`, { token: sa, body: { status: 'Suspended' } })
  assert.equal((await login('sa-kainan', 'owner', 'secret123')).status, 403)
  assert.equal((await api('GET', '/auth/me', { token: oTok })).status, 401)

  // Access as: gumagana kahit suspended, may tatak, bawal magpalit ng password
  const imp = await api('POST', `/superadmin/tenants/${tid}/impersonate`, { token: sa, body: { userId: ownerId } })
  assert.equal(imp.status, 200)
  assert.equal(imp.data.impersonation.by, 'platform')
  assert.equal(imp.data.user.role, 'Owner')
  const iTok = imp.data.token
  assert.equal((await api('GET', '/auth/me', { token: iTok })).status, 200)
  assert.equal((await api('POST', '/auth/change-password', { token: iTok, body: { currentPassword: 'secret123', newPassword: 'bago123456' } })).status, 403)
  assert.equal((await api('GET', '/superadmin/tenants', { token: iTok })).status, 403)
  await api('PATCH', `/superadmin/tenants/${tid}`, { token: sa, body: { status: 'Active' } })

  // Reset password
  assert.equal((await api('POST', `/superadmin/tenants/${tid}/reset-password`, { token: sa, body: { userId: ownerId, password: '123' } })).status, 400)
  r = await api('POST', `/superadmin/tenants/${tid}/reset-password`, { token: sa, body: { userId: ownerId, password: 'bagongpass1' } })
  assert.equal(r.data.username, 'owner')
  assert.equal((await login('sa-kainan', 'owner', 'secret123')).status, 401)
  const oTok2 = (await login('sa-kainan', 'owner', 'bagongpass1')).data.token

  // Forced message at announcements
  await api('POST', `/superadmin/tenants/${tid}/forced-message`, { token: sa, body: { message: 'Bayaran po ang subscription.' } })
  const other = await register({ businessName: 'Ibang Kainan', username: 'owner2' })
  const a1 = await api('POST', '/superadmin/announcements', { token: sa, body: { title: 'Para sa lahat', type: 'Maintenance', showOnLogin: true } })
  assert.equal(a1.status, 201)
  await api('POST', '/superadmin/announcements', { token: sa, body: { title: 'Para sa SA Kainan lang', tenant: tid } })
  await api('POST', '/superadmin/announcements', { token: sa, body: { title: 'Tapos na', endsAt: '2020-01-01' } })
  assert.equal((await api('POST', '/superadmin/announcements', { token: sa, body: { title: 'x' } })).status, 400)
  let n = await api('GET', '/notices', { token: oTok2 })
  assert.equal(n.data.forcedMessage, 'Bayaran po ang subscription.')
  assert.deepEqual(n.data.announcements.map(a => a.title).sort(), ['Para sa SA Kainan lang', 'Para sa lahat'])
  n = await api('GET', '/notices', { token: other.data.token })
  assert.equal(n.data.forcedMessage, '')
  assert.deepEqual(n.data.announcements.map(a => a.title), ['Para sa lahat'])
  assert.deepEqual((await api('GET', '/notices/login')).data.map(a => a.title), ['Para sa lahat'])
  await api('POST', `/superadmin/tenants/${tid}/forced-message`, { token: sa, body: { message: '' } })
  assert.equal((await api('GET', '/notices', { token: oTok2 })).data.forcedMessage, '')

  // Activity at security
  for (let i = 0; i < 3; i++) await login('sa-kainan', 'owner', 'mali-ulit')
  const act = await api('GET', `/superadmin/activity?tenant=${tid}`, { token: sa })
  const evs = act.data.rows.map(x => x.event)
  for (const e of ['LOGIN', 'FAILED_LOGIN', 'BLOCKED_LOGIN', 'IMPERSONATE', 'PASSWORD_RESET', 'TENANT_UPDATED', 'FORCED_MESSAGE']) assert.ok(evs.includes(e), e)
  const sec = await api('GET', '/superadmin/security', { token: sa })
  assert.ok(sec.data.failedBursts.some(b => b.username === 'owner' && b.attempts >= 3 && b.tenant === 'SA Kainan'))
  assert.ok(sec.data.superAdminActions.length > 0)

  // Online: tindahan lang ang binibilang, hindi ang Access as
  assert.equal((await api('GET', '/superadmin/online', { token: oTok2 })).status, 403)
  const online = (await api('GET', '/superadmin/online', { token: sa })).data
  assert.deepEqual(online[tid].map(u => [u.username, u.role]), [['owner', 'Owner']])
  const { onlineByTenant } = await import('../utils/online.js')
  assert.deepEqual(onlineByTenant(Date.now() + 10 * 60000), {})
  await api('GET', '/auth/me', { token: iTok })
  assert.equal((await api('GET', '/superadmin/online', { token: sa })).data[tid], undefined)

  // Mabilis na Access as sa listahan
  row = (await api('GET', '/superadmin/tenants', { token: sa })).data.rows.find(r => r._id === tid)
  assert.equal(row.owner._id, ownerId)
  assert.equal(row.cashier.username, 'kahera')

  // Usage: kasama ang hindi pa naisusulat, at hindi nadodoble pagkatapos isulat
  assert.equal((await api('GET', '/superadmin/usage', { token: oTok2 })).status, 403)
  const { flushUsage } = await import('../utils/usage.js')
  const u1 = (await api('GET', '/superadmin/usage', { token: sa })).data
  assert.ok(u1.mongo.objects > 0 && u1.server.rssMb > 0 && u1.traffic.today.requests > 10)
  assert.ok(u1.perTenant.some(t => t._id === tid && t.users === 2 && t.branches === 1))
  await flushUsage()
  const u2 = (await api('GET', '/superadmin/usage', { token: sa })).data
  assert.ok(u2.traffic.today.requests >= u1.traffic.today.requests && u2.traffic.today.requests <= u1.traffic.today.requests + 3)
  assert.ok(u2.traffic.month.requests >= u2.traffic.today.requests)

  // Bagong tenant mula sa Super Admin
  r = await api('POST', '/superadmin/tenants', { token: sa, body: { businessName: 'Gawa ng Admin', username: 'boss', password: 'secret123', status: 'Active' } })
  assert.equal(r.status, 201)
  assert.equal((await login('gawa-ng-admin', 'boss', 'secret123')).status, 200)
})

test('billing: bayad ng Owner, verify/reject/record ng SA, paalala, push alerts', async () => {
  const { default: SuperAdmin } = await import('../models/SuperAdmin.js')
  const { setPushSender } = await import('../utils/push.js')
  const { toBusinessDate, addDays, addMonths } = await import('../utils/dates.js')
  const bcrypt = (await import('bcryptjs')).default
  await SuperAdmin.create({ username: 'billingsa', passwordHash: await bcrypt.hash('super-secret-456', 10) })

  const sent = []
  let fail = null
  setPushSender(async (sub, data) => { if (fail) throw fail; sent.push({ endpoint: sub.endpoint, ...JSON.parse(data) }) })
  const tick = () => new Promise(r => setTimeout(r, 50))
  const login = (store, username, password) => api('POST', '/auth/login', { body: { store, username, password } })
  const sa = (await login('', 'billingsa', 'super-secret-456')).data.token
  const today = toBusinessDate()

  // Push subscription ng Super Admin
  const sub = { endpoint: 'https://push.example.com/send/abc', keys: { p256dh: 'p', auth: 'a' } }
  assert.equal((await api('POST', '/superadmin/push/subscribe', { token: sa, body: { subscription: { endpoint: 'http://x', keys: sub.keys } } })).status, 400)
  let r = await api('POST', '/superadmin/push/subscribe', { token: sa, body: { subscription: sub } })
  assert.equal(r.status, 200)
  assert.deepEqual(r.data.prefs, { registrations: true, logins: true, payments: true })
  r = await api('GET', '/superadmin/push', { token: sa })
  assert.ok(r.data.publicKey.length > 40)
  assert.equal(r.data.devices.length, 1)

  // Bagong tindahan + login → alert
  const reg = await register({ businessName: 'Bayad Kainan', businessType: 'kainan', username: 'bayadowner' })
  const slug = reg.data.tenant.slug
  const tid = reg.data.tenant._id
  await tick()
  assert.ok(sent.some(s => s.title.includes('Bagong registration: Bayad Kainan') && s.url.includes('tab=registrations')))
  const oTok = (await login(slug, 'bayadowner', 'secret123')).data.token
  await tick()
  assert.ok(sent.some(s => s.tag.startsWith('login-') && s.title === '🔑 Login: Bayad Kainan'))

  // Billing ng Owner (Trial, 30 araw)
  r = await api('GET', '/billing', { token: oTok })
  assert.equal(r.status, 200)
  assert.equal(r.data.status, 'Trial')
  assert.equal(r.data.dueDate, addDays(today, 30))
  assert.equal(r.data.daysLeft, 30)
  assert.deepEqual(r.data.payments, [])

  assert.equal((await api('POST', '/billing/payments', { token: oTok, body: { method: 'GCash', amount: 999 } })).status, 400)
  assert.equal((await api('POST', '/billing/payments', { token: oTok, body: { method: 'GCash', amount: 0, referenceNumber: 'X1' } })).status, 400)
  assert.equal((await api('POST', '/billing/payments', { token: oTok, body: { method: 'GCash', amount: 999, referenceNumber: 'X1', paymentDate: addDays(today, 2) } })).status, 400)
  assert.equal((await api('POST', '/billing/payments', { token: oTok, body: { method: 'GCash', amount: 999, referenceNumber: 'X1', months: 30 } })).status, 400)

  const before = sent.length
  r = await api('POST', '/billing/payments', { token: oTok, body: { method: 'GCash', amount: 2997, months: 3, referenceNumber: 'GC-1001' } })
  assert.equal(r.status, 201)
  assert.equal(r.data.status, 'Pending')
  const p1 = r.data._id
  await tick()
  assert.equal(sent.length, before + 1)
  assert.match(sent.at(-1).title, /Bagong bayad: Bayad Kainan/)
  assert.match(sent.at(-1).body, /2,997\.00 · GCash #GC-1001 · 3 buwan/)
  assert.equal((await api('POST', '/billing/payments', { token: oTok, body: { method: 'GCash', amount: 1, referenceNumber: 'GC-1001' } })).status, 400)

  // Naka-off ang payment alerts sa device → walang padala
  await api('PATCH', '/superadmin/push/prefs', { token: sa, body: { endpoint: sub.endpoint, prefs: { logins: true, payments: false } } })
  r = await api('POST', '/billing/payments', { token: oTok, body: { method: 'Maya', amount: 999, referenceNumber: 'MY-2' } })
  const p2 = r.data._id
  await tick()
  assert.equal(sent.length, before + 1)

  // Hindi pwedeng mag-billing ang hindi Owner o ang naka-Access as
  const imp = await api('POST', `/superadmin/tenants/${tid}/impersonate`, { token: sa, body: { userId: reg.data.user._id } })
  assert.equal((await api('POST', '/billing/payments', { token: imp.data.token, body: { method: 'Cash', amount: 5 } })).status, 403)
  assert.equal((await api('GET', '/superadmin/billing', { token: oTok })).status, 403)

  // Super Admin: listahan
  r = await api('GET', '/superadmin/billing?status=Pending', { token: sa })
  assert.equal(r.status, 200)
  assert.equal(r.data.rows.filter(x => x.tenant._id === tid).length, 2)
  assert.ok(r.data.counts.Pending >= 2)
  assert.ok(r.data.dueSoon.every(t => t.dueDate <= addDays(today, 7)))
  assert.ok((await api('GET', '/superadmin/billing/pending-count', { token: sa })).data.n >= 2)

  // Verify: Trial pa → idinudugtong sa katapusan ng trial (walang nasasayang na araw)
  r = await api('POST', `/superadmin/billing/${p1}/verify`, { token: sa, body: { months: 3 } })
  assert.equal(r.status, 200)
  const end1 = addMonths(addDays(today, 30), 3)
  assert.equal(r.data.extendedTo, end1)
  assert.equal(r.data.status, 'Active')
  assert.equal((await api('POST', `/superadmin/billing/${p1}/verify`, { token: sa, body: {} })).status, 400)
  r = await api('GET', `/superadmin/tenants/${tid}`, { token: sa })
  assert.equal(r.data.tenant.plan, 'Basic')
  assert.equal(r.data.tenant.subscriptionEndsAt, end1)

  // Reject: kailangan ang dahilan; nakikita ng Owner
  assert.equal((await api('POST', `/superadmin/billing/${p2}/reject`, { token: sa, body: {} })).status, 400)
  assert.equal((await api('POST', `/superadmin/billing/${p2}/reject`, { token: sa, body: { reason: 'Walang ganitong reference sa Maya.' } })).status, 200)
  r = await api('GET', '/billing', { token: oTok })
  assert.equal(r.data.status, 'Active')
  assert.equal(r.data.dueDate, end1)
  assert.equal(r.data.payments.find(p => p._id === p2).rejectReason, 'Walang ganitong reference sa Maya.')
  assert.equal(r.data.payments.find(p => p._id === p1).extendedTo, end1)

  // Direktang pagtala ng SA (cash) → Verified agad, dugtong sa dati
  r = await api('POST', '/superadmin/billing', { token: sa, body: { tenantId: tid, amount: 999, months: 1, method: 'Cash' } })
  assert.equal(r.status, 201)
  assert.equal(r.data.extendedTo, addMonths(end1, 1))

  // Kung saan magbabayad
  assert.equal((await api('PUT', '/superadmin/billing/settings', { token: sa, body: { qrImage: 'data:text/html;base64,AAAA' } })).status, 400)
  r = await api('PUT', '/superadmin/billing/settings', { token: sa, body: { gcashName: 'RDT Systems', gcashNumber: '0917 000 0000', qrImage: 'data:image/png;base64,iVBORw0KGgo=' } })
  assert.equal(r.status, 200)
  r = await api('GET', '/billing', { token: oTok })
  assert.equal(r.data.payTo.gcashNumber, '0917 000 0000')
  assert.ok(r.data.payTo.qrImage.startsWith('data:image/png'))

  // QR: link o path sa sariling site; hindi nabubura ang ibang detalye
  const setQr = qrImage => api('PUT', '/superadmin/billing/settings', { token: sa, body: { qrImage } })
  for (const bad of ['//iba.com/qr.png', 'http://iba.com/qr.png', 'javascript:alert(1)', '/images/a b.png']) assert.equal((await setQr(bad)).status, 400, bad)
  assert.equal((await setQr('/images/gcash-qr.png')).data.qrImage, '/images/gcash-qr.png')
  r = await setQr('https://example.com/qr.png?x=1')
  assert.deepEqual([r.data.qrImage, r.data.gcashNumber, r.data.gcashName], ['https://example.com/qr.png?x=1', '0917 000 0000', 'RDT Systems'])

  // Default na monthly fee: para lang sa mga walang sariling fee
  const own = 777
  await api('PATCH', `/superadmin/tenants/${tid}`, { token: sa, body: { monthlyFee: own } })
  const setFee = v => api('PUT', '/superadmin/billing/settings', { token: sa, body: { gcashNumber: '0917 000 0000', defaultMonthlyFee: v } })
  assert.equal((await setFee(-1)).status, 400)
  assert.equal((await setFee('abc')).status, 400)
  assert.equal((await setFee('350')).data.defaultMonthlyFee, 350)
  assert.equal((await api('GET', '/billing', { token: oTok })).data.monthlyFee, own)
  await api('PATCH', `/superadmin/tenants/${tid}`, { token: sa, body: { monthlyFee: 0 } })
  assert.deepEqual([350, 350], (({ monthlyFee, totalFee }) => [monthlyFee, totalFee])((await api('GET', '/billing', { token: oTok })).data))
  const row = (await api('GET', '/superadmin/tenants', { token: sa })).data.rows.find(t => t._id === tid)
  assert.deepEqual([row.monthlyFee, row.planFee], [0, 350])
  assert.ok((await api('GET', '/superadmin/billing', { token: sa })).data.summary.expectedMonthly >= 350)
  // Hindi nabubura kapag hindi ipinadala (lumang client); blangko = tanggalin
  await api('PUT', '/superadmin/billing/settings', { token: sa, body: { gcashNumber: '0917 000 0000' } })
  assert.equal((await api('GET', '/superadmin/billing/settings', { token: sa })).data.defaultMonthlyFee, 350)
  await setFee('')
  assert.equal((await api('GET', '/billing', { token: oTok })).data.monthlyFee, 0)

  // Paalala sa Owner kapag ≤ 7 araw na lang
  assert.equal((await api('GET', '/notices', { token: oTok })).data.billing, null)
  await api('PATCH', `/superadmin/tenants/${tid}`, { token: sa, body: { subscriptionEndsAt: addDays(today, 3) } })
  r = await api('GET', '/notices', { token: oTok })
  assert.equal(r.data.billing.daysLeft, 3)

  // Activity log
  r = await api('GET', `/superadmin/activity?date=${today}&tenant=${tid}`, { token: sa })
  const evs = r.data.rows.map(x => x.event)
  for (const e of ['PAYMENT_SUBMITTED', 'PAYMENT_VERIFIED', 'PAYMENT_REJECTED', 'PAYMENT_RECORDED']) assert.ok(evs.includes(e), e)

  // Test push, at paglilinis kapag patay na ang subscription (410)
  assert.equal((await api('POST', '/superadmin/push/test', { token: sa, body: { endpoint: sub.endpoint } })).status, 200)
  assert.equal(sent.at(-1).tag, 'test')
  fail = Object.assign(new Error('Gone'), { statusCode: 410 })
  assert.equal((await api('POST', '/superadmin/push/test', { token: sa, body: { endpoint: sub.endpoint } })).status, 400)
  assert.equal((await api('GET', '/superadmin/push', { token: sa })).data.devices.length, 0)
  fail = null
  setPushSender(async () => {})
})

test('menu import: dryRun, mga mali, bago, update, ulit, skip, tenant isolation', async () => {
  const { data: own } = await register({ businessName: 'Import Menu Shop', withSampleMenu: false })
  const { data: other } = await register({ businessName: 'Ibang Import Shop', withSampleMenu: false })
  const token = own.token
  const branch = own.branches[0]._id
  const imp = body => api('POST', '/menu/import', { token, body })

  // Mga mali: may row number, at walang nase-save kahit ang mga tamang row
  const bad = {
    items: [
      { row: 2, category: 'Lomi', name: 'Regular Lomi', price: 75 },
      { row: 3, category: '', name: 'Walang Category', price: 10 },
      { row: 4, category: 'Lomi', name: 'Mali Presyo', price: 'libre' },
      { row: 5, category: 'lomi ', name: 'REGULAR  lomi', price: 80 },
      { row: 6, category: 'Lomi', name: 'Walang Add-on', price: 80, addOns: 'Keso' },
      { row: 7, category: 'Lomi', name: 'Negatibo', price: -5, available: 'siguro' }
    ]
  }
  let r = await imp({ ...bad, dryRun: true })
  assert.equal(r.status, 200, JSON.stringify(r.data))
  assert.deepEqual(r.data.items, { new: 1, update: 0, same: 0, skip: 0, error: 5 })
  assert.match(r.data.rows[3].errors[0], /row 2/)
  assert.match(r.data.rows[4].errors[0], /keso/)
  assert.equal(r.data.rows[5].errors.length, 2)
  assert.equal((await imp(bad)).status, 400)
  assert.equal((await api('GET', '/menu/items', { token })).data.length, 0)
  assert.equal((await api('GET', '/menu/categories', { token })).data.length, 0)
  assert.equal((await imp({})).status, 400)

  // Tamang file
  const good = {
    addOns: [{ row: 2, name: 'Itlog', price: 15 }, { row: 3, name: 'Extra Sabaw', price: 0 }],
    items: [
      { row: 2, category: 'Lomi', name: 'Regular Lomi', price: '₱1,075.50', delivery: 1090, addOns: 'Itlog, extra sabaw', description: 'Mainit' },
      { row: 3, category: 'Lomi', name: 'Special Lomi', price: 95 },
      { row: 4, category: 'Inumin', name: 'Iced Tea', price: 30, addOns: 'Wala', trackStock: 'Oo' },
      { row: 5, category: 'Inumin', name: 'Kape', price: 25, available: 'Hindi' }
    ]
  }
  r = await imp({ ...good, dryRun: true })
  assert.equal(r.data.items.new, 4)
  assert.deepEqual(r.data.newCategories, ['Lomi', 'Inumin'])
  assert.equal((await api('GET', '/menu/items', { token })).data.length, 0)
  r = await imp(good)
  assert.equal(r.status, 200, JSON.stringify(r.data))
  let items = (await api('GET', '/menu/items', { token })).data
  const by = n => items.find(i => i.name === n)
  assert.equal(by('Regular Lomi').price, 1075.5)
  assert.deepEqual(by('Regular Lomi').prices, { dineIn: null, takeOut: null, delivery: 1090 })
  assert.equal(by('Regular Lomi').addOns.length, 2)
  assert.equal(by('Special Lomi').allowAddOns, true)
  assert.equal(by('Special Lomi').sortOrder, 1)
  assert.equal(by('Iced Tea').allowAddOns, false)
  assert.equal(by('Iced Tea').trackStock, true)
  assert.equal(by('Kape').isAvailable, false)
  const pos = (await api('GET', '/menu/pos', { token, branch })).data
  assert.equal(pos.items.find(i => i.name === 'Regular Lomi').prices.Delivery, 1090)

  // Ulitin: walang nadodoble o nagbabago
  r = await imp(good)
  assert.deepEqual(r.data.items, { new: 0, update: 0, same: 4, skip: 0, error: 0 })
  assert.equal(r.data.addOns.same, 2)

  // Update: nagbago ang presyo; ang blangko ay hindi gagalawin
  const price = { items: [{ row: 2, category: 'LOMI', name: 'regular lomi', price: 80 }] }
  r = await imp({ ...price, mode: 'skip' })
  assert.equal(r.data.items.skip, 1)
  r = await imp({ ...price, dryRun: true })
  assert.match(r.data.rows[0].changes[0], /1,075\.50 → ₱80\.00/)
  await imp(price)
  items = (await api('GET', '/menu/items', { token })).data
  assert.equal(items.length, 4)
  assert.equal(by('Regular Lomi').price, 80)
  assert.equal(by('Regular Lomi').prices.delivery, 1090)
  assert.equal(by('Regular Lomi').addOns.length, 2)
  assert.equal(by('Regular Lomi').description, 'Mainit')

  // Hindi nakikita ng ibang tenant; Owner lang ang pwede
  assert.equal((await api('GET', '/menu/items', { token: other.token })).data.length, 0)
  await api('POST', '/users', { token, body: { username: 'mgr', name: 'M', role: 'Manager', password: 'secret123', branches: [branch] } })
  const mgr = (await api('POST', '/auth/login', { body: { store: own.tenant.slug, username: 'mgr', password: 'secret123' } })).data.token
  assert.ok(mgr)
  assert.equal((await api('POST', '/menu/import', { token: mgr, branch, body: price })).status, 403)
})

test('dagdag na branch at negosyo: approval, bayad, hiwalay na menu, reports, index', async () => {
  const { default: Category } = await import('../models/Category.js')
  const { default: Tenant } = await import('../models/Tenant.js')
  const { upgradeIndexes } = await import('../utils/indexes.js')
  const sa = await superToken()
  const { data: own } = await register({ businessName: 'Dalawang Negosyo', businessType: 'lomihan', branchName: 'Lomi 1' })
  const { data: other } = await register({ businessName: 'Ibang May-ari', withSampleMenu: false })
  const token = own.token
  const tid = own.tenant._id
  const lomi1 = own.branches[0]._id
  const ask = (body, t = token) => api('POST', '/expansions', { token: t, body })
  const approve = (id, body = {}) => api('POST', `/superadmin/expansions/${id}/approve`, { token: sa, body })
  const me = async () => (await api('GET', '/auth/me', { token })).data

  // Gayahin ang lumang database: walang `business` ang dating data, at luma ang index
  await Category.collection.updateMany({ tenant: new mongoose.Types.ObjectId(tid) }, { $unset: { business: '' } })
  await Category.collection.createIndex({ tenant: 1, name: 1 }, { unique: true })
  assert.ok((await api('GET', '/menu/categories', { token, branch: lomi1 })).data.length > 0)
  await upgradeIndexes()
  await upgradeIndexes() // ligtas ulitin
  assert.ok(!(await Category.collection.indexes()).some(i => i.name === 'tenant_1_name_1'))

  // Hindi na direktang nakakagawa ng branch
  assert.equal((await api('POST', '/branches', { token, body: { name: 'Lusot' } })).status, 400)

  // Hiling: default na ₱100; walang nalilikha hangga't hindi inaprubahan
  let r = await ask({ kind: 'branch', branchName: 'Lomi 2', tableCount: 6 })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  assert.equal(r.data.fee, 100)
  const q1 = r.data._id
  assert.equal((await ask({ kind: 'branch', branchName: 'Lomi 2' })).status, 400)
  assert.equal((await ask({ kind: 'branch', branchName: 'Lomi 1' })).status, 400)
  assert.equal((await ask({ kind: 'business', businessName: 'X', businessType: 'burgeran' })).status, 400)
  assert.equal((await ask({ kind: 'business', businessName: 'Burger', businessType: 'wala' })).status, 400)
  assert.equal((await me()).branches.length, 1)
  assert.equal((await api('POST', `/expansions/${q1}/approve`, { token })).status, 404)
  assert.equal((await api('POST', `/superadmin/expansions/${q1}/approve`, { token, body: {} })).status, 403)
  assert.equal((await api('DELETE', `/expansions/${q1}`, { token: other.token })).status, 400)

  // Sabay na dalawang pindot: isang branch lang
  const twice = await Promise.all([approve(q1), approve(q1)])
  assert.deepEqual(twice.map(x => x.status).sort(), [200, 400])
  let s = await me()
  assert.equal(s.branches.length, 2)
  const lomi2 = s.branches.find(b => b.name === 'Lomi 2')._id

  // Bagong negosyo, binago ng Super Admin ang bayad
  await api('PUT', '/superadmin/expansions/settings', { token: sa, body: { fee: 150 } })
  assert.equal((await api('PUT', '/superadmin/expansions/settings', { token: sa, body: { fee: -1 } })).status, 400)
  r = await ask({ kind: 'business', businessName: 'Nena Burger', businessType: 'burgeran', branchName: 'Burger 1', withSampleMenu: true })
  assert.equal(r.data.fee, 150)
  assert.equal((await api('GET', '/superadmin/expansions/pending-count', { token: sa })).data.n, 1)
  r = await approve(r.data._id, { fee: 120 })
  assert.equal(r.status, 200, JSON.stringify(r.data))
  await api('PUT', '/superadmin/expansions/settings', { token: sa, body: { fee: 100 } })
  s = await me()
  assert.equal(s.businesses.length, 1)
  assert.equal(s.businesses[0].name, 'Nena Burger')
  const biz = s.businesses[0]._id
  const burger1 = s.branches.find(b => b.name === 'Burger 1')._id
  assert.equal(s.branches.find(b => b.name === 'Burger 1').business, biz)

  // Bayad: base + mga dagdag, nakikita sa Billing at Super Admin
  await Tenant.updateOne({ _id: tid }, { monthlyFee: 500 })
  r = await api('GET', '/billing', { token })
  assert.deepEqual([r.data.monthlyFee, r.data.extraFee, r.data.totalFee], [500, 220, 720])
  r = await api('GET', '/superadmin/tenants', { token: sa })
  const row = r.data.rows.find(t => t._id === tid)
  assert.deepEqual([row.extraFee, row.branches, row.businesses], [220, 3, 2])

  // Hiwalay na menu, sangkap at settings
  const names = async b => (await api('GET', '/menu/pos', { token, branch: b })).data.items.map(i => i.name)
  assert.deepEqual(await names(lomi1), await names(lomi2))
  assert.ok(!(await names(burger1)).includes('Regular Lomi'))
  const lomiItem = (await api('GET', '/menu/pos', { token, branch: lomi1 })).data.items.find(i => i.name === 'Regular Lomi')
  const bItem = (await api('GET', '/menu/pos', { token, branch: burger1 })).data.items[0]
  const cat = await api('POST', '/menu/categories', { token, branch: burger1, body: { name: 'Lomi' } })
  assert.equal(cat.status, 201, 'pwedeng kapareho ang category ng ibang negosyo')
  assert.equal((await api('PUT', `/menu/items/${lomiItem._id}`, { token, branch: burger1, body: { price: 1 } })).status, 404)
  r = await api('POST', '/menu/import', { token, branch: burger1, body: { items: [{ row: 2, category: 'Lomi', name: 'Regular Lomi', price: 99 }] } })
  assert.equal(r.data.items.new, 1)
  assert.equal((await api('GET', '/menu/pos', { token, branch: lomi1 })).data.items.find(i => i.name === 'Regular Lomi').prices['Dine-In'], 75)
  r = await api('PUT', '/tenant', { token, branch: burger1, body: { name: 'Burger ni Nena', settings: { receiptFooter: 'Burger!', payFirst: false } } })
  assert.equal(r.data._id, biz)
  s = await me()
  assert.equal(s.tenant.name, 'Dalawang Negosyo')
  assert.equal(s.businesses[0].name, 'Burger ni Nena')
  const inv = await api('GET', '/inventory/items', { token, branch: burger1 })
  assert.ok(inv.data.length && !inv.data.some(i => i.name === 'Lomi Noodles'))
  r = await api('POST', '/inventory/transfer', { token, branch: burger1, body: { item: inv.data[0]._id, toBranch: lomi1, quantity: 1 } })
  assert.equal(r.status, 400)
  assert.equal((await api('GET', '/menu/items', { token, branch: other.branches[0]._id })).status, 400)

  // Benta kada branch; bawal ang item ng ibang negosyo
  const sell = (branch, item, price, quantity) => api('POST', '/orders', { token, branch, body: { orderType: 'Take-Out', items: [{ menuItem: item, quantity }], payments: [{ method: 'Cash', amount: price * quantity, tendered: price * quantity }] } })
  assert.equal((await sell(burger1, lomiItem._id, 75, 1)).status, 400)
  assert.equal((await sell(lomi1, lomiItem._id, 75, 2)).status, 201)
  assert.equal((await sell(lomi2, lomiItem._id, 75, 1)).status, 201)
  const bp = bItem.prices['Take-Out']
  r = await sell(burger1, bItem._id, bp, 1)
  assert.equal(r.status, 201, JSON.stringify(r.data))
  assert.equal((await api('POST', '/expenses', { token, branch: burger1, body: { description: 'Uling', category: 'Gamit', amount: 20 } })).status, 201)

  // Reports: pinagsama, kada negosyo, kada branch
  const report = async scope => (await api('GET', '/reports/summary', { token, branch: scope })).data
  const all = await report('all')
  assert.equal(all.sales.net, 225 + bp)
  assert.deepEqual(all.byBusiness.map(b => b.name).sort(), ['Burger ni Nena', 'Dalawang Negosyo'])
  assert.equal(all.byBusiness.reduce((x, b) => x + b.net, 0), all.sales.net)
  assert.equal(all.byBusiness.reduce((x, b) => x + b.profit, 0), all.profit)
  const lomi = await report('biz:main')
  assert.deepEqual([lomi.sales.net, lomi.byBranch.length, lomi.byBusiness.length], [225, 2, 0])
  const burger = await report(`biz:${biz}`)
  assert.deepEqual([burger.sales.net, burger.expenses.total, burger.profit], [bp, 20, bp - 20])
  assert.equal((await report(lomi2)).sales.net, 75)
  assert.equal((await api('GET', '/reports/summary', { token: other.token, branch: `biz:${biz}` })).status, 404)

  // Cashier ng lomihan: walang nakikita sa burgeran
  await api('POST', '/users', { token, body: { username: 'kahera', role: 'Cashier', password: 'secret123', branches: [lomi1] } })
  const c = (await api('POST', '/auth/login', { body: { store: own.tenant.slug, username: 'kahera', password: 'secret123' } })).data
  assert.deepEqual([c.branches.length, c.businesses.length], [1, 0])
  assert.equal((await api('GET', '/menu/pos', { token: c.token, branch: burger1 })).status, 400)
  assert.equal((await api('GET', '/menu/items', { token: c.token, branch: burger1 })).status, 400)
  assert.equal((await api('GET', '/expansions', { token: c.token })).status, 403)

  // Deactivate: bawas-bayad; kailangan ng approval para buksan ulit
  assert.equal((await api('PUT', `/branches/${lomi2}`, { token, body: { isActive: false } })).status, 200)
  assert.equal((await api('GET', '/billing', { token })).data.extraFee, 120)
  assert.equal((await api('PUT', `/branches/${lomi2}`, { token, body: { isActive: true } })).status, 400)
  r = await ask({ kind: 'reactivate', branch: lomi2 })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  await approve(r.data._id)
  assert.equal((await api('GET', '/billing', { token })).data.extraFee, 220)

  // Reject at bawi; abiso sa Owner hanggang makita
  r = await ask({ kind: 'branch', business: biz, branchName: 'Burger 2' })
  assert.equal((await api('POST', `/superadmin/expansions/${r.data._id}/reject`, { token: sa, body: {} })).status, 400)
  assert.equal((await api('POST', `/superadmin/expansions/${r.data._id}/reject`, { token: sa, body: { reason: 'May utang pa.' } })).status, 200)
  r = await ask({ kind: 'branch', business: biz, branchName: 'Burger 3' })
  assert.equal((await api('DELETE', `/expansions/${r.data._id}`, { token })).status, 200)
  assert.equal((await approve(r.data._id)).status, 400)
  let n = (await api('GET', '/notices', { token })).data.expansions
  assert.equal(n[0].reason, 'May utang pa.')
  await api('POST', '/expansions/seen', { token })
  n = (await api('GET', '/notices', { token })).data.expansions
  assert.equal(n.length, 0)
  assert.equal((await me()).branches.length, 3)
})

test('pera ng may-ari: gastos, inilagay at kinuha sa kaha, reports', async () => {
  const { data: reg } = await register({ businessName: 'May-ari Kainan', businessType: 'kainan' })
  const token = reg.token
  const branch = reg.branches[0]._id
  await api('POST', '/users', { token, body: { username: 'kahera', role: 'Cashier', password: 'secret123', branches: [branch] } })
  const cTok = (await api('POST', '/auth/login', { body: { store: reg.tenant.slug, username: 'kahera', password: 'secret123' } })).data.token
  const move = (body, t = token) => api('POST', '/cash/movements', { token: t, branch, body })
  const report = async () => (await api('GET', '/reports/summary', { token, branch })).data

  await api('POST', '/cash/open', { token, branch, body: { openingCash: 1000 } })
  let r = await move({ type: 'Cash In', owner: true, amount: 2000 }, cTok) // opsyonal ang dahilan
  assert.equal(r.status, 201, JSON.stringify(r.data))
  assert.equal(r.data.reason, 'Inilagay ng may-ari')
  await move({ type: 'Cash Out', owner: true, amount: 700, reason: 'Pambili sa bahay' })
  await move({ type: 'Cash Out', owner: true, amount: 300, method: 'GCash' })
  const remit = await move({ type: 'Cash Out', amount: 500, reason: 'Remit sa owner' }) // hindi pa minarkahan
  const rider = await move({ type: 'Payout', amount: 50, reason: 'Rider' })
  assert.equal((await move({ type: 'Payout', owner: true, amount: 5 })).status, 400)
  assert.equal((await move({ type: 'Cash Out', owner: true, amount: 5, method: 'Bitcoin' })).status, 400)
  assert.equal((await move({ type: 'Cash Out', amount: 5 })).status, 400)
  await api('POST', '/expenses', { token, branch, body: { description: 'Kuryente', category: 'Gamit', amount: 1500, paidFrom: 'Owner' } })
  await api('POST', '/expenses', { token, branch, body: { description: 'Yelo', category: 'Gamit', amount: 40 } })

  const l = (await api('GET', '/cash/ledger', { token, branch })).data
  assert.deepEqual([l.summary.ownerIn, l.summary.ownerOut, l.summary.cashOut], [2000, 700, 1250])
  assert.equal(l.summary.expected, 1000 + 2000 - 1250 - 40) // hindi kasama ang GCash at bayad ng may-ari
  assert.equal(l.wallets.find(w => w.method === 'GCash').net, -300)

  let o = await report()
  assert.deepEqual([o.owner.expenses, o.owner.in, o.owner.out, o.owner.net, o.owner.count], [1500, 2000, 1000, 2500, 4])
  assert.equal(o.expenses.total, 1540)
  assert.equal(o.profit, -1540) // hindi benta o gastos ang inilagay at kinuha

  // Markahan ang lumang record kahit sarado na ang kaha; hindi nagbabago ang bilang
  await api('POST', '/cash/close', { token, branch, body: { countedCash: 1710 } })
  const mark = (id, owner, t = token) => api('PATCH', `/cash/movements/${id}`, { token: t, branch, body: { owner } })
  assert.equal((await mark(remit.data._id, true, cTok)).status, 403)
  assert.equal((await mark(rider.data._id, true)).status, 400)
  assert.equal((await mark(remit.data._id, true)).status, 200)
  o = await report()
  assert.deepEqual([o.owner.out, o.owner.net, o.cash.variance], [1500, 2000, 0])
  assert.equal((await api('GET', '/cash/ledger', { token, branch })).data.changedSinceClose, false)
})

test('login: mungkahing store code', async () => {
  const { data: reg } = await register({ businessName: "Tiya Zeny's Bulalohan", businessType: 'kainan' })
  const find = async q => (await api('GET', `/auth/stores?q=${encodeURIComponent(q)}`)).data
  const hit = { name: "Tiya Zeny's Bulalohan", slug: reg.tenant.slug, type: 'kainan' }
  assert.deepEqual(await find('ze'), []) // kulang sa 3 letra
  for (const q of ['tiya z', 'ZENY', 'bulal', reg.tenant.slug]) assert.deepEqual(await find(q), [hit], q)
  assert.deepEqual(await find('lalohan'), []) // simula lang ng salita
  for (const q of ['...', '.*.*', '(((', '\\\\\\']) assert.deepEqual(await find(q), [], q)
  for (let i = 0; i < 6; i++) await register({ businessName: `Zyxkainan ${i}`, businessType: 'kainan' })
  assert.equal((await find('zyxk')).length, 5)
  // Eksaktong code: laging kasama, kahit huli sa ayos ng pangalan
  const { data: cafe } = await register({ businessName: 'Zyxkainan Zzz', slug: 'zyxkainan', businessType: 'coffeeshop' })
  assert.deepEqual((await find('zyxkainan'))[0], { name: 'Zyxkainan Zzz', slug: cafe.tenant.slug, type: 'coffeeshop' })
})

test('coffee shop: laki, pagpipilian, recipe, edit, offline, resibo ng presyo', async () => {
  const { data: own } = await register({ businessName: 'Kape ni Ana', businessType: 'coffeeshop' })
  const token = own.token
  const branch = own.branches[0]._id
  const call = (method, path, body) => api(method, path, { token, branch, body })
  const menu = (await call('GET', '/menu/pos')).data
  const latte = menu.items.find(i => i.name === 'Cafe Latte')
  const water = menu.items.find(i => i.name === 'Bottled Water')
  const shot = menu.addOns.find(a => a.name === 'Extra Shot')
  assert.deepEqual(latte.sizes.map(s => [s.name, s.prices['Take-Out']]), [['12oz', 100], ['16oz', 120], ['22oz', 140]])
  assert.deepEqual(latte.options.map(o => [o.name, o.required]), [['Timpla', true], ['Tamis', false]])
  const [s12, s16, s22] = latte.sizes
  const iced = [{ group: 'Timpla', choice: 'Iced' }, { group: 'Tamis', choice: '50%' }]
  const order = (items, over = {}) => call('POST', '/orders', { orderType: 'Take-Out', items, payment: { method: 'Cash' }, ...over })
  const line = (over = {}) => ({ menuItem: latte._id, quantity: 1, size: s16._id, options: iced, addOns: [], ...over })

  // Kulang o maling pili
  for (const [over, msg] of [
    [{ size: undefined }, /laki/], [{ size: branch }, /mga laki/], [{ options: [] }, /Timpla/], [{ options: undefined }, /Timpla/],
    [{ options: [{ group: 'Timpla', choice: 'Malamig' }] }, /I-refresh/], [{ options: [...iced, { group: 'Gatas', choice: 'Oat' }] }, /I-refresh/]
  ]) {
    const r = await order([line(over)])
    assert.equal(r.status, 400, JSON.stringify(over))
    assert.match(r.data.message, msg)
  }

  // Presyo, pangalan at sangkap ayon sa laki
  let r = await order([line({ quantity: 2, addOns: [shot._id] }), line({ size: s22._id }), { menuItem: water._id, quantity: 1 }])
  assert.equal(r.status, 201, JSON.stringify(r.data))
  assert.equal(r.data.total, 2 * 150 + 140 + 25)
  assert.equal(r.data.items[0].name, 'Cafe Latte (16oz)')
  assert.deepEqual(r.data.items[0].options.map(o => o.choice), ['Iced', '50%'])
  const stock = async () => Object.fromEntries((await call('GET', '/inventory/items')).data.map(i => [i.name, i]))
  let inv = await stock()
  assert.equal(inv['Coffee Beans'].quantity, -(3 * 0.018 + 2 * 0.009))
  assert.equal(inv['Fresh Milk'].quantity, -(2 * 0.22 + 0.3))
  assert.equal(inv['Baso 16oz + takip'].quantity, -2)
  assert.equal(inv['Baso 22oz + takip'].quantity, -1)
  assert.ok(inv['Baso 16oz + takip'].usedIn.includes('Cafe Latte'))
  assert.equal((await call('DELETE', `/inventory/items/${inv['Baso 16oz + takip']._id}`)).status, 400)

  // Edit: palitan ang laki; ang lumang app na walang size ay walang binabago
  const o = r.data
  const keep = o.items.map(i => ({ lineId: i._id, menuItem: i.menuItem, quantity: i.quantity, addOns: i.addOns.map(a => a.addOn) }))
  r = await call('POST', `/orders/${o._id}/edit-preview`, { items: keep })
  assert.equal(r.data.changes, '')
  const swap = [{ ...keep[0], size: s12._id, options: iced }, keep[1], keep[2]]
  r = await call('POST', `/orders/${o._id}/edit`, { items: swap, reason: 'maling laki' })
  assert.equal(r.status, 200, JSON.stringify(r.data))
  assert.equal(r.data.total, o.total - 40)
  assert.deepEqual(r.data.edits[0].after.items[0].addOns, ['Timpla: Iced', 'Tamis: 50%', 'Extra Shot'])
  inv = await stock()
  assert.equal(inv['Baso 16oz + takip'].quantity, 0)
  assert.equal(inv['Baso 12oz + takip'].quantity, -2)
  // Pagpipilian lang ang binago
  const hot = r.data.items.map(i => ({ lineId: i._id, menuItem: i.menuItem, quantity: i.quantity, size: i.size, options: i.options, addOns: i.addOns.map(a => a.addOn) }))
  hot[0].options = [{ group: 'Timpla', choice: 'Hot' }, { group: 'Tamis', choice: '50%' }]
  r = await call('POST', `/orders/${o._id}/edit`, { items: hot, reason: 'mainit pala' })
  assert.equal(r.status, 200, JSON.stringify(r.data))
  assert.match(r.data.edits[1].after.items[0].addOns[0], /Hot/)

  // Reports: hiwalay ang bilang ng bawat laki
  const rep = (await call('GET', '/reports/summary')).data
  assert.ok((rep?.topItems || []).some(i => i.name === 'Cafe Latte (12oz)' && i.quantity === 2), JSON.stringify(rep?.topItems))

  // Dagdag na presyo sa branch at order type: pareho sa lahat ng laki
  const full = (await call('GET', '/menu/items')).data.find(i => i._id === latte._id)
  assert.equal((await call('PUT', `/menu/items/${latte._id}`, { prices: { delivery: 115 } })).data.price, 100)
  const priced = async () => (await call('GET', '/menu/pos')).data.items.find(i => i._id === latte._id).sizes.map(s => [s.prices['Take-Out'], s.prices.Delivery])
  assert.deepEqual(await priced(), [[100, 115], [120, 135], [140, 155]])
  await call('PUT', `/menu/items/${latte._id}/branch`, { price: 90 })
  assert.deepEqual(await priced(), [[90, 90], [110, 110], [130, 130]])
  await call('PUT', `/menu/items/${latte._id}/branch`, { price: null })

  // I-save ulit: pareho ang _id ng laki; may bayad na pagpipilian
  const sizes = full.sizes.map(s => ({ ...s, price: s.price + 10 }))
  r = await call('PUT', `/menu/items/${latte._id}`, {
    price: 1, sizes, options: [...full.options, { name: 'Gatas', choices: [{ name: 'Fresh' }, { name: 'Oat', price: 30 }] }]
  })
  assert.equal(r.status, 200, JSON.stringify(r.data))
  assert.equal(r.data.price, 110)
  assert.deepEqual(r.data.sizes.map(s => s._id), full.sizes.map(s => s._id))
  r = await order([line({ options: [...iced, { group: 'Gatas', choice: 'Oat' }] })])
  assert.equal(r.data.total, 160)
  for (const bad of [
    { sizes: [{ name: 'A', price: 1 }, { name: 'a', price: 2 }] }, { sizes: [{ name: 'A', price: '' }] }, { sizes: [{ name: '', price: 1 }] },
    { options: [{ name: 'X', choices: [] }] }, { options: [{ name: 'X;Y', choices: [{ name: 'a' }] }] }, { options: [{ name: 'X', choices: [{ name: 'a', price: -1 }] }] }
  ]) assert.equal((await call('PUT', `/menu/items/${latte._id}`, bad)).status, 400, JSON.stringify(bad))

  // Offline na benta bago nagbago ang menu: tinatanggap pa rin
  const sold = (clientId, item, amount) => order([item], {
    clientId, offlineCreatedAt: new Date().toISOString(), payment: undefined, payments: [{ method: 'Cash', amount }]
  })
  r = await sold('offline-kape-1', { menuItem: latte._id, quantity: 1 }, 110)
  assert.equal(r.status, 201, JSON.stringify(r.data))
  r = await sold('offline-kape-2', line({ options: [{ group: 'Dati', choice: 'Iba' }] }), 130)
  assert.equal(r.status, 201, JSON.stringify(r.data))
  assert.equal(r.data.items[0].options[0].choice, 'Iba')
})

test('menu import: mga laki at pagpipilian', async () => {
  const { data: own } = await register({ businessName: 'Kape Import', withSampleMenu: false })
  const token = own.token
  const imp = (items, over = {}) => api('POST', '/menu/import', { token, body: { items, ...over } })
  const get = async () => (await api('GET', '/menu/items', { token })).data[0]
  const row = { row: 2, category: 'Kape', name: 'Latte', price: '', sizes: '12oz=100; 16oz=120', options: 'Timpla*: Hot, Iced; Gatas: Fresh, Oat=30' }

  let r = await imp([
    { ...row, name: 'A', sizes: '12oz' }, { ...row, name: 'B', sizes: '12oz=abc' }, { ...row, name: 'C', options: 'Hot, Iced' },
    { ...row, name: 'D', sizes: '12oz=1; 12OZ=2' }, { ...row, name: 'E', sizes: '' }
  ], { dryRun: true })
  assert.equal(r.status, 200, JSON.stringify(r.data))
  assert.equal(r.data.items.error, 5, JSON.stringify(r.data.rows))

  r = await imp([row])
  assert.equal(r.status, 200, JSON.stringify(r.data))
  let item = await get()
  assert.equal(item.price, 100)
  assert.deepEqual(item.sizes.map(s => [s.name, s.price]), [['12oz', 100], ['16oz', 120]])
  assert.deepEqual(item.options.map(o => [o.name, o.required, o.choices.map(c => c.price)]), [['Timpla', true, [0, 0]], ['Gatas', false, [0, 30]]])
  assert.equal((await imp([row], { dryRun: true })).data.items.same, 1)

  // Blangko = walang binago; bagong presyo = pareho ang _id ng laki
  const ids = item.sizes.map(s => s._id)
  r = await imp([{ ...row, price: 55, sizes: '', options: '' }], { dryRun: true })
  assert.equal(r.data.items.same, 1)
  assert.equal(r.data.rows[0].warnings.length, 1)
  await imp([{ ...row, sizes: '12oz=95; 16oz=125; 22oz=150' }])
  item = await get()
  assert.equal(item.price, 95)
  assert.deepEqual(item.sizes.slice(0, 2).map(s => s._id), ids)
  assert.ok(item.sizes[2]._id)
  await imp([{ ...row, price: 70, sizes: 'Wala', options: 'Wala' }])
  item = await get()
  assert.deepEqual([item.price, item.sizes.length, item.options.length], [70, 0, 0])
})

test('cash advance: kaha, bayad, kaltas sa sahod, gastos at limitasyon ng role', async () => {
  const reg = await register({ businessName: 'Bale Kainan', businessType: 'kainan' })
  const { token } = reg.data
  const main = reg.data.branches[0]._id
  const b2 = (await addBranch(token, { name: 'Branch Dos' })).data._id
  for (const [username, role, br] of [['kahera', 'Cashier', main], ['mgr2', 'Manager', b2]]) {
    await api('POST', '/users', { token, body: { username, password: 'secret123', role, branches: [br] } })
  }
  const login = u => api('POST', '/auth/login', { body: { store: 'bale-kainan', username: u, password: 'secret123' } }).then(r => r.data.token)
  const cTok = await login('kahera')
  const m2Tok = await login('mgr2')
  const mk = body => api('POST', '/employees', { token, body }).then(r => r.data)
  const ana = await mk({ name: 'Ana', branch: main, dailyRate: 600 })
  const ben = await mk({ name: 'Ben', branch: main })
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
  const yesterday = new Date(Date.now() - 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })

  const add = (body, t = token, branch = main) => api('POST', '/advances', { token: t, branch, body: { employee: ana._id, kind: 'Advance', ...body } })
  const pay = (body, t, branch) => add({ kind: 'Payment', ...body }, t, branch)
  const list = (t = token, branch = main, q = `?from=${yesterday}`) => api('GET', `/advances${q}`, { token: t, branch }).then(r => r.data)
  const bal = async (e = ana) => (await list()).employees.find(x => x._id === e._id).balance
  const kaha = async () => (await api('GET', '/cash/ledger', { token, branch: main })).data

  await api('POST', '/cash/open', { token, branch: main, body: { openingCash: 1000 } })

  // Mga hindi tinatanggap
  for (const bad of [{ amount: 0 }, { amount: -5 }, { amount: 'x' }, { amount: 5, kind: 'Iba' }, { amount: 5, kind: 'constructor' }, { amount: 5, source: 'Salary' },
    { amount: 5, method: 'Bitcoin' }, { amount: 5, date: '2999-01-01' }, { amount: 5, employee: 'x' }]) {
    assert.equal((await add(bad)).status, 400, JSON.stringify(bad))
  }
  assert.equal((await pay({ amount: 5 })).status, 400) // walang utang

  // Cashier: galing sa kaha, ngayong araw lang, walang nakikitang utang
  const first = await add({ amount: 300, remarks: 'Pang-gamot' }, cTok)
  assert.equal(first.status, 201, JSON.stringify(first.data))
  assert.equal(first.data.balance, undefined)
  assert.equal((await add({ amount: 5, date: yesterday }, cTok)).status, 400)
  assert.equal((await add({ amount: 5, source: 'Old' }, cTok)).status, 403)
  assert.equal((await pay({ amount: 5, source: 'Salary' }, cTok)).status, 403)
  const cView = await list(cTok)
  assert.equal(cView.rows.length, 1)
  assert.ok(cView.employees.every(e => e.balance === undefined))
  assert.equal(cView.totals.outstanding, undefined)
  assert.equal((await api('DELETE', `/advances/${first.data._id}`, { token: cTok, branch: main })).status, 403)
  // Ibang branch at ibang tindahan
  assert.equal((await add({ amount: 5 }, cTok, b2)).status, 403)
  assert.equal((await pay({ amount: 5, source: 'Salary' }, m2Tok, b2)).status, 403)
  assert.equal((await api('DELETE', `/advances/${first.data._id}`, { token: m2Tok, branch: b2 })).status, 404)
  const other = (await register({ businessName: 'Ibang Bale' })).data
  assert.equal((await add({ amount: 5 }, other.token, other.branches[0]._id)).status, 404)

  // E-wallet, may-ari at dating utang: hindi bawas sa cash
  await add({ amount: 200, method: 'GCash' })
  await add({ amount: 100, source: 'Owner' })
  await add({ amount: 400, source: 'Old', date: yesterday })
  assert.equal(await bal(), 1000)
  let k = await kaha()
  assert.deepEqual([k.summary.advanceOut, k.summary.advanceIn, k.summary.expected], [300, 0, 700])
  assert.equal(k.wallets.find(w => w.method === 'GCash').net, -200)
  assert.equal(k.timeline.filter(t => t.kind === 'Advance').length, 2)

  // Ibinalik sa kaha (Cashier), kaltas sa sahod (Owner)
  assert.equal((await pay({ amount: 50 }, cTok)).status, 201)
  assert.equal((await pay({ amount: 951 })).status, 400)
  const cut = await pay({ amount: 450, source: 'Salary' })
  assert.equal(cut.data.balance, 500)
  k = await kaha()
  assert.equal(k.summary.expected, 750) // walang galaw ang kaltas
  // Sabay-sabay na bayad: hindi bababa sa zero ang utang
  const race = await Promise.all([1, 2, 3].map(() => pay({ amount: 300, source: 'Salary' })))
  assert.ok(race.filter(r => r.status === 201).length <= 1)
  assert.ok(await bal() >= 0)
  for (const r of race) if (r.status === 201) await api('DELETE', `/advances/${r.data._id}`, { token })
  assert.equal(await bal(), 500)

  // Ang kaltas lang ang gastos
  await api('PUT', '/attendance', { token, branch: main, body: { entries: [{ employee: ana._id, status: 'Present' }] } })
  const rep = (await api('GET', `/reports/summary?from=${yesterday}&to=${today}`, { token, branch: main })).data
  assert.deepEqual([rep.expenses.total, rep.expenses.fromStore, rep.profit, rep.owner.in], [450, 0, -450, 100])
  assert.deepEqual(rep.expenses.byCategory, [{ category: 'Sahod', amount: 450 }])
  assert.deepEqual(rep.advances, { given: 600, deducted: 450, paid: 50 })
  const exp = (await api('GET', '/expenses', { token, branch: main })).data
  assert.deepEqual(exp.map(e => [e.paidFrom, e.amount]), [['Advance', 450]])
  assert.equal((await api('GET', '/expenses', { token: cTok, branch: main })).data.length, 0)
  const row = (await api('GET', '/attendance/summary', { token, branch: main })).data.rows.find(r => r.employee.name === 'Ana')
  assert.deepEqual([row.estimatedPay, row.deducted, row.netPay, row.advanceBalance], [600, 450, 150, 500])

  // Sarado ang kaha: bawal ang cash, pwede ang kaltas
  const expected = (await kaha()).summary.expected
  await api('POST', '/cash/close', { token, branch: main, body: { countedCash: expected } })
  assert.equal((await add({ amount: 5 })).status, 400)
  assert.equal((await api('DELETE', `/advances/${first.data._id}`, { token })).status, 400)
  const last = await pay({ amount: 500, source: 'Salary' })
  assert.equal(last.data.balance, 0)
  await api('POST', '/cash/reopen', { token, branch: main, body: {} })
  // Hindi mabubura ang advance na nabayaran na
  assert.equal((await api('DELETE', `/advances/${first.data._id}`, { token })).status, 400)
  assert.equal((await api('DELETE', `/advances/${last.data._id}`, { token })).status, 200)
  assert.equal((await api('DELETE', `/advances/${first.data._id}`, { token })).status, 200)
  assert.equal(await bal(), 200)
  assert.equal((await kaha()).summary.expected, 1050)
  const logs = (await api('GET', '/audit?action=advance.delete', { token, branch: main })).data.logs
  assert.equal(logs.filter(l => l.amount === 300).length, 1)

  // Empleyadong may advance: hindi mabubura; kapag umalis na, makikita pa rin ang utang at pwedeng magbayad
  await add({ employee: ben._id, amount: 80 })
  assert.equal((await api('DELETE', `/employees/${ben._id}`, { token })).status, 400)
  await api('PUT', `/employees/${ben._id}`, { token, body: { isActive: false } })
  assert.equal(await bal(ben), 80)
  assert.equal((await add({ employee: ben._id, amount: 5 })).status, 400)
  assert.equal((await pay({ employee: ben._id, amount: 80 })).status, 201)
  assert.ok(!(await list()).employees.some(e => e._id === ben._id))
})
