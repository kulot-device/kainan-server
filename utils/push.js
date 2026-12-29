import * as webpush from 'web-push'
import PushSubscription from '../models/PushSubscription.js'
import { getSetting, setSetting } from '../models/PlatformSetting.js'

/*
| Web push sa Super Admin (bagong registration, login ng tindahan, bagong bayad).
| VAPID keys: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY sa .env; kung wala,
| kusang ginagawa at sine-save sa database (para pareho pa rin pag nag-restart).
| Hindi kailanman nagpapabagal o nagpapabagsak ng request ang push.
*/
// Tinatanggihan ng Apple (403 BadJwtToken) kapag hindi totoong domain ang nagpadala
const SUBJECT = 'https://kainan.rdtsystems.fyi'
let vapidPromise = null
// Para sa tests: palitan ang tagapadala
let sender = (sub, payload) => webpush.sendNotification(sub, payload, { TTL: 3600 })
export function setPushSender (fn) { sender = fn }

export function getVapid () {
  if (!vapidPromise) {
    vapidPromise = (async () => {
      let pub = process.env.VAPID_PUBLIC_KEY
      let priv = process.env.VAPID_PRIVATE_KEY
      if (!pub || !priv) {
        const saved = await getSetting('vapid', null)
        if (saved?.publicKey && saved?.privateKey) {
          ({ publicKey: pub, privateKey: priv } = saved)
        } else {
          const k = webpush.generateVAPIDKeys()
          await setSetting('vapid', k)
          pub = k.publicKey; priv = k.privateKey
        }
      }
      webpush.setVapidDetails(process.env.VAPID_SUBJECT || SUBJECT, pub, priv)
      return { publicKey: pub }
    })().catch(err => { vapidPromise = null; throw err })
  }
  return vapidPromise
}

const timeNow = () => new Date().toLocaleTimeString('en-PH', {
  hour: 'numeric', minute: '2-digit', hour12: true, timeZone: process.env.APP_TIMEZONE || 'Asia/Manila'
})

/*
| kind: 'registrations' | 'logins' | 'payments' (o 'test' para sa iisang endpoint)
| payload: { title, body, url, tag }
*/
export async function notifySuperAdmins (kind, payload, { endpoint } = {}) {
  try {
    await getVapid()
    const filter = endpoint ? { endpoint } : { [`prefs.${kind}`]: { $ne: false } }
    const subs = await PushSubscription.find(filter).lean()
    if (!subs.length) return 0
    const data = JSON.stringify({ tag: kind, url: '/superadmin', ...payload })
    let sent = 0
    await Promise.all(subs.map(async s => {
      try {
        await sender({ endpoint: s.endpoint, keys: s.keys }, data)
        sent++
        await PushSubscription.updateOne({ _id: s._id }, { lastSentAt: new Date() })
      } catch (err) {
        // 404/410 = wala na ang subscription (na-uninstall, na-clear) → burahin
        if (err?.statusCode === 404 || err?.statusCode === 410) await PushSubscription.deleteOne({ _id: s._id })
        else console.warn('[push]', err?.statusCode || '', err?.message, String(err?.body || '').slice(0, 200))
      }
    }))
    return sent
  } catch (err) {
    console.warn('[push] hindi naipadala:', err.message)
    return 0
  }
}

// Fire-and-forget: hindi hinihintay ng request
export function alertLogin (tenant, user) {
  notifySuperAdmins('logins', {
    title: `🔑 ${tenant.name}`,
    body: `${user.name || user.username} (${user.role}) nag-login · ${timeNow()}`,
    url: '/superadmin?tab=activity'
  })
}

export function alertRegistration (tenant, owner) {
  notifySuperAdmins('registrations', {
    title: `✨ Bagong registration: ${tenant.name}`,
    body: `${[owner.name, tenant.contactNumber].filter(Boolean).join(' · ')} · ${timeNow()}. Hinihintay ang approval mo.`,
    tag: `registration-${tenant._id}`,
    url: '/superadmin?tab=registrations'
  })
}

export function alertPayment (tenant, p) {
  notifySuperAdmins('payments', {
    title: `💳 Bagong bayad: ${tenant.name}`,
    body: `₱${Number(p.amount).toLocaleString('en-PH', { minimumFractionDigits: 2 })} · ${p.method}${p.referenceNumber ? ` #${p.referenceNumber}` : ''} · ${p.months} buwan`,
    url: '/superadmin/billing'
  })
}

export function alertExpansion (tenant, label, fee) {
  notifySuperAdmins('payments', {
    title: `🏪 Hiling: ${tenant.name}`,
    body: `${label} · +₱${Number(fee).toLocaleString('en-PH')}/buwan. Hinihintay ang approval mo.`,
    tag: 'expansions',
    url: '/superadmin?tab=expansions'
  })
}
