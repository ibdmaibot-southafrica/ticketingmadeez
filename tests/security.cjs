const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const ts = require('typescript')
const crypto = require('node:crypto')
const source = ts.transpileModule(fs.readFileSync('lib/security.ts', 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText
const loaded = new Module(
  require('node:path').resolve('lib/security.ts'),
  module,
)
loaded.paths = module.paths
loaded._compile(source, 'security.cjs')
const {
  signSession,
  readSession,
  planFromPayload,
  verifyWebhook,
  decryptContext,
} = loaded.exports
process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex')
test('session requires valid signature and expiry', () => {
  const session = {
    locationId: 'tenant-a',
    userId: 'user-a',
    role: 'admin',
    exp: Date.now() + 60000,
  }
  const token = signSession(session)
  assert.deepEqual(readSession(token), session)
  assert.equal(readSession(token + 'x'), null)
  const [data, sig] = token.split('.')
  const other = Buffer.from(
    JSON.stringify({ ...session, locationId: 'tenant-b' }),
  ).toString('base64url')
  assert.equal(readSession(other + '.' + sig), null)
  assert.equal(
    readSession(signSession({ ...session, exp: Date.now() - 1 })),
    null,
  )
  assert.equal(readSession(), null)
})
test('billing maps exact live plan IDs and never grants unknown plans', () => {
  assert.equal(planFromPayload({ planId: '6a5ef2612c2a60b52316bb9d' }), 'paid')
  assert.equal(
    planFromPayload({ planId: '6a5f7ea52c2a60124d3ef51a' }),
    'enterprise',
  )
  assert.equal(planFromPayload({ planId: '6a5ef1c21222eb1abffd8bf5' }), 'free')
  assert.equal(planFromPayload({ planId: 'pro-fake' }), null)
  assert.equal(
    planFromPayload({
      planId: '6a5ef2612c2a60b52316bb9d',
      status: 'cancelled',
    }),
    'free',
  )
})
test('webhook verifies signatures for both HighLevel keys during rotation', (t) => {
  const fixtures = new Map([
    [
      'MCowBQYDK2VwAyEAi2HR1srL4o18O8BRa7gVJY7G7bupbN3H9AwJrHCDiOg=',
      crypto.generateKeyPairSync('ed25519'),
    ],
    [
      'MCowBQYDK2VwAyEAzhX2Zu2n99HuGVhwjXS13e9gkypdaI/p6YN8XLpFLOY=',
      crypto.generateKeyPairSync('ed25519'),
    ],
  ])
  const verify = crypto.verify
  t.mock.method(crypto, 'verify', (algorithm, data, key, signature) => {
    const der = crypto.createPublicKey(key).export({ format: 'der', type: 'spki' })
    const fixture = fixtures.get(der.toString('base64'))
    return verify(algorithm, data, fixture?.publicKey ?? key, signature)
  })
  const raw = '{"type": "Fixture", "label": "Café"}\n'
  for (const { privateKey } of fixtures.values()) {
    const signature = crypto
      .sign(null, Buffer.from(raw), privateKey)
      .toString('base64')
    assert.equal(verifyWebhook(raw, signature), true)
    assert.equal(verifyWebhook(raw.trimEnd(), signature), false)
  }
})
test('webhook rejects missing, forged and attacker-signed signatures', () => {
  assert.equal(verifyWebhook('{}', null), false)
  assert.equal(verifyWebhook('{}', 'N/A'), false)
  const { privateKey } = crypto.generateKeyPairSync('ed25519')
  assert.equal(
    verifyWebhook(
      '{}',
      crypto.sign(null, Buffer.from('{}'), privateKey).toString('base64'),
    ),
    false,
  )
})
test('SSO rejects malformed encrypted payloads', () => {
  assert.throws(() => decryptContext('invalid', 'secret'))
  assert.throws(() =>
    decryptContext(Buffer.from('Salted__bad').toString('base64'), 'secret'),
  )
})
