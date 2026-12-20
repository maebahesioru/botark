import { createPrivateKey, createPublicKey, createSecretKey, type KeyObject } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const keyQueue = vi.hoisted(() => ({
  pairs: [] as Array<{ publicKey: KeyObject; privateKey: KeyObject }>
}))

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>()
  const generateKeyPairSync = ((algorithm: 'x25519') => {
    const next = keyQueue.pairs.shift()
    if (next) return next
    return actual.generateKeyPairSync(algorithm)
  }) as typeof actual.generateKeyPairSync
  return { ...actual, generateKeyPairSync }
})

import { CipherState as MuseCipherState, NoiseXXInitiator as MuseNoiseXXInitiator } from '../../muse-native/noise'
import {
  CIPHER_NONCE_HARD_CEILING,
  DEFAULT_NONCE_HARD_LIMIT,
  DEFAULT_NONCE_REHANDSHAKE_AT,
  CipherState,
  NoiseXXInitiator,
  NoiseXXResponder,
  type NoiseXXOptions
} from './index'

const EMPTY = new Uint8Array(0)
const PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')

/** Cacophony private keys. Muse uses the empty prologue, so only msg1 matches that vector. */
const INIT_EPHEMERAL = '893e28b9dc6ca8d611ab664754b8ceb7bac5117349a4439a6b0569da977c464a'
const INIT_STATIC = 'e61ef9919cde45dd5f82166404bd08e38bceb5dfdfded0a34c8df7ed542214d1'

const PAYLOADS = [
  '4c756477696720766f6e204d69736573',
  '4d757272617920526f746862617264',
  '462e20412e20486179656b',
  '4361726c204d656e676572',
  '4a65616e2d426170746973746520536179',
  '457567656e2042f6686d20766f6e2042617765726b'
].map(hexToBytes)

/** Empty-prologue Noise_XX_25519_AESGCM_SHA256 transcript for the keys above. */
const MUSE_EMPTY = {
  msg1: 'ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c79444c756477696720766f6e204d69736573',
  msg2: '95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f144808843757117acceb05bd7a45733bc22015c97a9d0cbaf41b80446d5988ff5127235d77697880c55f0ddbede0fdedcb490242540d01e028ba793fc059f2724a83af0a08b7ddae975d05cc323fead37d341c9',
  msg3: 'c90f1cf77eba4e50edb038991565e36c9758943a989229b6051244dc4fbecb6986b2ce4733a3e5a83a6407dd14033a7ecb6a328ececc9ce6ce84c3cbcf5fcfbe148ee6c8bc5440aa7260af',
  hash: '0cbd8f027cbd096e9449179a68f464e2f0ad47304c2fcc8e2c5d910cba3b7eed',
  respToInit: 'bc3fa77f6aca3e8466d7dc6bea10013e88a6a29add5132b461806c',
  initToResp: '250b01074cdfe0df2ecf8ccbf1737b15a2ddb5b52fd9a396604e9c793cee3b3bb9',
  respToInit2: '449d4d433b3cdc3d02bf6fc881774b9df54366ebcffb9689bb13f14709822cd7ef42bcdb4d'
}

function hexToBytes(hex: string): Uint8Array {
  return new Uint8Array(Buffer.from(hex, 'hex'))
}

function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex')
}

function keyPairFromSeed(hex: string): { publicKey: KeyObject; privateKey: KeyObject } {
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, Buffer.from(hex, 'hex')]),
    format: 'der',
    type: 'pkcs8'
  })
  const jwk = privateKey.export({ format: 'jwk' })
  if (typeof jwk.x !== 'string') throw new Error('X25519 public key missing')
  const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: jwk.x }, format: 'jwk' })
  return { publicKey, privateKey }
}

beforeEach(() => {
  keyQueue.pairs.length = 0
})

describe('Noise_XX_25519_AESGCM_SHA256', () => {
  it('matches the Muse empty-prologue transcript for deterministic keys', () => {
    keyQueue.pairs.push(keyPairFromSeed(INIT_EPHEMERAL), keyPairFromSeed(INIT_STATIC))
    const hs = new NoiseXXInitiator()
    const p1 = PAYLOADS[0]!
    const p2 = PAYLOADS[1]!
    const p3 = PAYLOADS[2]!
    const p4 = PAYLOADS[3]!
    const p5 = PAYLOADS[4]!
    const p6 = PAYLOADS[5]!

    expect(bytesToHex(hs.writeMessage1(p1))).toBe(MUSE_EMPTY.msg1)
    expect(hs.readMessage2(hexToBytes(MUSE_EMPTY.msg2))).toEqual(p2)
    expect(bytesToHex(hs.writeMessage3(p3))).toBe(MUSE_EMPTY.msg3)
    expect(bytesToHex(hs.handshakeHash())).toBe(MUSE_EMPTY.hash)
    expect(keyQueue.pairs).toHaveLength(0)

    const [send, recv] = hs.split()
    expect(recv.decryptWithAd(EMPTY, hexToBytes(MUSE_EMPTY.respToInit))).toEqual(p4)
    expect(bytesToHex(send.encryptWithAd(EMPTY, p5))).toBe(MUSE_EMPTY.initToResp)
    expect(recv.decryptWithAd(EMPTY, hexToBytes(MUSE_EMPTY.respToInit2))).toEqual(p6)
  })

  it('re-exports the Muse initiator and keeps message 1 framing', () => {
    expect(MuseCipherState).toBe(CipherState)
    expect(MuseNoiseXXInitiator).toBe(NoiseXXInitiator)
    const payload = Uint8Array.of(7, 8, 9)
    const msg = new MuseNoiseXXInitiator().writeMessage1(payload)
    expect(msg.length).toBe(32 + payload.length)
    expect(msg.subarray(32)).toEqual(payload)
  })
})

interface ExposedPair {
  priv: KeyObject
  privRaw: Uint8Array
  pub: Uint8Array
}

interface ExposedHandshake {
  e: ExposedPair | null
  s: ExposedPair | null
  ss: { ck: Uint8Array; h: Uint8Array; cs: { key: Uint8Array | null } }
}

function exposed(hs: object): ExposedHandshake {
  return hs as ExposedHandshake
}

function allZero(bytes: Uint8Array): boolean {
  return bytes.every((b) => b === 0)
}

function queueMuseKeys(): void {
  keyQueue.pairs.push(keyPairFromSeed(INIT_EPHEMERAL), keyPairFromSeed(INIT_STATIC))
}

function staticMaterial(hex: string): {
  pair: { publicKey: KeyObject; privateKey: KeyObject }
  rawPrivate: Uint8Array
  rawPublic: Uint8Array
} {
  const pair = keyPairFromSeed(hex)
  const jwk = pair.privateKey.export({ format: 'jwk' })
  if (typeof jwk.d !== 'string' || typeof jwk.x !== 'string') throw new Error('expected X25519 jwk')
  return {
    pair,
    rawPrivate: new Uint8Array(Buffer.from(jwk.d, 'base64url')),
    rawPublic: new Uint8Array(Buffer.from(jwk.x, 'base64url'))
  }
}

function expectPinnedSession(hs: NoiseXXInitiator): void {
  const p1 = PAYLOADS[0]!
  const p2 = PAYLOADS[1]!
  const p3 = PAYLOADS[2]!
  const p4 = PAYLOADS[3]!
  const p5 = PAYLOADS[4]!
  const p6 = PAYLOADS[5]!
  expect(bytesToHex(hs.writeMessage1(p1))).toBe(MUSE_EMPTY.msg1)
  expect(hs.readMessage2(hexToBytes(MUSE_EMPTY.msg2))).toEqual(p2)
  expect(bytesToHex(hs.writeMessage3(p3))).toBe(MUSE_EMPTY.msg3)
  expect(bytesToHex(hs.handshakeHash())).toBe(MUSE_EMPTY.hash)
  const [send, recv] = hs.split()
  expect(recv.decryptWithAd(EMPTY, hexToBytes(MUSE_EMPTY.respToInit))).toEqual(p4)
  expect(bytesToHex(send.encryptWithAd(EMPTY, p5))).toBe(MUSE_EMPTY.initToResp)
  expect(recv.decryptWithAd(EMPTY, hexToBytes(MUSE_EMPTY.respToInit2))).toEqual(p6)
}

const OTHER_STATIC = '11'.repeat(32)

describe('Noise XX static keys', () => {
  it('copies an injected raw static key and keeps the Muse transcript', () => {
    const material = staticMaterial(INIT_STATIC)
    const callerPriv = new Uint8Array(material.rawPrivate)
    const callerPub = new Uint8Array(material.rawPublic)
    const privSnapshot = new Uint8Array(callerPriv)
    const pubSnapshot = new Uint8Array(callerPub)
    keyQueue.pairs.push(keyPairFromSeed(INIT_EPHEMERAL))
    const hs = new NoiseXXInitiator({ staticKey: { privateKey: callerPriv, publicKey: callerPub } })
    const owned = exposed(hs).s!
    expect(owned.privRaw).not.toBe(callerPriv)
    expect(owned.pub).not.toBe(callerPub)
    expect(owned.privRaw).toEqual(privSnapshot)
    expect(owned.pub).toEqual(pubSnapshot)
    callerPriv.fill(0xa5)
    callerPub.fill(0x5a)
    expectPinnedSession(hs)
    expect(keyQueue.pairs).toHaveLength(0)
    expect(owned.pub).toEqual(pubSnapshot)
    hs.destroy()
    expect(allZero(owned.privRaw)).toBe(true)
    expect(callerPriv.every((b) => b === 0xa5)).toBe(true)
    expect(callerPub.every((b) => b === 0x5a)).toBe(true)
    hs.destroy()
    expect(() => hs.handshakeHash()).toThrow('NoiseXX: destroyed')
  })

  it('accepts an X25519 KeyObject without taking ownership of it', () => {
    const material = staticMaterial(INIT_STATIC)
    const beforeD = material.pair.privateKey.export({ format: 'jwk' }).d
    keyQueue.pairs.push(keyPairFromSeed(INIT_EPHEMERAL))
    const hs = new NoiseXXInitiator({
      staticKey: { privateKey: material.pair.privateKey, publicKey: material.pair.publicKey }
    })
    const owned = exposed(hs).s!
    expect(owned.priv).not.toBe(material.pair.privateKey)
    expectPinnedSession(hs)
    expect(keyQueue.pairs).toHaveLength(0)
    hs.destroy()
    hs.destroy()
    expect(allZero(owned.privRaw)).toBe(true)
    expect(material.pair.privateKey.export({ format: 'jwk' }).d).toBe(beforeD)
  })

  it('changes only the static ciphertext when a different static key is injected', () => {
    const other = staticMaterial(OTHER_STATIC)
    keyQueue.pairs.push(keyPairFromSeed(INIT_EPHEMERAL))
    const hs = new NoiseXXInitiator({
      staticKey: { privateKey: other.rawPrivate, publicKey: other.rawPublic }
    })
    expect(bytesToHex(hs.writeMessage1(PAYLOADS[0]!))).toBe(MUSE_EMPTY.msg1)
    expect(hs.readMessage2(hexToBytes(MUSE_EMPTY.msg2))).toEqual(PAYLOADS[1])
    expect(bytesToHex(hs.writeMessage3(PAYLOADS[2]!))).not.toBe(MUSE_EMPTY.msg3)
    expect(bytesToHex(hs.handshakeHash())).not.toBe(MUSE_EMPTY.hash)
    expect(keyQueue.pairs).toHaveLength(0)
  })

  it('rejects invalid or mismatched static keys without wiping the caller buffer', () => {
    const material = staticMaterial(INIT_STATIC)
    const other = staticMaterial(OTHER_STATIC)
    const caller = new Uint8Array(material.rawPrivate)
    const snapshot = new Uint8Array(caller)
    expect(() => new NoiseXXInitiator({
      staticKey: { privateKey: caller, publicKey: other.rawPublic }
    })).toThrow('NoiseXX: static public key does not match private key')
    expect(caller).toEqual(snapshot)
    expect(() => new NoiseXXResponder({
      staticKey: { privateKey: caller, publicKey: other.rawPublic }
    })).toThrow('NoiseXX: static public key does not match private key')
    expect(caller).toEqual(snapshot)
    expect(() => new NoiseXXInitiator({
      staticKey: { privateKey: new Uint8Array(31), publicKey: material.rawPublic }
    })).toThrow('NoiseXX: static private key must be 32 bytes')
    expect(() => new NoiseXXInitiator({
      staticKey: { privateKey: material.rawPrivate, publicKey: new Uint8Array(33) }
    })).toThrow('NoiseXX: static public key must be 32 bytes')
    expect(() => new NoiseXXInitiator({
      staticKey: { privateKey: material.pair.publicKey, publicKey: material.rawPublic }
    })).toThrow('NoiseXX: static private key must be 32 bytes or an X25519 private KeyObject')
    expect(() => new NoiseXXInitiator({
      staticKey: { privateKey: material.rawPrivate, publicKey: material.pair.privateKey }
    })).toThrow('NoiseXX: static public key must be 32 bytes or an X25519 public KeyObject')
    expect(() => new NoiseXXInitiator({
      staticKey: { privateKey: createSecretKey(new Uint8Array(32)), publicKey: material.rawPublic }
    })).toThrow('NoiseXX: static private key must be 32 bytes or an X25519 private KeyObject')
    expect(() => new NoiseXXInitiator({
      staticKey: { privateKey: material.rawPrivate, publicKey: undefined as unknown as Uint8Array }
    })).toThrow('NoiseXX: staticKey must include privateKey and publicKey')
    expect(() => new NoiseXXInitiator(new Uint8Array(32) as unknown as NoiseXXOptions)).toThrow('NoiseXX: options must be an object')
    expect(() => new NoiseXXInitiator({ prologue: 'abc' as unknown as Uint8Array })).toThrow('NoiseXX: prologue must be a Uint8Array')
  })

  it('treats omitted and empty prologues as the Muse handshake', () => {
    const cases: Array<NoiseXXOptions | undefined> = [
      undefined,
      {},
      { prologue: new Uint8Array(0) },
      { prologue: Buffer.alloc(0) },
      { prologue: undefined }
    ]
    for (const options of cases) {
      queueMuseKeys()
      const hs = options === undefined ? new NoiseXXInitiator() : new NoiseXXInitiator(options)
      expectPinnedSession(hs)
      expect(keyQueue.pairs).toHaveLength(0)
    }
  })

  it('mixes a non-empty prologue into later messages while message 1 stays framed', () => {
    keyQueue.pairs.push(keyPairFromSeed(INIT_EPHEMERAL))
    const hs = new NoiseXXInitiator({ prologue: Uint8Array.of(9) })
    expect(bytesToHex(hs.writeMessage1(PAYLOADS[0]!))).toBe(MUSE_EMPTY.msg1)
    expect(() => hs.readMessage2(hexToBytes(MUSE_EMPTY.msg2))).toThrow()
  })

  it('shows each injected static public key to the peer', () => {
    const initKey = staticMaterial(INIT_STATIC)
    const respKey = staticMaterial('22'.repeat(32))
    const prologue = new TextEncoder().encode('botark-noise-xx')
    const init = new NoiseXXInitiator({
      staticKey: { privateKey: initKey.rawPrivate, publicKey: initKey.rawPublic },
      prologue
    })
    const resp = new NoiseXXResponder({
      staticKey: { privateKey: respKey.pair.privateKey, publicKey: respKey.pair.publicKey },
      prologue: new Uint8Array(prologue)
    })
    prologue[0] = prologue[0]! ^ 0xff
    expect(resp.readMessage1(init.writeMessage1(PAYLOADS[0]!))).toEqual(PAYLOADS[0])
    expect(init.readMessage2(resp.writeMessage2(EMPTY))).toEqual(EMPTY)
    expect(resp.readMessage3(init.writeMessage3(EMPTY))).toEqual(EMPTY)
    expect(resp.remoteStatic()).toEqual(initKey.rawPublic)
    expect(init.remoteStatic()).toEqual(respKey.rawPublic)
    expect(bytesToHex(init.handshakeHash())).toBe(bytesToHex(resp.handshakeHash()))
    expect(bytesToHex(init.handshakeHash())).not.toBe(MUSE_EMPTY.hash)
    const [initSend, initRecv] = init.split()
    const [respSend, respRecv] = resp.split()
    const toResp = initSend.encryptWithAd(EMPTY, PAYLOADS[3]!)
    expect(respRecv.decryptWithAd(EMPTY, toResp)).toEqual(PAYLOADS[3])
    const toInit = respSend.encryptWithAd(EMPTY, PAYLOADS[4]!)
    expect(initRecv.decryptWithAd(EMPTY, toInit)).toEqual(PAYLOADS[4])
    expect(initSend.hardLimit).toBe(DEFAULT_NONCE_HARD_LIMIT)
    expect(initSend.rehandshakeAt).toBe(DEFAULT_NONCE_REHANDSHAKE_AT)
    expect(initSend.needsRehandshake).toBe(false)
    expect(() => initRecv.decryptWithAd(EMPTY, toResp)).toThrow()
  })

  it('rejects a peer that used a different prologue', () => {
    const init = new NoiseXXInitiator({ prologue: Uint8Array.of(1) })
    const resp = new NoiseXXResponder({ prologue: Uint8Array.of(2) })
    const msg1 = init.writeMessage1(PAYLOADS[0]!)
    expect(resp.readMessage1(msg1)).toEqual(PAYLOADS[0])
    expect(() => init.readMessage2(resp.writeMessage2(PAYLOADS[1]!))).toThrow()
  })

  it('generates a fresh static key at the s token when none is injected', () => {
    const init = new NoiseXXInitiator()
    const resp = new NoiseXXResponder()
    expect(exposed(init).s).toBeNull()
    expect(exposed(resp).s).toBeNull()
    const msg1 = init.writeMessage1(PAYLOADS[0]!)
    expect(exposed(init).s).toBeNull()
    expect(resp.readMessage1(msg1)).toEqual(PAYLOADS[0])
    expect(exposed(resp).s).toBeNull()
    const msg2 = resp.writeMessage2(PAYLOADS[1]!)
    expect(exposed(resp).s).not.toBeNull()
    expect(init.readMessage2(msg2)).toEqual(PAYLOADS[1])
    expect(exposed(init).s).toBeNull()
    const msg3 = init.writeMessage3(PAYLOADS[2]!)
    expect(exposed(init).s).not.toBeNull()
    expect(resp.readMessage3(msg3)).toEqual(PAYLOADS[2])
    expect(resp.remoteStatic()).toEqual(exposed(init).s!.pub)
    expect(init.remoteStatic()).toEqual(exposed(resp).s!.pub)
    expect(bytesToHex(init.handshakeHash())).toBe(bytesToHex(resp.handshakeHash()))
  })

  it('rejects short handshake messages', () => {
    const resp = new NoiseXXResponder()
    expect(() => resp.readMessage1(new Uint8Array(31))).toThrow('NoiseXX: message 1 too short (31)')
    const init = new NoiseXXInitiator()
    init.writeMessage1(EMPTY)
    expect(() => init.readMessage2(new Uint8Array(95))).toThrow('NoiseXX: message 2 too short (95)')
    const init2 = new NoiseXXInitiator()
    const resp2 = new NoiseXXResponder()
    resp2.readMessage1(init2.writeMessage1(EMPTY))
    init2.readMessage2(resp2.writeMessage2(EMPTY))
    expect(() => resp2.readMessage3(new Uint8Array(63))).toThrow('NoiseXX: message 3 too short (63)')
  })

  it('keeps the chaining key distinct from the hashed prologue', () => {
    const hs = new NoiseXXInitiator()
    const ck = exposed(hs).ss.ck
    const name = new TextEncoder().encode('Noise_XX_25519_AESGCM_SHA256')
    expect(name).toHaveLength(28)
    expect(ck.subarray(0, 28)).toEqual(name)
    expect(allZero(ck.subarray(28))).toBe(true)
    hs.destroy()
  })
})

describe('Noise XX destroy', () => {
  it('zeroes only the cipher key copy and fails closed afterwards', () => {
    const key = new Uint8Array(32).fill(9)
    const cs = new CipherState(key)
    const internal = (cs as unknown as { key: Uint8Array }).key
    expect(internal).not.toBe(key)
    expect(internal).toEqual(key)
    const ct = cs.encryptWithAd(EMPTY, Uint8Array.of(1, 2, 3))
    cs.destroy()
    expect(allZero(internal)).toBe(true)
    expect(key.every((b) => b === 9)).toBe(true)
    expect(cs.hasKey()).toBe(false)
    cs.destroy()
    expect(() => cs.encryptWithAd(EMPTY, Uint8Array.of(1))).toThrow('CipherState: destroyed')
    expect(() => cs.decryptWithAd(EMPTY, ct)).toThrow('CipherState: destroyed')
    expect(new CipherState(key).decryptWithAd(EMPTY, ct)).toEqual(Uint8Array.of(1, 2, 3))
  })

  it('does not pass plaintext through a destroyed keyless cipher', () => {
    const cs = new CipherState()
    const plain = Uint8Array.of(4, 5)
    expect(cs.encryptWithAd(EMPTY, plain)).toBe(plain)
    expect(cs.decryptWithAd(EMPTY, plain)).toBe(plain)
    cs.destroy()
    expect(() => cs.encryptWithAd(EMPTY, plain)).toThrow('CipherState: destroyed')
    expect(() => cs.decryptWithAd(EMPTY, plain)).toThrow('CipherState: destroyed')
    cs.destroy()
  })

  it('wipes the ephemeral scalar if destroyed mid-handshake', () => {
    keyQueue.pairs.push(keyPairFromSeed(INIT_EPHEMERAL))
    const hs = new NoiseXXInitiator()
    hs.writeMessage1(PAYLOADS[0]!)
    const eRaw = exposed(hs).e!.privRaw
    const ck = exposed(hs).ss.ck
    expect(eRaw.some((b) => b !== 0)).toBe(true)
    expect(ck.some((b) => b !== 0)).toBe(true)
    hs.destroy()
    expect(allZero(eRaw)).toBe(true)
    expect(allZero(ck)).toBe(true)
    expect(allZero(exposed(hs).ss.h)).toBe(true)
    expect(() => hs.readMessage2(hexToBytes(MUSE_EMPTY.msg2))).toThrow('NoiseXX: destroyed')
    hs.destroy()
  })

  it('wipes handshake secrets without killing transport ciphers from split', () => {
    queueMuseKeys()
    const hs = new NoiseXXInitiator()
    hs.writeMessage1(PAYLOADS[0]!)
    hs.readMessage2(hexToBytes(MUSE_EMPTY.msg2))
    hs.writeMessage3(PAYLOADS[2]!)
    const cipherKey = exposed(hs).ss.cs.key
    const staticRaw = exposed(hs).s!.privRaw
    const eRaw = exposed(hs).e!.privRaw
    const ck = exposed(hs).ss.ck
    const h = exposed(hs).ss.h
    expect(cipherKey).not.toBeNull()
    expect(cipherKey!.some((b) => b !== 0)).toBe(true)
    const [send, recv] = hs.split()
    const sendKey = (send as unknown as { key: Uint8Array }).key
    const recvKey = (recv as unknown as { key: Uint8Array }).key
    expect(sendKey).not.toBe(recvKey)
    expect(sendKey).not.toEqual(recvKey)
    hs.destroy()
    hs.destroy()
    expect(allZero(cipherKey!)).toBe(true)
    expect(allZero(staticRaw)).toBe(true)
    expect(allZero(eRaw)).toBe(true)
    expect(allZero(ck)).toBe(true)
    expect(allZero(h)).toBe(true)
    expect(recv.decryptWithAd(EMPTY, hexToBytes(MUSE_EMPTY.respToInit))).toEqual(PAYLOADS[3])
    expect(bytesToHex(send.encryptWithAd(EMPTY, PAYLOADS[4]!))).toBe(MUSE_EMPTY.initToResp)
    send.destroy()
    expect(allZero(sendKey)).toBe(true)
    expect(recvKey.some((b) => b !== 0)).toBe(true)
    expect(() => hs.writeMessage1(EMPTY)).toThrow('NoiseXX: destroyed')
    expect(() => hs.readMessage2(hexToBytes(MUSE_EMPTY.msg2))).toThrow('NoiseXX: destroyed')
    expect(() => hs.writeMessage3(EMPTY)).toThrow('NoiseXX: destroyed')
    expect(() => hs.split()).toThrow('NoiseXX: destroyed')
    expect(() => hs.handshakeHash()).toThrow('NoiseXX: destroyed')
    expect(() => hs.remoteStatic()).toThrow('NoiseXX: destroyed')
  })

  it('zeroes the previous chaining key when MixKey replaces it', () => {
    queueMuseKeys()
    const hs = new NoiseXXInitiator()
    const ck0 = exposed(hs).ss.ck
    const ck0Copy = new Uint8Array(ck0)
    hs.writeMessage1(PAYLOADS[0]!)
    expect(exposed(hs).ss.ck).toBe(ck0)
    hs.readMessage2(hexToBytes(MUSE_EMPTY.msg2))
    expect(allZero(ck0)).toBe(true)
    expect(exposed(hs).ss.ck).not.toBe(ck0)
    expect(exposed(hs).ss.ck).not.toEqual(ck0Copy)
  })

  it('destroys cipher states replaced during MixKey', () => {
    const spy = vi.spyOn(CipherState.prototype, 'destroy')
    try {
      queueMuseKeys()
      const hs = new NoiseXXInitiator()
      hs.writeMessage1(PAYLOADS[0]!)
      expect(spy).not.toHaveBeenCalled()
      hs.readMessage2(hexToBytes(MUSE_EMPTY.msg2))
      expect(spy).toHaveBeenCalledTimes(2)
      hs.writeMessage3(PAYLOADS[2]!)
      expect(spy).toHaveBeenCalledTimes(3)
    } finally {
      spy.mockRestore()
    }
  })

  it('still poisons a cipher after a bad ciphertext', () => {
    const cs = new CipherState(new Uint8Array(32).fill(2), { hardLimit: 5, rehandshakeAt: 4 })
    expect(() => cs.decryptWithAd(EMPTY, new Uint8Array(16))).toThrow()
    expect(() => cs.encryptWithAd(EMPTY, Uint8Array.of(1))).toThrow('CipherState: poisoned')
  })

  it('is idempotent and fail-closed on the responder', () => {
    const material = staticMaterial(INIT_STATIC)
    const caller = new Uint8Array(material.rawPrivate)
    const resp = new NoiseXXResponder({
      staticKey: { privateKey: caller, publicKey: material.rawPublic }
    })
    const internal = exposed(resp).s!.privRaw
    resp.destroy()
    resp.destroy()
    expect(allZero(internal)).toBe(true)
    expect(caller).toEqual(material.rawPrivate)
    expect(() => resp.readMessage1(new Uint8Array(32))).toThrow('NoiseXX: destroyed')
    expect(() => resp.writeMessage2(EMPTY)).toThrow('NoiseXX: destroyed')
    expect(() => resp.readMessage3(new Uint8Array(64))).toThrow('NoiseXX: destroyed')
    expect(() => resp.split()).toThrow('NoiseXX: destroyed')
    expect(() => resp.handshakeHash()).toThrow('NoiseXX: destroyed')
    expect(() => resp.remoteStatic()).toThrow('NoiseXX: destroyed')
  })

  it('keeps phase errors distinct from destruction', () => {
    const hs = new NoiseXXInitiator()
    expect(() => hs.writeMessage3(EMPTY)).toThrow('NoiseXX: writeMessage3 wrong phase')
    expect(() => hs.split()).toThrow('NoiseXX: split wrong phase')
    const resp = new NoiseXXResponder()
    expect(() => resp.writeMessage2(EMPTY)).toThrow('NoiseXX: writeMessage2 wrong phase')
  })
})

describe('CipherState nonce limits', () => {
  const key = new Uint8Array(32).fill(4)

  it('uses a hard ceiling well below the JS safe-integer range', () => {
    expect(CIPHER_NONCE_HARD_CEILING).toBe(2 ** 32)
    expect(DEFAULT_NONCE_HARD_LIMIT).toBe(CIPHER_NONCE_HARD_CEILING)
    expect(DEFAULT_NONCE_REHANDSHAKE_AT).toBe(CIPHER_NONCE_HARD_CEILING - 2 ** 16)
    expect(DEFAULT_NONCE_HARD_LIMIT).toBeLessThan(Number.MAX_SAFE_INTEGER)
    expect(DEFAULT_NONCE_REHANDSHAKE_AT).toBeLessThan(DEFAULT_NONCE_HARD_LIMIT)
    const cs = new CipherState()
    expect(cs.hardLimit).toBe(DEFAULT_NONCE_HARD_LIMIT)
    expect(cs.rehandshakeAt).toBe(DEFAULT_NONCE_REHANDSHAKE_AT)
    expect(cs.nonce).toBe(0)
    expect(cs.needsRehandshake).toBe(false)
    const atCeiling = new CipherState(key, { hardLimit: CIPHER_NONCE_HARD_CEILING })
    expect(atCeiling.hardLimit).toBe(CIPHER_NONCE_HARD_CEILING)
    expect(atCeiling.rehandshakeAt).toBe(DEFAULT_NONCE_REHANDSHAKE_AT)
  })

  it('signals rehandshake before refusing both encrypt and decrypt at the hard limit', () => {
    const enc = new CipherState(key, { rehandshakeAt: 2, hardLimit: 3 })
    const dec = new CipherState(key, { rehandshakeAt: 2, hardLimit: 3 })
    expect(enc.needsRehandshake).toBe(false)
    const c0 = enc.encryptWithAd(EMPTY, Uint8Array.of(1))
    expect(enc.nonce).toBe(1)
    expect(enc.needsRehandshake).toBe(false)
    const c1 = enc.encryptWithAd(EMPTY, Uint8Array.of(1))
    expect(c0).not.toEqual(c1)
    expect(enc.nonce).toBe(2)
    expect(enc.needsRehandshake).toBe(true)
    const c2 = enc.encryptWithAd(EMPTY, Uint8Array.of(1))
    expect(enc.nonce).toBe(3)
    expect(() => enc.encryptWithAd(EMPTY, Uint8Array.of(1))).toThrow('CipherState: nonce exhausted')
    expect(enc.nonce).toBe(3)
    expect(enc.needsRehandshake).toBe(true)
    expect(() => enc.encryptWithAd(EMPTY, Uint8Array.of(1))).toThrow('CipherState: nonce exhausted')

    expect(dec.decryptWithAd(EMPTY, c0)).toEqual(Uint8Array.of(1))
    expect(dec.needsRehandshake).toBe(false)
    expect(dec.decryptWithAd(EMPTY, c1)).toEqual(Uint8Array.of(1))
    expect(dec.needsRehandshake).toBe(true)
    expect(dec.decryptWithAd(EMPTY, c2)).toEqual(Uint8Array.of(1))
    expect(() => dec.decryptWithAd(EMPTY, c2)).toThrow('CipherState: nonce exhausted')
    expect(dec.nonce).toBe(3)
    expect(() => dec.decryptWithAd(EMPTY, c0)).toThrow('CipherState: nonce exhausted')
  })

  it('does not wrap a one-message cipher back to nonce zero', () => {
    const enc = new CipherState(key, { rehandshakeAt: 0, hardLimit: 8 })
    const dec = new CipherState(key, { rehandshakeAt: 0, hardLimit: 1 })
    expect(dec.needsRehandshake).toBe(true)
    const ct = enc.encryptWithAd(EMPTY, Uint8Array.of(7))
    expect(ct).not.toEqual(Uint8Array.of(7))
    expect(dec.decryptWithAd(EMPTY, ct)).toEqual(Uint8Array.of(7))
    expect(dec.nonce).toBe(1)
    expect(() => dec.decryptWithAd(EMPTY, ct)).toThrow('CipherState: nonce exhausted')
    expect(dec.nonce).toBe(1)
    const stopped = new CipherState(key, { hardLimit: 1 })
    stopped.encryptWithAd(EMPTY, Uint8Array.of(1))
    expect(() => stopped.encryptWithAd(EMPTY, Uint8Array.of(1))).toThrow('CipherState: nonce exhausted')
    expect(stopped.nonce).toBe(1)
  })

  it('rejects limits above the ceiling or out of order', () => {
    expect(() => new CipherState(key, { hardLimit: 0 })).toThrow(
      `CipherState: hardLimit must be an integer from 1 through ${CIPHER_NONCE_HARD_CEILING}`
    )
    expect(() => new CipherState(key, { hardLimit: -1 })).toThrow(/hardLimit/)
    expect(() => new CipherState(key, { hardLimit: 1.5 })).toThrow(/hardLimit/)
    expect(() => new CipherState(key, { hardLimit: CIPHER_NONCE_HARD_CEILING + 1 })).toThrow(/hardLimit/)
    expect(() => new CipherState(key, { hardLimit: Number.MAX_SAFE_INTEGER })).toThrow(/hardLimit/)
    expect(() => new CipherState(key, { rehandshakeAt: -1 })).toThrow(
      'CipherState: rehandshakeAt must be an integer in [0, hardLimit)'
    )
    expect(() => new CipherState(key, { rehandshakeAt: DEFAULT_NONCE_HARD_LIMIT })).toThrow(/rehandshakeAt/)
    expect(() => new CipherState(key, { hardLimit: 4, rehandshakeAt: 4 })).toThrow(/rehandshakeAt/)
    expect(() => new CipherState(new Uint8Array(31))).toThrow('CipherState: key must be 32 bytes')
    const clamped = new CipherState(key, { hardLimit: 3 })
    expect(clamped.hardLimit).toBe(3)
    expect(clamped.rehandshakeAt).toBe(2)
  })
})
