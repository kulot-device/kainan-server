import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { keepAwakeUrl, startKeepAwake } from '../utils/keepAwake.js'

test('keep-awake: sa Render lang, at pwedeng patayin', () => {
  assert.equal(keepAwakeUrl({}), null)
  assert.equal(keepAwakeUrl({ RENDER_EXTERNAL_URL: 'https://x.onrender.com/' }), 'https://x.onrender.com/api/health')
  assert.equal(keepAwakeUrl({ RENDER_EXTERNAL_URL: 'https://x.onrender.com', KEEP_AWAKE: 'OFF' }), null)
  assert.equal(startKeepAwake({ url: null }), null)
})

test('keep-awake: paulit-ulit, at sumusubok ulit kapag pumalya', async () => {
  const hits = []
  const srv = http.createServer((req, res) => { hits.push(req.url); res.statusCode = hits.length === 1 ? 502 : 200; res.end('{}') })
  await new Promise(resolve => srv.listen(0, resolve))
  const stop = startKeepAwake({ url: `http://127.0.0.1:${srv.address().port}/api/health`, every: 200, retry: 50 })
  await new Promise(resolve => setTimeout(resolve, 700))
  stop()
  const n = hits.length
  assert.ok(n >= 3 && n <= 5, `bilang: ${n}`)
  assert.ok(hits.every(u => u === '/api/health'))
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal(hits.length, n, 'tumigil')
  srv.closeAllConnections(); srv.close()
})
