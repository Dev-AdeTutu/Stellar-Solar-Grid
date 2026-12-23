/**
 * ML-DSA (post-quantum) signing hooks used by stellar.ts (#1067).
 *
 * This is a placeholder: no ML-DSA implementation is available in this codebase yet.
 * Every function throws, so enabling PQC signing fails at the first use instead of
 * producing signatures that look valid but are not. With PQC signing off (the default),
 * these functions are never called.
 */

export type MlDsaKeypair = { publicKey: Uint8Array; secretKey: Uint8Array; algorithm: string };
export type MlDsaSignature = Uint8Array;

const NOT_IMPLEMENTED = "ML-DSA signing is not implemented: quantumCrypto has no backend yet (#1067)";

export function generateMlDsaKeypair(_seed?: unknown): MlDsaKeypair {
  throw new Error(NOT_IMPLEMENTED);
}

export function mlDsaSign(_secretKey: Uint8Array, _message: Uint8Array): MlDsaSignature {
  throw new Error(NOT_IMPLEMENTED);
}

export function mlDsaVerify(_publicKey: Uint8Array, _message: Uint8Array, _signature: MlDsaSignature): boolean {
  throw new Error(NOT_IMPLEMENTED);
}
