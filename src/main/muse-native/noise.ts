/**
 * Muse compatibility surface for Noise_XX_25519_AESGCM_SHA256.
 * The implementation lives in `src/main/crypto/noise`.
 * `new NoiseXXInitiator()` keeps the empty prologue and ephemeral static key.
 */
export { CipherState, NoiseXXInitiator } from '../crypto/noise'
