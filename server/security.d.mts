export const DEFAULT_REPLAY_TTL_MS: number;
export const DEFAULT_MAX_SKEW_MS: number;
export const DEFAULT_MAX_NONCES: number;
export const LEDGER_SCHEMA: string;

export interface ReplayCheckResult {
  ok: boolean;
  reason?: 'missing_nonce' | 'invalid_timestamp' | 'expired' | 'future_timestamp' | 'replayed';
  status?: number;
  key?: string;
}

export interface ReplayGuard {
  ttlMs: number;
  maxSkewMs: number;
  size(): number;
  has(key: string): boolean;
  prune(currentMs?: number): void;
  checkAndConsume(input: {
    nonce?: string;
    timestamp?: string | number | null;
    orderId?: string;
  }): ReplayCheckResult;
}

export function normalizeAmountText(value: string | number | null | undefined): string | null;
export function signOrderHmac(
  orderId: string,
  skuId: string,
  amountYuan: string | number,
  fingerprint: string,
  secret: string,
): string;
export function constantTimeEqualUtf8(a: string, b: string): boolean;
export function createReplayGuard(options?: {
  ttlMs?: number;
  maxSkewMs?: number;
  maxEntries?: number;
  now?: () => number;
}): ReplayGuard;
export function canonicalReceiptPayload(receipt: Record<string, unknown>): string;
export function computeReceiptDigest(receipt: Record<string, unknown>): string;
export function verifyReceiptObject(
  receipt: Record<string, unknown>,
  options?: {
    secret?: string;
    expectedAmountYuan?: string | number;
    expectedSkuId?: string;
    replayGuard?: ReplayGuard;
    requireNonce?: boolean;
    nonce?: string;
    timestamp?: string | number;
    maxAgeMs?: number;
    now?: () => number;
  },
): {
  ok: boolean;
  code: string;
  reason: string | null;
  checks: {
    schema: boolean;
    signature: boolean;
    amount: boolean;
    sku: boolean;
    digest: boolean;
    ttl: boolean;
    replay: boolean;
  };
  computedSignature?: string;
  computedDigest?: string;
};
export function exportOrdersLedgerJson(
  orders: Array<Record<string, unknown>>,
  options?: { exportedAt?: string },
): string;
export function escapeCsvCell(value: unknown): string;
export function exportOrdersLedgerCsv(orders: Array<Record<string, unknown>>): string;
