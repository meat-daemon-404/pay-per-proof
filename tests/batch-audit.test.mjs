import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { BATCH_AUDIT_SCHEMA, auditReceiptBatch, formatBatchAuditMarkdown } from '../server/audit.mjs';
import { computeReceiptDigest, signOrderHmac } from '../server/security.mjs';

const CLI = path.resolve('scripts/verify-receipt.mjs');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppp-batch-'));

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function makeOrder(overrides = {}, secret = 'batch-secret') {
  const base = {
    orderId: 'PPP-B-001',
    skuId: 'contract_audit',
    skuName: '合同扫雷',
    channel: 'vibe_pay',
    amountYuan: 1.99,
    status: 'DELIVERED',
    paidAt: '2027-01-01T00:00:00.000Z',
    alipayTradeNo: 'TRADE-001',
    deliverableFingerprint: 'SHA256-SIM-0001',
    ...overrides,
  };
  if (!('hmacToken' in overrides)) {
    base.hmacToken = signOrderHmac(
      String(base.orderId),
      String(base.skuId),
      base.amountYuan,
      String(base.deliverableFingerprint),
      secret,
    );
  }
  if (!('payloadDigest' in overrides) && base.hmacToken) {
    base.payloadDigest = computeReceiptDigest(base);
  }
  return base;
}

describe('pay-per-proof v1.2 batch receipt audit & anomaly detector', () => {
  it('passes cleanly on valid unique receipts with exact BigInt sums', () => {
    const orders = [
      makeOrder({ orderId: 'PPP-1', skuId: 'contract_audit', amountYuan: 1.99, alipayTradeNo: 'T1', deliverableFingerprint: 'FP1' }),
      makeOrder({ orderId: 'PPP-2', skuId: 'resume_surgery', amountYuan: 2.99, alipayTradeNo: 'T2', deliverableFingerprint: 'FP2' }),
      makeOrder({ orderId: 'PPP-3', skuId: 'paper_review', amountYuan: 0.99, status: 'QR_ISSUED', paidAt: undefined, alipayTradeNo: '', deliverableFingerprint: 'FP3' }),
    ];
    const report = auditReceiptBatch(orders, {
      secret: 'batch-secret',
      verifySignatures: true,
      expectedSkuPrices: {
        contract_audit: [1.99, 0.01],
        resume_surgery: [2.99, 0.01],
        paper_review: [0.99, 0.01],
      },
      auditedAt: '2027-01-01T01:00:00.000Z',
    });
    expect(report.schema).toBe(BATCH_AUDIT_SCHEMA);
    expect(report.ok).toBe(true);
    expect(report.summary.recordCount).toBe(3);
    expect(report.summary.settledCount).toBe(2);
    expect(report.summary.totalAmountYuan).toBe('5.97');
    expect(report.summary.settledAmountYuan).toBe('4.98');
    expect(report.anomalies).toEqual([]);
  });

  it('detects duplicate orderId and duplicate alipayTradeNo as critical', () => {
    const orders = [
      makeOrder({ orderId: 'PPP-DUP', alipayTradeNo: 'T-SAME', deliverableFingerprint: 'FP1' }),
      makeOrder({ orderId: 'PPP-DUP', alipayTradeNo: 'T-SAME', deliverableFingerprint: 'FP2' }),
    ];
    const report = auditReceiptBatch(orders, { secret: 'batch-secret', verifySignatures: true });
    expect(report.ok).toBe(false);
    expect(report.summary.duplicateOrderCount).toBe(1);
    expect(report.summary.duplicateTradeNoCount).toBe(1);
    expect(report.summary.criticalCount).toBeGreaterThanOrEqual(2);
  });

  it('detects SKU price mismatch and allows judge test price when listed', () => {
    const orders = [
      makeOrder({ orderId: 'PPP-M1', skuId: 'contract_audit', amountYuan: 0.50, alipayTradeNo: 'T1', deliverableFingerprint: 'FP1' }),
      makeOrder({ orderId: 'PPP-M2', skuId: 'contract_audit', amountYuan: 0.01, alipayTradeNo: 'T2', deliverableFingerprint: 'FP2' }),
    ];
    const report = auditReceiptBatch(orders, {
      secret: 'batch-secret',
      verifySignatures: true,
      expectedSkuPrices: { contract_audit: [1.99, 0.01] },
    });
    expect(report.ok).toBe(true);
    expect(report.summary.amountMismatchCount).toBe(1);
    expect(report.summary.warningCount).toBe(1);

    const strictReport = auditReceiptBatch(orders, {
      secret: 'batch-secret',
      verifySignatures: true,
      expectedSkuPrices: { contract_audit: [1.99, 0.01] },
      strict: true,
    });
    expect(strictReport.ok).toBe(false);
  });

  it('detects tampered HMAC signature and tampered payloadDigest', () => {
    const orders = [
      makeOrder({ orderId: 'PPP-SIG', hmacToken: 'BAD_TOKEN_12345678901234', alipayTradeNo: 'T1' }),
      makeOrder({ orderId: 'PPP-DIG', payloadDigest: 'a'.repeat(64), alipayTradeNo: 'T2' }),
    ];
    const report = auditReceiptBatch(orders, { secret: 'batch-secret', verifySignatures: true });
    expect(report.ok).toBe(false);
    expect(report.summary.signatureFailedCount).toBe(2);
  });

  it('flags invalid/non-positive amounts and missing orderId', () => {
    const orders = [
      makeOrder({ orderId: '', amountYuan: 0, alipayTradeNo: 'T1' }),
      makeOrder({ orderId: 'PPP-NEG', amountYuan: -1.99, alipayTradeNo: 'T2' }),
      'not-an-object',
    ];
    const report = auditReceiptBatch(orders, { secret: 'batch-secret' });
    expect(report.ok).toBe(false);
    expect(report.summary.invalidAmountCount).toBe(2);
    expect(report.anomalies.some((a) => a.code === 'missing_order_id')).toBe(true);
    expect(report.anomalies.some((a) => a.code === 'malformed_record')).toBe(true);
  });

  it('flags settled order missing paidAt and reused deliverable fingerprints', () => {
    const orders = [
      makeOrder({ orderId: 'PPP-F1', paidAt: undefined, alipayTradeNo: 'T1', deliverableFingerprint: 'SAME-FP' }),
      makeOrder({ orderId: 'PPP-F2', alipayTradeNo: 'T2', deliverableFingerprint: 'SAME-FP' }),
    ];
    const report = auditReceiptBatch(orders, { secret: 'batch-secret', verifySignatures: true });
    expect(report.anomalies.some((a) => a.code === 'settled_without_paid_at')).toBe(true);
    expect(report.anomalies.some((a) => a.code === 'reused_deliverable_fingerprint')).toBe(true);
  });

  it('handles empty arrays and formats Markdown reports cleanly', () => {
    const empty = auditReceiptBatch([], { auditedAt: '2027-01-01T00:00:00.000Z' });
    expect(empty.ok).toBe(true);
    expect(empty.summary.totalAmountYuan).toBe('0.00');
    expect(formatBatchAuditMarkdown(empty)).toContain('_No anomalies detected._');

    const bad = auditReceiptBatch([makeOrder({ orderId: 'PPP-1', amountYuan: 'bad' })]);
    const md = formatBatchAuditMarkdown(bad);
    expect(md).toContain('Status: **FAIL**');
    expect(md).toContain('`invalid_amount`');
  });

  it('runs CLI audit-batch in JSON and Markdown modes with proper exit codes', () => {
    const cleanFile = path.join(tempDir, 'clean.json');
    fs.writeFileSync(
      cleanFile,
      JSON.stringify({
        orders: [
          makeOrder({ orderId: 'PPP-C1', alipayTradeNo: 'TC1', deliverableFingerprint: 'FP1' }),
          makeOrder({ orderId: 'PPP-C2', skuId: 'resume_surgery', amountYuan: 2.99, alipayTradeNo: 'TC2', deliverableFingerprint: 'FP2' }),
        ],
      }),
      'utf-8',
    );
    const out = execFileSync(
      process.execPath,
      [CLI, 'audit-batch', '--orders', cleanFile, '--secret', 'batch-secret', '--verify-signatures', '--json'],
      { encoding: 'utf-8' },
    );
    const parsed = JSON.parse(out);
    expect(parsed.ok).toBe(true);
    expect(parsed.summary.totalAmountYuan).toBe('4.98');

    const dirtyFile = path.join(tempDir, 'dirty.json');
    fs.writeFileSync(
      dirtyFile,
      JSON.stringify({
        orders: [
          makeOrder({ orderId: 'PPP-D1', alipayTradeNo: 'TD1' }),
          makeOrder({ orderId: 'PPP-D1', alipayTradeNo: 'TD1' }),
        ],
      }),
      'utf-8',
    );
    let rc = 0;
    try {
      execFileSync(process.execPath, [CLI, 'audit-batch', '--orders', dirtyFile, '--format', 'md'], {
        encoding: 'utf-8',
      });
    } catch (err) {
      rc = err.status ?? -1;
    }
    expect(rc).toBe(1);
  });

  it('supports price map JSON file via CLI --prices option', () => {
    const ordersFile = path.join(tempDir, 'price-orders.json');
    const pricesFile = path.join(tempDir, 'prices.json');
    fs.writeFileSync(
      ordersFile,
      JSON.stringify({ orders: [makeOrder({ orderId: 'PPP-P1', amountYuan: 5.00 })] }),
      'utf-8',
    );
    fs.writeFileSync(pricesFile, JSON.stringify({ contract_audit: [1.99, 0.01] }), 'utf-8');

    let rc = 0;
    try {
      execFileSync(
        process.execPath,
        [CLI, 'audit-batch', '--orders', ordersFile, '--prices', pricesFile, '--strict', '--json'],
        { encoding: 'utf-8' },
      );
    } catch (err) {
      rc = err.status ?? -1;
    }
    expect(rc).toBe(1);
  });

  it('preserves BigInt precision across large cumulative totals', () => {
    const orders = Array.from({ length: 10 }, (_, idx) =>
      makeOrder({
        orderId: `PPP-SUM-${idx}`,
        amountYuan: 0.10,
        alipayTradeNo: `TS-${idx}`,
        deliverableFingerprint: `FPS-${idx}`,
      }),
    );
    const report = auditReceiptBatch(orders, { secret: 'batch-secret', verifySignatures: true });
    expect(report.summary.totalAmountYuan).toBe('1.00');
    expect(report.summary.settledAmountYuan).toBe('1.00');
  });
});
