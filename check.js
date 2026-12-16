import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import zlib from 'node:zlib'

const MAX = 1_500_000
const blocked = new net.BlockList()
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) blocked.addSubnet(a, n, 'ipv4')

// Only public addresses, so the tool cannot be used to reach private networks.
export function isPublic(ip) {
  if (net.isIPv4(ip)) return !blocked.check(ip, 'ipv4')
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  if (m) return isPublic(m[1])
  return net.isIPv6(ip) && /^[23]/.test(ip) // global unicast 2000::/3
}

// The address that is checked here is the same one the socket connects to.
function lookup(host, options, done) {
  dns.lookup(host, { ...options, all: true }, (err, list) => {
    if (err) return done(err)
    if (!list.length || !list.every((x) => isPublic(x.address))) return done(Object.assign(new Error('private'), { code: 'PRIVATE' }))
    return options.all ? done(null, list) : done(null, list[0].address, list[0].family)
  })
}

export function parseUrl(text) {
  let t = String(text || '').trim()
  if (!t || t.length > 2000) return null
  if (!/^https?:\/\//i.test(t)) t = 'https://' + t
  try {
    const u = new URL(t)
    const host = u.hostname.replace(/^\[|\]$/g, '')
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || (u.port && !['80', '443'].includes(u.port))) return null
    if (net.isIP(host) ? !isPublic(host) : !/\.[a-z0-9-]{2,}$/i.test(host)) return null
    u.hash = ''
    return u
  } catch { return null }
}

export function get(u, look = lookup) {
  return new Promise((ok, no) => {
    const tls = u.protocol === 'https:'
    const req = (tls ? https : http).get(u, { lookup: look, agent: false, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ArdhamAI/2.0)', Accept: 'text/html,*/*;q=0.5', 'Accept-Language': 'en-IN,en', 'Accept-Encoding': 'gzip, br' } }, (res) => {
      const cert = tls ? res.socket.getPeerCertificate() : null
      const out = { status: res.statusCode, headers: res.headers, certEnds: cert?.valid_to || null, html: '' }
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.destroy(); return ok(out) }
      const enc = res.headers['content-encoding']
      const body = enc === 'gzip' ? res.pipe(zlib.createGunzip()) : enc === 'br' ? res.pipe(zlib.createBrotliDecompress()) : res
      const parts = []; let size = 0, finished = false
      const finish = () => { if (finished) return; finished = true; out.html = Buffer.concat(parts).toString('utf8'); res.destroy(); ok(out) }
      body.on('data', (c) => { parts.push(c); size += c.length; if (size > MAX) finish() })
      body.on('end', finish); body.on('error', finish)
      // A dropped connection ends the unzip stream too; a normal close must not cut it short.
      res.on('error', finish); res.on('close', () => { if (!res.complete) finish() })
    })
    const timer = setTimeout(() => req.destroy(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })), 9000)
    req.on('close', () => clearTimeout(timer)); req.on('error', no)
  })
}

export async function load(u) {
  const start = u.href
  for (let hop = 0; hop < 6; hop++) {
    const r = await get(u)
    if (r.status >= 300 && r.status < 400 && r.headers.location) {
      const next = parseUrl(new URL(r.headers.location, u).href)
      if (!next) throw Object.assign(new Error('private'), { code: 'PRIVATE' })
      u = next; continue
    }
    return { ...r, url: u, start }
  }
  throw new Error('redirects')
}

const TRACKERS = { 'google-analytics.com': 'Google Analytics', 'googletagmanager.com': 'Google Tag Manager', 'doubleclick.net': 'Google Ads', 'googlesyndication.com': 'Google Ads', 'connect.facebook.net': 'Facebook Pixel', 'facebook.com/tr': 'Facebook Pixel', 'hotjar.com': 'Hotjar', 'clarity.ms': 'Microsoft Clarity', 'mixpanel.com': 'Mixpanel', 'segment.com': 'Segment', 'analytics.tiktok.com': 'TikTok', 'snap.licdn.com': 'LinkedIn', 'criteo.': 'Criteo', 'taboola.com': 'Taboola', 'outbrain.com': 'Outbrain', 'clevertap': 'CleverTap', 'moengage': 'MoEngage', 'appsflyer': 'AppsFlyer', 'branch.io': 'Branch' }
export const trackers = (html) => [...new Set(Object.entries(TRACKERS).filter(([k]) => html.includes(k)).map(([, v]) => v))]

const decode = (t) => t.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, k) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' })[k]).replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(+n) } catch { return '' } })
export function read(html) {
  const attr = (tag, k) => decode((new RegExp(`\\b${k}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag) || []).slice(1).find((x) => x !== undefined) || '')
  const metas = html.match(/<meta\b[^>]*>/gi) || []
  const meta = (name) => { const m = metas.find((x) => [attr(x, 'name'), attr(x, 'property')].some((v) => v.toLowerCase() === name)); return m ? attr(m, 'content').trim() : '' }
  const text = decode(html.replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
  return {
    title: decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || meta('og:title')).replace(/\s+/g, ' ').trim().slice(0, 200),
    description: (meta('description') || meta('og:description')).slice(0, 500),
    text: text.slice(0, 14000),
    asksPassword: /<input\b[^>]*type\s*=\s*["']?password/i.test(html),
  }
}

const TWO_LEVEL = /\.(?:co|com|org|net|gov|nic|ac|edu|gen|firm|ind|res)\.[a-z]{2}$/i
export const baseDomain = (h) => h.split('.').slice(TWO_LEVEL.test(h) ? -3 : -2).join('.')

// Asks the registry itself. IANA's list says which registry runs each ending (.com, .shop ...).
let registries
const json = async (u) => {
  const r = await fetch(u, { signal: AbortSignal.timeout(7000), headers: { Accept: 'application/rdap+json, application/json', 'User-Agent': 'ArdhamAI/2.0' } })
  if (!r.ok) throw new Error(`${new URL(u).hostname} ${r.status}`)
  return r.json()
}
export async function domainAge(host) {
  const name = baseDomain(host), tld = name.split('.').pop()
  try {
    registries ||= (await json('https://data.iana.org/rdap/dns.json')).services
    const base = registries.find(([tlds]) => tlds.includes(tld))?.[1].find((u) => u.startsWith('https'))
    if (!base) return null
    const at = (await json(`${base.replace(/\/?$/, '/')}domain/${encodeURIComponent(name)}`)).events?.find((e) => e.eventAction === 'registration')?.eventDate
    const days = Math.floor((Date.now() - Date.parse(at)) / 864e5)
    return Number.isFinite(days) ? { registered: at.slice(0, 10), days } : null
  } catch (e) { console.error('domain age', name, e.message); return null }
}

// Facts only. "good" is not a promise that a site is safe.
export function signals({ url, start, status, certEnds, html }, page, age) {
  const s = [], add = (level, text) => s.push({ level, text })
  url.protocol === 'https:' ? add('good', 'HTTPS undi: data dongilinchakunda encrypt avutundi') : add('bad', 'HTTPS ledu: password, card details ivvakandi')
  if (certEnds) { const d = Math.floor((Date.parse(certEnds) - Date.now()) / 864e5); if (d < 7) add('warn', `SSL certificate ${d} rojullo aipotundi`) }
  if (age) age.days < 90 ? add('bad', `Domain kotthadi: ${age.days} rojule ayyindi. Jagratha`) : age.days < 365 ? add('warn', `Domain vayasu ${Math.floor(age.days / 30)} nelalu`) : add('good', `Domain vayasu ${Math.floor(age.days / 365)} samvatsaralu (${age.registered})`)
  else add('info', 'Domain vayasu teliyaledu')
  if (baseDomain(new URL(start).hostname) !== baseDomain(url.hostname)) add('warn', `Link vere site ki teesukellindi: ${url.hostname}`)
  if (url.hostname.includes('xn--')) add('bad', 'Peru lo vere bhasha aksharalu unnayi. Nakili site avvochu')
  if (net.isIP(url.hostname)) add('bad', 'Peru badulu number (IP) undi. Nammaku')
  if (page.asksPassword) add('info', 'Ee page password adugutundi. Address sari aa ani chudandi')
  const t = trackers(html); add(t.length > 3 ? 'warn' : 'info', t.length ? `Trackers ${t.length}: ${t.join(', ')}` : 'Telisina trackers kanipinchaledu')
  if (status >= 400) add('warn', `Site ${status} error ichindi, page motham chadavaledu`)
  if (page.text.length < 200) add('info', 'Page lo text takkuva dorikindi (app laanti site avvochu)')
  return s
}
