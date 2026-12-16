import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import zlib from 'node:zlib'
import { parseUrl, isPublic, read, trackers, baseDomain, signals, load, get } from '../check.js'

test('links', () => {
  assert.equal(parseUrl('example.com').href, 'https://example.com/')
  for (const x of ['', 'http://localhost', 'http://127.0.0.1', 'http://169.254.169.254/x', 'http://[::1]/', 'ftp://a.com', 'http://2130706433', 'https://a.com:8080', 'https://u:p@a.com', 'http://[::ffff:10.0.0.1]/']) assert.equal(parseUrl(x), null, x)
})
test('public addresses', () => {
  for (const x of ['8.8.8.8', '2404:6800::1', '::ffff:8.8.8.8']) assert.ok(isPublic(x), x)
  for (const x of ['10.1.1.1', '172.20.0.1', '192.168.1.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) assert.ok(!isPublic(x), x)
})
test('names that resolve to a private address are refused', async () => {
  await assert.rejects(load(new URL('http://localhost/')), { code: 'PRIVATE' })
})
test('page reading', () => {
  const p = read(`<title>A &amp; B</title><meta content="it's fine" name="description"><script>var x="hidden"</script><p>Hello</p><input type=password>`)
  assert.deepEqual([p.title, p.description, p.asksPassword], ['A & B', "it's fine", true])
  assert.ok(p.text.includes('Hello') && !p.text.includes('hidden'))
  assert.deepEqual(trackers('src="https://www.googletagmanager.com/gtag/js"'), ['Google Tag Manager'])
  assert.equal(baseDomain('www.sbi.co.in'), 'sbi.co.in'); assert.equal(baseDomain('a.b.example.com'), 'example.com')
})
test('signals', () => {
  const s = signals({ url: new URL('http://new.com/'), start: 'https://old.com/', status: 200, html: '' }, read(''), { days: 5, registered: '2026-12-01' })
  assert.equal(s.filter((x) => x.level === 'bad').length, 2); assert.ok(s.some((x) => x.text.includes('vere site')))
})

test('compressed pages are read to the end', async () => {
  const page = '<title>Mee Bazar</title>' + 'x'.repeat(300000) + 'END'
  for (const [enc, zip] of [['br', zlib.brotliCompressSync], ['gzip', zlib.gzipSync], ['', (x) => x]]) {
    const s = http.createServer((q, r) => { if (enc) r.setHeader('content-encoding', enc); r.end(zip(Buffer.from(page))) }).listen(0, '127.0.0.1')
    await new Promise((ok) => s.once('listening', ok))
    const r = await get(new URL(`http://127.0.0.1:${s.address().port}/`))
    assert.ok(r.html.endsWith('END') && r.html.length === page.length, enc); s.close()
  }
})
