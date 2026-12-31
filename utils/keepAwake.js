/*
| Para hindi matulog ang libreng Render (natutulog kapag 15 minutong walang bumibisita):
| binibisita ng server ang sariling public address kada 12 minuto (may palugit bago ang 15).
|  - Sa Render lang (RENDER_EXTERNAL_URL ay kusang inilalagay ng Render)
|  - KEEP_AWAKE=off para patayin
| Hindi nito magigising ang server na tulog na; ang unang bibisita ang gigising.
*/
const EVERY_MS = 12 * 60 * 1000
const RETRY_MS = 20 * 1000 // bago umabot sa 15 minuto

export function keepAwakeUrl (env = process.env) {
  if (/^(off|false|0|no)$/i.test(String(env.KEEP_AWAKE || '').trim())) return null
  const base = String(env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '')
  return /^https?:\/\//.test(base) ? `${base}/api/health` : null
}

export async function ping (url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  await res.arrayBuffer()
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
}

// Ibinabalik ang pampatigil; null kapag hindi kailangan
export function startKeepAwake ({ url = keepAwakeUrl(), every = EVERY_MS, retry = RETRY_MS } = {}) {
  if (!url) return null
  let again
  const timer = setInterval(() => {
    ping(url).catch(() => {
      again = setTimeout(() => ping(url).catch(e => console.warn('⏰ Hindi umabot ang keep-awake ping:', e.message)), retry)
      again.unref()
    })
  }, every)
  timer.unref()
  console.log(`⏰ Keep-awake: kada ${Math.round(every / 60000)} minuto`)
  return () => { clearInterval(timer); clearTimeout(again) }
}
