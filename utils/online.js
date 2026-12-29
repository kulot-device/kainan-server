/*
| "Online ngayon" sa Super Admin (hinango sa Retail). WALANG database write.
| Ang bukas na app ay nagpo-poll ng /api/notices kada 60s, kaya online ang may
| request sa huling 2.5 minuto. Nabubura pag-restart; babalik sa susunod na poll.
*/
const WINDOW_MS = 150 * 1000
const seen = new Map() // userId → { tenantId, username, role, at }

export function touchOnline (user) {
  seen.set(String(user._id), { tenantId: String(user.tenant), username: user.username, role: user.role, at: Date.now() })
}

// { [tenantId]: [{ username, role, lastSeen }] } — Owner muna
export function onlineByTenant (now = Date.now()) {
  const out = {}
  for (const [id, s] of seen) {
    if (s.at < now - WINDOW_MS) { seen.delete(id); continue }
    (out[s.tenantId] ||= []).push({ username: s.username, role: s.role, lastSeen: new Date(s.at) })
  }
  for (const list of Object.values(out)) {
    list.sort((a, b) => (b.role === 'Owner') - (a.role === 'Owner') || a.username.localeCompare(b.username))
  }
  return out
}
