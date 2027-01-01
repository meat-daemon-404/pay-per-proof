import crypto from 'node:crypto';

export const DEFAULT_REPLAY_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_MAX_SKEW_MS = 60 * 1000;
export const DEFAULT_MAX_NONCES = 5000;
export const LEDGER_SCHEMA = 'pay-per-proof/ledger/1.1';

/**
 * Normalizes a yuan amount string or number into exact 2-decimal text using BigInt.
 */
export function normalizeAmountText(value) {
  if (value == null) return null;
  const text = typeof value === 'number' ? value.toFixed(2) : String(value).trim();
  const match = text.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  return `${BigInt(match[1]).toString()}.${(match[2] || '').padEnd(2, '0')}`;
}

export function signOrderHmac(orderId, skuId, amountYuan, fingerprint, secret) {
  const normalized = normalizeAmountText(amountYuan);
  const amountText = normalized ?? Number(amountYuan).toFixed(2);
  return crypto
    .createHmac('sha256', String(secret))
    .update(`${orderId}|${skuId}|${amountText}|${fingerprint}`)
    .digest('hex')
    .slice(0, 24);
}

export function constantTimeEqualUtf8(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseTimestampMs(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw;
  }
  const text = String(raw).trim();
  if (/^\d{10,13}$/.test(text)) {
    const num = Number(text);
    return text.length === 10 ? num * 1000 : num;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Bounded in-memory nonce + timestamp TTL guard against webhook/receipt replay attacks.
 */
export function createReplayGuard(options = {}) {
  const ttlMs = options.ttlMs ?? DEFAULT_REPLAY_TTL_MS;
  const maxSkewMs = options.maxSkewMs ?? DEFAULT_MAX_SKEW_MS;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_NONCES;
  const nowFn = options.now ?? (() => Date.now());
  const seen = new Map(); // key -> expiresAtMs

  function prune(currentMs = nowFn()) {
    for (const [key, expiresAt] of seen.entries()) {
      if (expiresAt <= currentMs) {
        seen.delete(key);
      }
    }
    if (seen.size > maxEntries) {
      const overflow = seen.size - maxEntries;
      let removed = 0;
      for (const key of seen.keys()) {
        seen.delete(key);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
  }

  return {
    ttlMs,
    maxSkewMs,
    size() {
      prune();
      return seen.size;
    },
    has(key) {
      prune();
      return seen.has(key);
    },
    prune,
    checkAndConsume({ nonce, timestamp, orderId }) {
      const cleanNonce = typeof nonce === 'string' ? nonce.trim() : '';
      if (!cleanNonce || cleanNonce.length > 128) {
        return { ok: false, reason: 'missing_nonce', status: 400 };
      }

      const currentMs = nowFn();
      const tsMs = parseTimestampMs(timestamp);
      if (tsMs === null) {
        return { ok: false, reason: 'invalid_timestamp', status: 400 };
      }
      if (currentMs - tsMs > ttlMs) {
        return { ok: false, reason: 'expired', status: 403 };
      }
      if (tsMs - currentMs > maxSkewMs) {
        return { ok: false, reason: 'future_timestamp', status: 403 };
      }

      prune(currentMs);
      const key = orderId ? `${orderId}:${cleanNonce}` : cleanNonce;
      if (seen.has(key)) {
        return { ok: false, reason: 'replayed', status: 409, key };
      }
      seen.set(key, currentMs + ttlMs);
      prune(currentMs);
      return { ok: true, key };
    },
  };
}

export function canonicalReceiptPayload(receipt) {
  return JSON.stringify({
    orderId: String(receipt.orderId ?? ''),
    skuId: String(receipt.skuId ?? ''),
    amountYuan: normalizeAmountText(receipt.amountYuan) ?? '',
    channel: String(receipt.channel ?? ''),
    status: String(receipt.status ?? ''),
    deliverableFingerprint: String(receipt.deliverableFingerprint ?? ''),
    paidAt: receipt.paidAt ? String(receipt.paidAt) : null,
    alipayTradeNo: receipt.alipayTradeNo ? String(receipt.alipayTradeNo) : null,
  });
}

export function computeReceiptDigest(receipt) {
  return crypto
    .createHash('sha256')
    .update(canonicalReceiptPayload(receipt))
    .digest('hex');
}

export function verifyReceiptObject(receipt, options = {}) {
  const secret = options.secret ?? process.env.PAYWALL_HMAC_SECRET ?? 'payperproof-dev-secret-2026';
  const nowFn = options.now ?? (() => Date.now());
  const checks = {
    schema: false,
    signature: false,
    amount: true,
    sku: true,
    digest: true,
    ttl: true,
    replay: true,
  };

  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return { ok: false, code: 'invalid_receipt', reason: 'receipt must be a JSON object', checks };
  }

  const orderId = typeof receipt.orderId === 'string' ? receipt.orderId.trim() : '';
  const skuId = typeof receipt.skuId === 'string' ? receipt.skuId.trim() : '';
  const fingerprint =
    typeof receipt.deliverableFingerprint === 'string' ? receipt.deliverableFingerprint.trim() : '';
  const hmacToken = typeof receipt.hmacToken === 'string' ? receipt.hmacToken : '';
  const amountText = normalizeAmountText(receipt.amountYuan);

  if (!orderId || !skuId || !fingerprint || !hmacToken || !amountText) {
    return {
      ok: false,
      code: 'missing_fields',
      reason: 'required fields: orderId, skuId, amountYuan, deliverableFingerprint, hmacToken',
      checks,
    };
  }
  checks.schema = true;

  const computedSignature = signOrderHmac(orderId, skuId, amountText, fingerprint, secret);
  checks.signature = constantTimeEqualUtf8(computedSignature, hmacToken);
  const computedDigest = computeReceiptDigest(receipt);

  if (options.expectedAmountYuan != null) {
    const expected = normalizeAmountText(options.expectedAmountYuan);
    checks.amount = Boolean(expected && expected === amountText);
  }

  if (options.expectedSkuId != null) {
    checks.sku = skuId === String(options.expectedSkuId);
  }

  if (typeof receipt.payloadDigest === 'string' && receipt.payloadDigest.trim()) {
    checks.digest = constantTimeEqualUtf8(computedDigest, receipt.payloadDigest.trim().toLowerCase());
  }

  const currentMs = nowFn();
  if (receipt.expiresAt != null && receipt.expiresAt !== '') {
    const expMs = parseTimestampMs(receipt.expiresAt);
    checks.ttl = Boolean(expMs !== null && expMs >= currentMs);
  } else if (options.maxAgeMs != null && receipt.issuedAt != null) {
    const issuedMs = parseTimestampMs(receipt.issuedAt);
    checks.ttl = Boolean(issuedMs !== null && currentMs - issuedMs <= options.maxAgeMs);
  }

  const nonceValue = options.nonce ?? receipt.nonce;
  const timestampValue = options.timestamp ?? receipt.issuedAt ?? receipt.paidAt ?? receipt.createdAt;
  let replayReason = null;
  if (options.replayGuard && (nonceValue != null || options.requireNonce)) {
    const guardResult = options.replayGuard.checkAndConsume({
      nonce: nonceValue,
      timestamp: timestampValue,
      orderId,
    });
    checks.replay = guardResult.ok;
    if (!guardResult.ok) {
      replayReason = guardResult.reason;
    }
  }

  let code = 'ok';
  let reason = null;
  if (!checks.signature) {
    code = 'invalid_signature';
    reason = 'HMAC-SHA256 signature mismatch';
  } else if (!checks.amount) {
    code = 'amount_mismatch';
    reason = `amount ${amountText} does not match expected ${normalizeAmountText(options.expectedAmountYuan)}`;
  } else if (!checks.sku) {
    code = 'sku_mismatch';
    reason = `skuId ${skuId} does not match expected ${options.expectedSkuId}`;
  } else if (!checks.digest) {
    code = 'digest_mismatch';
    reason = 'payloadDigest SHA-256 mismatch (receipt metadata tampered)';
  } else if (!checks.ttl) {
    code = 'expired';
    reason = 'receipt TTL expired';
  } else if (!checks.replay) {
    code = replayReason || 'replayed';
    reason = `replay guard rejected receipt (${replayReason})`;
  }

  return {
    ok: code === 'ok',
    code,
    reason,
    checks,
    computedSignature,
    computedDigest,
  };
}

function sanitizeLedgerOrder(order) {
  const amountText = normalizeAmountText(order?.amountYuan) ?? '0.00';
  return {
    orderId: String(order?.orderId ?? ''),
    skuId: String(order?.skuId ?? ''),
    skuName: String(order?.skuName ?? ''),
    channel: String(order?.channel ?? 'vibe_pay'),
    amountYuan: Number(amountText),
    status: String(order?.status ?? 'UNKNOWN'),
    alipayMode: String(order?.alipayMode ?? 'demo'),
    createdAt: order?.createdAt ? String(order.createdAt) : '',
    paidAt: order?.paidAt ? String(order.paidAt) : '',
    deliveredAt: order?.deliveredAt ? String(order.deliveredAt) : '',
    alipayTradeNo: order?.alipayTradeNo ? String(order.alipayTradeNo) : '',
    deliverableFingerprint: order?.deliverableFingerprint ? String(order.deliverableFingerprint) : '',
  };
}

export function exportOrdersLedgerJson(orders, options = {}) {
  const rows = (Array.isArray(orders) ? orders : [])
    .map(sanitizeLedgerOrder)
    .sort((a, b) => a.orderId.localeCompare(b.orderId));

  let totalCents = 0n;
  let settledCents = 0n;
  let deliveredCount = 0;
  const byChannel = {};
  const bySku = {};

  for (const row of rows) {
    const normalized = normalizeAmountText(row.amountYuan) ?? '0.00';
    const [yuan, fen] = normalized.split('.');
    const cents = BigInt(yuan) * 100n + BigInt(fen);
    totalCents += cents;
    const isSettled = row.status === 'DELIVERED' || row.status === 'PAID_VERIFIED';
    if (isSettled) {
      settledCents += cents;
      deliveredCount += 1;
    }
    byChannel[row.channel] = (byChannel[row.channel] || 0) + 1;
    bySku[row.skuId] = (bySku[row.skuId] || 0) + 1;
  }

  const centsToYuanText = (cents) =>
    `${(cents / 100n).toString()}.${(cents % 100n).toString().padStart(2, '0')}`;

  return (
    JSON.stringify(
      {
        schema: LEDGER_SCHEMA,
        exportedAt: options.exportedAt ?? new Date().toISOString(),
        summary: {
          orderCount: rows.length,
          deliveredCount,
          totalAmountYuan: centsToYuanText(totalCents),
          settledAmountYuan: centsToYuanText(settledCents),
          byChannel,
          bySku,
        },
        orders: rows,
      },
      null,
      2,
    ) + '\n'
  );
}

/**
 * Escapes RFC 4180 CSV field and neutralizes spreadsheet formula injection (=, +, -, @, tab, CR).
 */
export function escapeCsvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

const CSV_COLUMNS = [
  'orderId',
  'skuId',
  'skuName',
  'channel',
  'amountYuan',
  'status',
  'alipayMode',
  'createdAt',
  'paidAt',
  'deliveredAt',
  'alipayTradeNo',
  'deliverableFingerprint',
];

export function exportOrdersLedgerCsv(orders) {
  const rows = (Array.isArray(orders) ? orders : [])
    .map(sanitizeLedgerOrder)
    .sort((a, b) => a.orderId.localeCompare(b.orderId));

  const lines = [CSV_COLUMNS.join(',')];
  for (const row of rows) {
    lines.push(
      CSV_COLUMNS.map((col) => {
        if (col === 'amountYuan') return escapeCsvCell(normalizeAmountText(row.amountYuan) ?? '0.00');
        return escapeCsvCell(row[col]);
      }).join(','),
    );
  }
  return lines.join('\n') + '\n';
}
