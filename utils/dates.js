const TZ = () => process.env.APP_TIMEZONE || 'Asia/Manila'

// YYYY-MM-DD ng isang Date sa APP_TIMEZONE
export function toBusinessDate (date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ(),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date)
}

export function isValidDateKey (s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s))
}

// Listahan ng YYYY-MM-DD mula `from` hanggang `to` (inclusive)
export function dateRange (from, to) {
  const out = []
  const d = new Date(`${from}T00:00:00Z`)
  const end = new Date(`${to}T00:00:00Z`)
  while (d <= end && out.length < 1000) {
    out.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}

// YYYY-MM-DD + n araw
export function addDays (dateKey, n) {
  const d = new Date(`${dateKey}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

// YYYY-MM-DD + n buwan (Ene 31 + 1 buwan → Peb 28/29)
export function addMonths (dateKey, n) {
  const [y, m, d] = dateKey.split('-').map(Number)
  const target = new Date(Date.UTC(y, m - 1 + n, 1))
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  target.setUTCDate(Math.min(d, last))
  return target.toISOString().slice(0, 10)
}

// Bilang ng araw mula `from` hanggang `to` (negatibo kung lumipas na)
export function daysBetween (from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000)
}
