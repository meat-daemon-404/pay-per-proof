import { normalizeAmountText, verifyReceiptObject } from './security.mjs';

export const BATCH_AUDIT_SCHEMA = 'pay-per-proof/batch-audit/1.2';

function toCents(amountValue) {
  const norm = normalizeAmountText(amountValue);
  if (!norm) return null;
  const [yuan, fen] = norm.split('.');
  return BigInt(yuan) * 100n + BigInt(fen);
}

function centsToYuanText(cents) {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  return `${negative ? '-' : ''}${(abs / 100n).toString()}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/**
 * Audits a batch of orders/receipts for duplicate orderIds, duplicate Alipay trade numbers,
 * invalid/mismatched amounts, SKU mismatches, HMAC/digest failures, and settled-without-paidAt gaps.
 */
export function auditReceiptBatch(records, options = {}) {
  const list = Array.isArray(records) ? records : [];
  const expectedSkuPrices = options.expectedSkuPrices || {};
  const verifySignatures = Boolean(options.verifySignatures);
  const secret = options.secret;
  const nowFn = options.now ?? (() => Date.now());

  const anomalies = [];
  const seenOrderIds = new Map();
  const seenTradeNos = new Map();
  const seenFingerprints = new Map();

  let totalCents = 0n;
  let settledCents = 0n;
  let settledCount = 0;
  let invalidAmountCount = 0;
  let signatureFailedCount = 0;
  let duplicateOrderCount = 0;
  let duplicateTradeNoCount = 0;
  let amountMismatchCount = 0;

  for (let i = 0; i < list.length; i += 1) {
    const rec = list[i];
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
      anomalies.push({
        index: i,
        orderId: '',
        severity: 'critical',
        code: 'malformed_record',
        message: 'Record must be a JSON object',
      });
      continue;
    }

    const orderId = typeof rec.orderId === 'string' ? rec.orderId.trim() : '';
    const skuId = typeof rec.skuId === 'string' ? rec.skuId.trim() : '';
    const status = typeof rec.status === 'string' ? rec.status.trim() : 'UNKNOWN';
    const tradeNo = typeof rec.alipayTradeNo === 'string' ? rec.alipayTradeNo.trim() : '';
    const fingerprint =
      typeof rec.deliverableFingerprint === 'string' ? rec.deliverableFingerprint.trim() : '';

    if (!orderId) {
      anomalies.push({
        index: i,
        orderId: '',
        severity: 'critical',
        code: 'missing_order_id',
        message: 'Missing or empty orderId',
      });
    } else if (seenOrderIds.has(orderId)) {
      duplicateOrderCount += 1;
      anomalies.push({
        index: i,
        orderId,
        severity: 'critical',
        code: 'duplicate_order_id',
        message: `Duplicate orderId "${orderId}" (first seen at index ${seenOrderIds.get(orderId)})`,
      });
    } else {
      seenOrderIds.set(orderId, i);
    }

    if (tradeNo) {
      if (seenTradeNos.has(tradeNo)) {
        duplicateTradeNoCount += 1;
        anomalies.push({
          index: i,
          orderId,
          severity: 'critical',
          code: 'duplicate_trade_no',
          message: `Duplicate alipayTradeNo "${tradeNo}" shared with "${seenTradeNos.get(tradeNo)}"`,
        });
      } else {
        seenTradeNos.set(tradeNo, orderId || `#${i}`);
      }
    }

    const cents = toCents(rec.amountYuan);
    if (cents === null || cents <= 0n) {
      invalidAmountCount += 1;
      anomalies.push({
        index: i,
        orderId,
        severity: 'critical',
        code: 'invalid_amount',
        message: `Invalid or non-positive amountYuan: ${String(rec.amountYuan)}`,
      });
    } else {
      totalCents += cents;
      const isSettled = status === 'DELIVERED' || status === 'PAID_VERIFIED';
      if (isSettled) {
        settledCount += 1;
        settledCents += cents;
      }

      if (skuId && Object.prototype.hasOwnProperty.call(expectedSkuPrices, skuId)) {
        const expected = expectedSkuPrices[skuId];
        const allowedList = Array.isArray(expected) ? expected : [expected];
        const allowedCents = allowedList.map(toCents).filter((c) => c !== null);
        if (allowedCents.length > 0 && !allowedCents.includes(cents)) {
          amountMismatchCount += 1;
          anomalies.push({
            index: i,
            orderId,
            severity: 'warning',
            code: 'amount_mismatch',
            message: `Order "${orderId}" SKU "${skuId}" charged ${centsToYuanText(cents)}, expected ${allowedCents.map(centsToYuanText).join(' or ')}`,
          });
        }
      }
    }

    const isSettled = status === 'DELIVERED' || status === 'PAID_VERIFIED';
    if (isSettled && !rec.paidAt) {
      anomalies.push({
        index: i,
        orderId,
        severity: 'warning',
        code: 'settled_without_paid_at',
        message: `Settled order "${orderId}" (${status}) is missing paidAt timestamp`,
      });
    }

    if (fingerprint && isSettled) {
      const fpKey = `${skuId}:${fingerprint}`;
      if (seenFingerprints.has(fpKey)) {
        anomalies.push({
          index: i,
          orderId,
          severity: 'info',
          code: 'reused_deliverable_fingerprint',
          message: `Deliverable fingerprint "${fingerprint}" reused across settled orders "${seenFingerprints.get(fpKey)}" and "${orderId}"`,
        });
      } else {
        seenFingerprints.set(fpKey, orderId || `#${i}`);
      }
    }

    if (verifySignatures || rec.hmacToken) {
      const verification = verifyReceiptObject(rec, {
        secret,
        now: nowFn,
      });
      if (!verification.ok && (verifySignatures || verification.code !== 'missing_fields')) {
        signatureFailedCount += 1;
        anomalies.push({
          index: i,
          orderId,
          severity: 'critical',
          code: `receipt_${verification.code}`,
          message: `Receipt verification failed for "${orderId}": ${verification.reason}`,
        });
      }
    }
  }

  const criticalCount = anomalies.filter((a) => a.severity === 'critical').length;
  const warningCount = anomalies.filter((a) => a.severity === 'warning').length;
  const infoCount = anomalies.filter((a) => a.severity === 'info').length;

  return {
    schema: BATCH_AUDIT_SCHEMA,
    auditedAt: options.auditedAt ?? new Date(nowFn()).toISOString(),
    ok: criticalCount === 0 && (options.strict ? warningCount === 0 : true),
    summary: {
      recordCount: list.length,
      settledCount,
      totalAmountYuan: centsToYuanText(totalCents),
      settledAmountYuan: centsToYuanText(settledCents),
      anomalyCount: anomalies.length,
      criticalCount,
      warningCount,
      infoCount,
      duplicateOrderCount,
      duplicateTradeNoCount,
      amountMismatchCount,
      invalidAmountCount,
      signatureFailedCount,
    },
    anomalies,
  };
}

export function formatBatchAuditMarkdown(report) {
  const s = report.summary;
  const lines = [
    '# PayPerProof Batch Receipt Audit Report',
    '',
    `- Schema: \`${report.schema}\``,
    `- Status: **${report.ok ? 'PASS' : 'FAIL'}**`,
    `- Audited At: \`${report.auditedAt}\``,
    `- Records: \`${s.recordCount}\` (settled: \`${s.settledCount}\`)`,
    `- Total / Settled (BigInt): \`¥${s.totalAmountYuan}\` / \`¥${s.settledAmountYuan}\``,
    `- Anomalies: \`${s.anomalyCount}\` (critical: \`${s.criticalCount}\`, warning: \`${s.warningCount}\`, info: \`${s.infoCount}\`)`,
    '',
    '## Anomalies',
    '',
  ];

  if (report.anomalies.length === 0) {
    lines.push('_No anomalies detected._');
  } else {
    lines.push('| Severity | Code | Order ID | Message |');
    lines.push('| --- | --- | --- | --- |');
    for (const a of report.anomalies) {
      const msg = String(a.message).replace(/\|/g, '\\|');
      lines.push(`| ${a.severity.toUpperCase()} | \`${a.code}\` | \`${a.orderId || '-'}\` | ${msg} |`);
    }
  }
  return lines.join('\n') + '\n';
}
