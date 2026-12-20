/**
 * Noise_XX_25519_AESGCM_SHA256, ported from muse.ai's NoiseXX
 * (js/2iv-bzae6ju_t.js). AES-GCM, empty AD for transport, nonce = u64 BE at
 * IV bytes 4..11.
 *
 * `new NoiseXXInitiator()` keeps Muse's empty prologue and generates a fresh
 * static key inside `writeMessage3`. Callers may inject a persistent X25519
 * static key and an optional prologue. Injected key bytes are copied.
 * `destroy()` zeroes those copies plus ephemeral scalars, chaining keys, DH
 * secrets, and handshake cipher keys. It does not wipe the caller's buffer
 * or KeyObject (Node keeps another copy inside the KeyObject, which
 * JavaScript cannot zero-fill), and it does not wipe transport ciphers
 * already returned by `split()`.
 *
 * A transport nonce stops at 2^32. That is the first nonce encrypt/decrypt
 * refuse, well below 2^53-1 and 2^64-1, so the counter cannot wrap or repeat.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  KeyObject,
  timingSafeEqual
} from 'node:crypto'

const PROTOCOL = 'Noise_XX_25519_AESGCM_SHA256'
const EMPTY = new Uint8Array(0)
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')

/** First nonce that is never used. Highest legal nonce is this value minus one. */
export const CIPHER_NONCE_HARD_CEILING = 2 ** 32
/** `needsRehandshake` once `nonce` reaches this count. 2^16 messages of headroom remain. */
export const DEFAULT_NONCE_REHANDSHAKE_AT = CIPHER_NONCE_HARD_CEILING - 2 ** 16
/** Encrypt and decrypt throw once `nonce` reaches this value. */
export const DEFAULT_NONCE_HARD_LIMIT = CIPHER_NONCE_HARD_CEILING

export interface CipherStateOptions {
  /** First nonce at which `needsRehandshake` is true. Default: 2^32 - 2^16. */
  rehandshakeAt?: number
  /** First nonce encrypt and decrypt refuse. Default and maximum: 2^32. */
  hardLimit?: number
}

export interface NoiseStaticKeyPair {
  /** 32-byte raw scalar, or an X25519 private KeyObject. Copied on injection. */
  privateKey: Uint8Array | KeyObject
  /** 32-byte raw public key, or an X25519 public KeyObject. Must match `privateKey`. */
  publicKey: Uint8Array | KeyObject
}

export interface NoiseXXOptions {
  /**
   * Persistent static identity. Omitted: a fresh static key is generated at
   * the pattern's `s` token, which is Muse's behavior.
   */
  staticKey?: NoiseStaticKeyPair
  /** Hashed during construction and not retained. Omitted or empty matches Muse. */
  prologue?: Uint8Array
}

interface X25519Pair {
  priv: KeyObject
  /** Handshake-owned scalar. `destroy()` fills this; it is never the caller's buffer. */
  privRaw: Uint8Array
  pub: Uint8Array
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

function hmac(key: Uint8Array, data: Uint8Array): Uint8Array {
  return new Uint8Array(createHmac('sha256', key).update(data).digest())
}

/** Noise HKDF with two outputs. The intermediate HMAC key is wiped before return. */
function hkdf2(ck: Uint8Array, ikm: Uint8Array): [Uint8Array, Uint8Array] {
  const temp = hmac(ck, ikm)
  try {
    const o1 = hmac(temp, Uint8Array.of(1))
    const o2 = hmac(temp, concat(o1, Uint8Array.of(2)))
    return [o1, o2]
  } finally {
    temp.fill(0)
  }
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && timingSafeEqual(a, b)
}

function genX25519(): X25519Pair {
  const { privateKey, publicKey } = generateKeyPairSync('x25519')
  const privJwk = privateKey.export({ format: 'jwk' })
  const pubJwk = publicKey.export({ format: 'jwk' })
  if (typeof privJwk.d !== 'string' || typeof pubJwk.x !== 'string') {
    throw new Error('NoiseXX: X25519 key generation failed')
  }
  return {
    priv: privateKey,
    privRaw: new Uint8Array(Buffer.from(privJwk.d, 'base64url')),
    pub: new Uint8Array(Buffer.from(pubJwk.x, 'base64url'))
  }
}

function dh(priv: KeyObject, remotePub: Uint8Array): Uint8Array {
  const pub = createPublicKey({
    key: { kty: 'OKP', crv: 'X25519', x: Buffer.from(remotePub).toString('base64url') },
    format: 'jwk'
  })
  const shared = diffieHellman({ privateKey: priv, publicKey: pub })
  const copy = new Uint8Array(shared)
  shared.fill(0)
  return copy
}

function destroyPair(pair: X25519Pair | null): void {
  pair?.privRaw.fill(0)
}

function copyRawKey(value: Uint8Array, label: string): Uint8Array {
  if (value.byteLength !== 32) throw new Error(`NoiseXX: ${label} must be 32 bytes`)
  return new Uint8Array(value)
}

function unwrapPrivate(value: Uint8Array | KeyObject): Uint8Array {
  if (value instanceof Uint8Array) return copyRawKey(value, 'static private key')
  if (!(value instanceof KeyObject) || value.type !== 'private' || value.asymmetricKeyType !== 'x25519') {
    throw new Error('NoiseXX: static private key must be 32 bytes or an X25519 private KeyObject')
  }
  const jwk = value.export({ format: 'jwk' })
  if (typeof jwk.d !== 'string') {
    throw new Error('NoiseXX: static private key must be 32 bytes or an X25519 private KeyObject')
  }
  const raw = Buffer.from(jwk.d, 'base64url')
  if (raw.byteLength !== 32) throw new Error('NoiseXX: static private key must be 32 bytes')
  const copy = new Uint8Array(raw)
  raw.fill(0)
  return copy
}

function unwrapPublic(value: Uint8Array | KeyObject): Uint8Array {
  if (value instanceof Uint8Array) return copyRawKey(value, 'static public key')
  if (!(value instanceof KeyObject) || value.type !== 'public' || value.asymmetricKeyType !== 'x25519') {
    throw new Error('NoiseXX: static public key must be 32 bytes or an X25519 public KeyObject')
  }
  const jwk = value.export({ format: 'jwk' })
  if (typeof jwk.x !== 'string') {
    throw new Error('NoiseXX: static public key must be 32 bytes or an X25519 public KeyObject')
  }
  const raw = Buffer.from(jwk.x, 'base64url')
  if (raw.byteLength !== 32) throw new Error('NoiseXX: static public key must be 32 bytes')
  return new Uint8Array(raw)
}

function privateKeyFromRaw(privRaw: Uint8Array): KeyObject {
  const raw = Buffer.from(privRaw)
  const pkcs8 = Buffer.concat([X25519_PKCS8_PREFIX, raw])
  try {
    const priv = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })
    if (priv.asymmetricKeyType !== 'x25519') {
      throw new Error('NoiseXX: static private key must be an X25519 private KeyObject')
    }
    return priv
  } finally {
    raw.fill(0)
    pkcs8.fill(0)
  }
}

function derivedPublicRaw(priv: KeyObject): Uint8Array {
  const jwk = priv.export({ format: 'jwk' })
  if (typeof jwk.x !== 'string') throw new Error('NoiseXX: static private key must be an X25519 private KeyObject')
  const raw = Buffer.from(jwk.x, 'base64url')
  if (raw.byteLength !== 32) throw new Error('NoiseXX: static private key must be an X25519 private KeyObject')
  return new Uint8Array(raw)
}

function importStaticKey(material: NoiseStaticKeyPair): X25519Pair {
  if (typeof material !== 'object' || material === null) {
    throw new Error('NoiseXX: staticKey must include privateKey and publicKey')
  }
  if (material.privateKey === undefined || material.publicKey === undefined) {
    throw new Error('NoiseXX: staticKey must include privateKey and publicKey')
  }
  const privRaw = unwrapPrivate(material.privateKey)
  try {
    const pubRaw = unwrapPublic(material.publicKey)
    const priv = privateKeyFromRaw(privRaw)
    if (!equalBytes(derivedPublicRaw(priv), pubRaw)) {
      throw new Error('NoiseXX: static public key does not match private key')
    }
    return { priv, privRaw, pub: pubRaw }
  } catch (error) {
    privRaw.fill(0)
    throw error
  }
}

function assertOptions(options?: NoiseXXOptions): NoiseXXOptions | undefined {
  if (options === undefined) return undefined
  if (typeof options !== 'object' || options === null || options instanceof Uint8Array || Array.isArray(options)) {
    throw new Error('NoiseXX: options must be an object')
  }
  return options
}

function resolvePrologue(prologue: Uint8Array | undefined): Uint8Array {
  if (prologue === undefined) return EMPTY
  if (!(prologue instanceof Uint8Array)) throw new Error('NoiseXX: prologue must be a Uint8Array')
  return prologue
}

function resolveNoncePolicy(options?: CipherStateOptions): { rehandshakeAt: number; hardLimit: number } {
  const hardLimit = options?.hardLimit ?? DEFAULT_NONCE_HARD_LIMIT
  if (!Number.isSafeInteger(hardLimit) || hardLimit < 1 || hardLimit > CIPHER_NONCE_HARD_CEILING) {
    throw new Error(`CipherState: hardLimit must be an integer from 1 through ${CIPHER_NONCE_HARD_CEILING}`)
  }
  const rehandshakeAt = options?.rehandshakeAt ?? Math.min(DEFAULT_NONCE_REHANDSHAKE_AT, hardLimit - 1)
  if (!Number.isSafeInteger(rehandshakeAt) || rehandshakeAt < 0 || rehandshakeAt >= hardLimit) {
    throw new Error('CipherState: rehandshakeAt must be an integer in [0, hardLimit)')
  }
  return { rehandshakeAt, hardLimit }
}

/**
 * AES-GCM CipherState. `nonce` is the next nonce to use.
 * `needsRehandshake` is true when that next nonce is at or above `rehandshakeAt`.
 * Keyed encrypt/decrypt throw `'CipherState: nonce exhausted'` when it reaches
 * `hardLimit`, without incrementing, so a nonce is never reused.
 * A constructor key is copied; `destroy()` wipes only that copy.
 */
export class CipherState {
  private key: Uint8Array | null = null
  private n = 0
  private poisoned = false
  private destroyed = false
  readonly rehandshakeAt: number
  readonly hardLimit: number

  constructor(key?: Uint8Array, options?: CipherStateOptions) {
    const policy = resolveNoncePolicy(options)
    this.rehandshakeAt = policy.rehandshakeAt
    this.hardLimit = policy.hardLimit
    if (key === undefined) return
    if (!(key instanceof Uint8Array) || key.byteLength !== 32) {
      throw new Error('CipherState: key must be 32 bytes')
    }
    this.key = new Uint8Array(key)
  }

  /** Next nonce. Keyless passthrough does not advance it. */
  get nonce(): number {
    return this.n
  }

  /** True when the next keyed operation would use a nonce at or above `rehandshakeAt`. */
  get needsRehandshake(): boolean {
    return this.n >= this.rehandshakeAt
  }

  hasKey(): boolean {
    return this.key !== null
  }

  private assertOperable(): void {
    if (this.destroyed) throw new Error('CipherState: destroyed')
    if (this.n >= this.hardLimit) {
      this.poisoned = true
      throw new Error('CipherState: nonce exhausted')
    }
    if (this.poisoned) throw new Error('CipherState: poisoned')
  }

  private iv(): Buffer {
    if (this.n >= this.hardLimit) {
      this.poisoned = true
      throw new Error('CipherState: nonce exhausted')
    }
    const iv = Buffer.alloc(12)
    iv.writeBigUInt64BE(BigInt(this.n), 4)
    this.n += 1
    return iv
  }

  encryptWithAd(ad: Uint8Array, plaintext: Uint8Array): Uint8Array {
    this.assertOperable()
    if (!this.key) return plaintext
    try {
      const c = createCipheriv('aes-256-gcm', this.key, this.iv())
      c.setAAD(ad)
      const body = Buffer.concat([c.update(plaintext), c.final(), c.getAuthTag()])
      return new Uint8Array(body)
    } catch (e) {
      this.poisoned = true
      throw e
    }
  }

  decryptWithAd(ad: Uint8Array, ciphertext: Uint8Array): Uint8Array {
    this.assertOperable()
    if (!this.key) return ciphertext
    try {
      if (ciphertext.length < 16) throw new Error('CipherState: ciphertext too short')
      const d = createDecipheriv('aes-256-gcm', this.key, this.iv())
      d.setAAD(ad)
      d.setAuthTag(ciphertext.subarray(ciphertext.length - 16))
      return new Uint8Array(Buffer.concat([d.update(ciphertext.subarray(0, ciphertext.length - 16)), d.final()]))
    } catch (e) {
      this.poisoned = true
      throw e
    }
  }

  /** Idempotent. Zeroes the copied cipher key and fails later encrypt/decrypt closed. */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.poisoned = true
    if (this.key) {
      this.key.fill(0)
      this.key = null
    }
  }
}

class SymmetricState {
  private h: Uint8Array
  private ck: Uint8Array
  private cs = new CipherState()
  private destroyed = false

  constructor(prologue: Uint8Array = EMPTY) {
    const name = new TextEncoder().encode(PROTOCOL)
    const padded = new Uint8Array(32)
    padded.set(name) // name is exactly 28 bytes → zero-padded
    this.h = padded
    this.ck = new Uint8Array(padded)
    this.mixHash(prologue)
  }

  private assertLive(): void {
    if (this.destroyed) throw new Error('NoiseXX: destroyed')
  }

  mixHash(data: Uint8Array): void {
    this.assertLive()
    const digest = createHash('sha256').update(concat(this.h, data)).digest()
    const next = new Uint8Array(digest)
    digest.fill(0)
    this.h.fill(0)
    this.h = next
  }

  mixKey(ikm: Uint8Array): void {
    this.assertLive()
    const [ck, k] = hkdf2(this.ck, ikm)
    this.ck.fill(0)
    this.ck = ck
    try {
      this.cs.destroy()
      this.cs = new CipherState(k)
    } finally {
      k.fill(0)
    }
  }

  encryptAndHash(p: Uint8Array): Uint8Array {
    this.assertLive()
    const c = this.cs.encryptWithAd(this.h, p)
    this.mixHash(c)
    return c
  }

  decryptAndHash(c: Uint8Array): Uint8Array {
    this.assertLive()
    const p = this.cs.decryptWithAd(this.h, c)
    this.mixHash(c)
    return p
  }

  /** Returns initiator-send and responder-send keys. Sources are wiped. */
  split(): [CipherState, CipherState] {
    this.assertLive()
    const [k1, k2] = hkdf2(this.ck, EMPTY)
    try {
      return [new CipherState(k1), new CipherState(k2)]
    } finally {
      k1.fill(0)
      k2.fill(0)
    }
  }

  handshakeHash(): Uint8Array {
    this.assertLive()
    return new Uint8Array(this.h)
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.ck.fill(0)
    this.h.fill(0)
    this.cs.destroy()
  }
}

function mixKeyDh(ss: SymmetricState, priv: KeyObject, remotePub: Uint8Array): void {
  const shared = dh(priv, remotePub)
  try {
    ss.mixKey(shared)
  } finally {
    shared.fill(0)
  }
}

function openSymmetric(options?: NoiseXXOptions): { ss: SymmetricState; staticKey: X25519Pair | null } {
  const opts = assertOptions(options)
  const prologue = resolvePrologue(opts?.prologue)
  const staticKey = opts?.staticKey === undefined ? null : importStaticKey(opts.staticKey)
  try {
    return { ss: new SymmetricState(prologue), staticKey }
  } catch (error) {
    destroyPair(staticKey)
    throw error
  }
}

/** XX initiator: -> e ; <- e, ee, s, es ; -> s, se. `split()` returns [send, recv]. */
export class NoiseXXInitiator {
  private ss: SymmetricState
  private e: X25519Pair | null = null
  private s: X25519Pair | null = null
  private re: Uint8Array | null = null
  private rs: Uint8Array | null = null
  private phase = 1
  private destroyed = false

  constructor(options?: NoiseXXOptions) {
    const opened = openSymmetric(options)
    this.ss = opened.ss
    this.s = opened.staticKey
  }

  private assertLive(): void {
    if (this.destroyed) throw new Error('NoiseXX: destroyed')
  }

  writeMessage1(payload: Uint8Array): Uint8Array {
    this.assertLive()
    if (this.phase !== 1) throw new Error('NoiseXX: writeMessage1 wrong phase')
    this.e = genX25519()
    this.ss.mixHash(this.e.pub)
    const c = this.ss.encryptAndHash(payload)
    this.phase = 2
    return concat(this.e.pub, c)
  }

  readMessage2(msg: Uint8Array): Uint8Array {
    this.assertLive()
    if (this.phase !== 2 || !this.e) throw new Error('NoiseXX: readMessage2 wrong phase')
    if (msg.length < 96) throw new Error(`NoiseXX: message 2 too short (${msg.length})`)
    const e = this.e
    this.re = msg.slice(0, 32)
    this.ss.mixHash(this.re)
    mixKeyDh(this.ss, e.priv, this.re)
    const rs = this.ss.decryptAndHash(msg.subarray(32, 80))
    this.rs = rs
    mixKeyDh(this.ss, e.priv, rs)
    const payload = this.ss.decryptAndHash(msg.subarray(80))
    this.phase = 3
    return payload
  }

  writeMessage3(payload: Uint8Array): Uint8Array {
    this.assertLive()
    if (this.phase !== 3 || !this.re) throw new Error('NoiseXX: writeMessage3 wrong phase')
    const s = this.s ?? genX25519() // Muse generates an ephemeral static key here
    this.s = s
    const c1 = this.ss.encryptAndHash(s.pub)
    mixKeyDh(this.ss, s.priv, this.re)
    const c2 = this.ss.encryptAndHash(payload)
    this.phase = 4
    return concat(c1, c2)
  }

  /** Returns [send, recv]. */
  split(): [CipherState, CipherState] {
    this.assertLive()
    if (this.phase !== 4) throw new Error('NoiseXX: split wrong phase')
    this.phase = 5
    return this.ss.split()
  }

  remoteStatic(): Uint8Array | null {
    this.assertLive()
    return this.rs
  }

  handshakeHash(): Uint8Array {
    this.assertLive()
    return this.ss.handshakeHash()
  }

  /**
   * Idempotent. Zeroes handshake-owned secrets only.
   * Transport ciphers from `split()` stay usable. The caller's static key is not wiped.
   */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    destroyPair(this.e)
    destroyPair(this.s)
    this.e = null
    this.s = null
    this.re = null
    this.rs = null
    this.ss.destroy()
  }
}

/**
 * XX responder: -> e ; <- e, ee, s, es ; -> s, se.
 * `split()` returns [send, recv], so the responder sends with the initiator's recv key.
 */
export class NoiseXXResponder {
  private ss: SymmetricState
  private e: X25519Pair | null = null
  private s: X25519Pair | null = null
  private re: Uint8Array | null = null
  private rs: Uint8Array | null = null
  private phase = 1
  private destroyed = false

  constructor(options?: NoiseXXOptions) {
    const opened = openSymmetric(options)
    this.ss = opened.ss
    this.s = opened.staticKey
  }

  private assertLive(): void {
    if (this.destroyed) throw new Error('NoiseXX: destroyed')
  }

  readMessage1(msg: Uint8Array): Uint8Array {
    this.assertLive()
    if (this.phase !== 1) throw new Error('NoiseXX: readMessage1 wrong phase')
    if (msg.length < 32) throw new Error(`NoiseXX: message 1 too short (${msg.length})`)
    this.re = msg.slice(0, 32)
    this.ss.mixHash(this.re)
    const payload = this.ss.decryptAndHash(msg.subarray(32))
    this.phase = 2
    return payload
  }

  writeMessage2(payload: Uint8Array): Uint8Array {
    this.assertLive()
    if (this.phase !== 2 || !this.re) throw new Error('NoiseXX: writeMessage2 wrong phase')
    const re = this.re
    this.e = genX25519()
    this.ss.mixHash(this.e.pub)
    mixKeyDh(this.ss, this.e.priv, re)
    const s = this.s ?? genX25519()
    this.s = s
    const c1 = this.ss.encryptAndHash(s.pub)
    mixKeyDh(this.ss, s.priv, re)
    const c2 = this.ss.encryptAndHash(payload)
    this.phase = 3
    return concat(this.e.pub, c1, c2)
  }

  readMessage3(msg: Uint8Array): Uint8Array {
    this.assertLive()
    if (this.phase !== 3 || !this.e) throw new Error('NoiseXX: readMessage3 wrong phase')
    if (msg.length < 64) throw new Error(`NoiseXX: message 3 too short (${msg.length})`)
    const e = this.e
    const rs = this.ss.decryptAndHash(msg.subarray(0, 48))
    this.rs = rs
    mixKeyDh(this.ss, e.priv, rs)
    const payload = this.ss.decryptAndHash(msg.subarray(48))
    this.phase = 4
    return payload
  }

  /** Returns [send, recv]. */
  split(): [CipherState, CipherState] {
    this.assertLive()
    if (this.phase !== 4) throw new Error('NoiseXX: split wrong phase')
    this.phase = 5
    const [initSend, respSend] = this.ss.split()
    return [respSend, initSend]
  }

  remoteStatic(): Uint8Array | null {
    this.assertLive()
    return this.rs
  }

  handshakeHash(): Uint8Array {
    this.assertLive()
    return this.ss.handshakeHash()
  }

  /** Idempotent. Same key-ownership rules as `NoiseXXInitiator.destroy`. */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    destroyPair(this.e)
    destroyPair(this.s)
    this.e = null
    this.s = null
    this.re = null
    this.rs = null
    this.ss.destroy()
  }
}
