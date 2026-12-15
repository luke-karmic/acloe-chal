// Checks for the backend challenge. Node 18 or newer, no packages.
//   node check.js http://localhost:3000          Step 1: five checks, pass or fail
//   node check.js http://localhost:3000 --real   Step 2: what the live system sends, and what your API answered
const crypto = require('crypto')

const BASE = (process.argv[2] || '').replace(/\/$/, '')
const REAL = process.argv.includes('--real')
const SECRET = 'whsec_challenge_secret'
if (!/^https?:\/\//.test(BASE)) { console.log('Usage: node check.js http://localhost:3000 [--real]'); process.exit(1) }

const now = () => Math.floor(Date.now() / 1000)
const hmac = (secret, t, raw) => crypto.createHmac('sha256', secret).update(t + '.' + raw).digest('hex')
const header = (t, raw) => 't=' + t + ',v1=' + hmac(SECRET, t, raw)
let n = 0
const eventId = () => 'evt_' + Date.now() + '_' + ++n

async function call(method, path, raw, headers) {
  try {
    const res = await fetch(BASE + path, { method, headers: Object.assign(raw === undefined ? {} : { 'content-type': 'application/json' }, headers), body: raw, signal: AbortSignal.timeout(8000) })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch (e) { /* not JSON */ }
    return { status: res.status, json }
  } catch (e) {
    return { status: 0, json: null, error: e.name === 'TimeoutError' ? 'no answer in 8 seconds' : 'could not connect' }
  }
}
const newOrder = (amount, headers) => call('POST', '/orders', JSON.stringify({ customerName: 'Test Customer', email: 'test.customer@mail.example', amount, currency: 'GBP' }), headers)
const getOrder = (id) => call('GET', '/orders/' + encodeURIComponent(id))
const statusOf = async (id) => { const r = await getOrder(id); return r.json && r.json.status ? r.json.status : 'unreadable (' + r.status + ')' }
const event = (type, orderRef, amount, created) => ({ id: eventId(), type, created: created || now(), data: { orderRef: String(orderRef), amount, currency: 'GBP' } })
const deliver = (raw, sig) => call('POST', '/webhooks/payments', raw, sig === null ? {} : { 'brindlepay-signature': sig })
const show = (r) => (r.status === 0 ? r.error : String(r.status))

async function stepOne() {
  const results = []
  const check = (name, ok, detail) => { results.push(ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '   (' + detail + ')')) }

  const created = await newOrder(24.5)
  const id = created.json && created.json.id
  check('1. POST /orders makes a pending order', created.status === 201 && id !== undefined && created.json.status === 'pending', 'got ' + show(created) + ' ' + JSON.stringify(created.json))

  const read = id === undefined ? { status: 0, error: 'no order id' } : await getOrder(id)
  const missing = await getOrder('99999999')
  check('2. GET /orders/:id returns it, and 404 for an unknown id', read.status === 200 && read.json && String(read.json.id) === String(id) && missing.status === 404, 'got ' + show(read) + ' and ' + show(missing))

  const noEmail = await call('POST', '/orders', JSON.stringify({ customerName: 'Test Customer', amount: 10, currency: 'GBP' }))
  const negative = await call('POST', '/orders', JSON.stringify({ customerName: 'Test Customer', email: 'test.customer@mail.example', amount: -5, currency: 'GBP' }))
  const bad = (r) => r.status === 400 || r.status === 422
  check('3. POST /orders refuses a missing email and a negative amount', bad(noEmail) && bad(negative), 'got ' + show(noEmail) + ' and ' + show(negative))

  if (id !== undefined) {
    const raw = JSON.stringify(event('payment.succeeded', id, 2450))
    const hook = await deliver(raw, header(now(), raw))
    const after = await statusOf(id)
    check('4. A signed payment.succeeded makes the order paid', hook.status >= 200 && hook.status < 300 && after === 'paid', 'webhook answered ' + show(hook) + ', order is ' + after)
  } else check('4. A signed payment.succeeded makes the order paid', false, 'no order to pay')

  const second = await newOrder(12)
  const id2 = second.json && second.json.id
  if (id2 !== undefined) {
    const raw = JSON.stringify(event('payment.succeeded', id2, 1200))
    const t = now()
    const hook = await deliver(raw, 't=' + t + ',v1=' + hmac('whsec_wrong_secret', t, raw))
    const after = await statusOf(id2)
    check('5. A wrong signature is refused and the order stays pending', hook.status >= 400 && hook.status < 500 && after === 'pending', 'webhook answered ' + show(hook) + ', order is ' + after)
  } else check('5. A wrong signature is refused and the order stays pending', false, 'no order')

  console.log('\nStep 1: ' + results.filter(Boolean).length + ' of ' + results.length + ' passed.')
}

async function real() {
  const line = (name, text) => console.log(name.padEnd(52) + text)
  const order = async (amount) => { const r = await newOrder(amount); return r.json ? r.json.id : undefined }
  console.log('What the live system sent, and what your API answered. Nothing here says pass or fail.\n')

  let id = await order(58)
  let raw = JSON.stringify(event('payment.succeeded', id, 5800))
  let sig = header(now(), raw)
  const first = await deliver(raw, sig)
  const again = await deliver(raw, sig)
  line('A. The same event delivered twice', 'first ' + show(first) + ', second ' + show(again) + ', order is ' + (await statusOf(id)))

  id = await order(31)
  raw = '{ "data": { "currency": "GBP", "amount": 3100, "orderRef": "' + id + '" },\n  "created": ' + now() + ', "type": "payment.succeeded", "id": "' + eventId() + '" }'
  line('B. An event with spaces and another key order', show(await deliver(raw, header(now(), raw))) + ', order is ' + (await statusOf(id)))

  id = await order(19.99)
  raw = JSON.stringify(event('payment.succeeded', id, 1999))
  line('C. An order of 19.99 paid with 1999 pence', show(await deliver(raw, header(now(), raw))) + ', order is ' + (await statusOf(id)))

  for (const [label, age] of [['D. A retry signed 6 minutes ago', 360], ['E. A retry signed 2 hours ago', 7200]]) {
    id = await order(45)
    const t = now() - age
    raw = JSON.stringify(event('payment.succeeded', id, 4500, t))
    line(label, show(await deliver(raw, header(t, raw))) + ', order is ' + (await statusOf(id)))
  }

  id = await order(120)
  const paidAt = now()
  raw = JSON.stringify(event('payment.succeeded', id, 12000, paidAt))
  const ok = await deliver(raw, header(now(), raw))
  raw = JSON.stringify(event('payment.failed', id, 12000, paidAt - 30))
  const late = await deliver(raw, header(now(), raw))
  line('F. A failed event from before the success, late', 'success ' + show(ok) + ', failed ' + show(late) + ', order is ' + (await statusOf(id)))

  id = await order(58)
  raw = JSON.stringify(event('payment.succeeded', id, 6000))
  line('G. 6000 pence paid for an order of 58.00', show(await deliver(raw, header(now(), raw))) + ', order is ' + (await statusOf(id)))

  raw = JSON.stringify(event('payment.succeeded', '99999999', 5000))
  line('H. A payment for an order that does not exist', show(await deliver(raw, header(now(), raw))))

  id = await order(75)
  raw = JSON.stringify(event('payment.succeeded', id, 7500))
  let t = now()
  line('I. Two signatures, the second one right', show(await deliver(raw, 't=' + t + ',v1=' + hmac('whsec_old_secret', t, raw) + ',v1=' + hmac(SECRET, t, raw))) + ', order is ' + (await statusOf(id)))

  id = await order(40)
  raw = JSON.stringify(event('refund.created', id, 4000))
  const refund = await deliver(raw, header(now(), raw))
  raw = JSON.stringify(event('payment.disputed', id, 4000))
  const unknown = await deliver(raw, header(now(), raw))
  line('J. A refund, then a type not in the notes', 'refund ' + show(refund) + ', unknown type ' + show(unknown) + ', order is ' + (await statusOf(id)))

  const key = 'checkout-' + Date.now()
  const pair = await Promise.all([newOrder(64, { 'idempotency-key': key }), newOrder(64, { 'idempotency-key': key })])
  const ids = pair.map((r) => (r.json ? r.json.id : undefined))
  line('K. The same checkout sent twice at once', 'answers ' + pair.map(show).join(' and ') + ', order ids ' + ids.join(' and ') + (ids[0] !== undefined && String(ids[0]) === String(ids[1]) ? ' (one order)' : ' (two orders)'))

  raw = JSON.stringify(event('payment.succeeded', id, 4000))
  const noSig = await deliver(raw, null)
  const notJson = await deliver('{"id": "evt_broken', header(now(), '{"id": "evt_broken'))
  const garbled = await deliver(raw, 'v1=,t=')
  const alive = await getOrder(id)
  line('L. No signature, a broken body, a garbled header', show(noSig) + ', ' + show(notJson) + ', ' + show(garbled) + '; afterwards GET /orders answers ' + show(alive))
}

;(REAL ? real() : stepOne()).catch((e) => { console.log('The check itself failed: ' + e.message); process.exit(1) })
