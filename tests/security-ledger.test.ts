import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPayPerProofServer } from '../server/index.mjs';
import {
  LEDGER_SCHEMA,
  computeReceiptDigest,
  createReplayGuard,
  escapeCsvCell,
  exportOrdersLedgerCsv,
  exportOrdersLedgerJson,
  normalizeAmountText,
  signOrderHmac,
  verifyReceiptObject,
} from '../server/security.mjs';

function makeSignedReceipt(overrides: Record<string, unknown> = {}, secret = 'test-secret') {
  const base: Record<string, unknown> = {
    orderId: 'PPP-TEST-001',
    skuId: 'contract_audit',
    skuName: '合同 10 秒避坑扫雷官',
    channel: 'vibe_pay',
    amountYuan: 1.99,
    status: 'DELIVERED',
    deliverableFingerprint: 'SHA256-SIM-ABCDEF12',
    paidAt: '2027-01-01T00:00:00.000Z',
    alipayTradeNo: '20270101220014AABBCCDD',
    ...overrides,
  };
  base.hmacToken =
    overrides.hmacToken ??
    signOrderHmac(
      String(base.orderId),
      String(base.skuId),
      base.amountYuan as string | number,
      String(base.deliverableFingerprint),
      secret,
    );
  if (!('payloadDigest' in overrides)) {
    base.payloadDigest = computeReceiptDigest(base);
  }
  return base;
}

describe('pay-per-proof v1.1 replay guard, receipt verifier & ledger exporter', () => {
  const server = createPayPerProofServer({ persistToDisk: false, forceDemoMode: true });
  let baseUrl = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('normalizes yuan amounts strictly without floating-point drift', () => {
    expect(normalizeAmountText('1')).toBe('1.00');
    expect(normalizeAmountText('1.9')).toBe('1.90');
    expect(normalizeAmountText(0.01)).toBe('0.01');
    expect(normalizeAmountText('12345678901234567890.5')).toBe('12345678901234567890.50');
    expect(normalizeAmountText('1.999')).toBeNull();
    expect(normalizeAmountText('-5.00')).toBeNull();
  });

  it('blocks replayed nonces, expired timestamps, and future-skewed timestamps', () => {
    let clock = 1_700_000_000_000;
    const guard = createReplayGuard({ ttlMs: 60_000, maxSkewMs: 10_000, now: () => clock });

    expect(guard.checkAndConsume({ nonce: 'n-1', timestamp: clock, orderId: 'O1' }).ok).toBe(true);
    const replay = guard.checkAndConsume({ nonce: 'n-1', timestamp: clock, orderId: 'O1' });
    expect(replay.ok).toBe(false);
    expect(replay.reason).toBe('replayed');
    expect(replay.status).toBe(409);

    // Same nonce for a different orderId is allowed
    expect(guard.checkAndConsume({ nonce: 'n-1', timestamp: clock, orderId: 'O2' }).ok).toBe(true);

    // Expired timestamp rejected
    expect(guard.checkAndConsume({ nonce: 'n-old', timestamp: clock - 60_001, orderId: 'O1' }).reason).toBe(
      'expired',
    );
    // Future skew rejected
    expect(guard.checkAndConsume({ nonce: 'n-fut', timestamp: clock + 10_001, orderId: 'O1' }).reason).toBe(
      'future_timestamp',
    );

    // Missing nonce / bad timestamp rejected
    expect(guard.checkAndConsume({ nonce: '', timestamp: clock }).reason).toBe('missing_nonce');
    expect(guard.checkAndConsume({ nonce: 'n-bad', timestamp: 'not-a-time' }).reason).toBe(
      'invalid_timestamp',
    );

    // After TTL elapses, expired entries are pruned automatically
    clock += 61_000;
    expect(guard.size()).toBe(0);
    expect(guard.checkAndConsume({ nonce: 'n-1', timestamp: clock, orderId: 'O1' }).ok).toBe(true);
  });

  it('verifies a valid signed receipt with matching amount, sku, digest, TTL, and nonce', () => {
    const nowMs = Date.parse('2027-01-01T00:00:30.000Z');
    const guard = createReplayGuard({ ttlMs: 120_000, maxSkewMs: 60_000, now: () => nowMs });
    const receipt = makeSignedReceipt({
      issuedAt: '2027-01-01T00:00:00.000Z',
      expiresAt: '2027-01-01T00:05:00.000Z',
      nonce: 'cli-nonce-01',
    });

    const first = verifyReceiptObject(receipt, {
      secret: 'test-secret',
      expectedAmountYuan: '1.99',
      expectedSkuId: 'contract_audit',
      replayGuard: guard,
      now: () => nowMs,
    });
    expect(first.ok).toBe(true);
    expect(first.code).toBe('ok');

    const second = verifyReceiptObject(receipt, {
      secret: 'test-secret',
      replayGuard: guard,
      now: () => nowMs,
    });
    expect(second.ok).toBe(false);
    expect(second.code).toBe('replayed');
  });

  it('rejects tampered signature, wrong amount, wrong sku, tampered digest, and expired TTL', () => {
    const receipt = makeSignedReceipt();

    expect(verifyReceiptObject(receipt, { secret: 'wrong-secret' }).code).toBe('invalid_signature');
    expect(
      verifyReceiptObject(receipt, { secret: 'test-secret', expectedAmountYuan: '9.99' }).code,
    ).toBe('amount_mismatch');
    expect(
      verifyReceiptObject(receipt, { secret: 'test-secret', expectedSkuId: 'paper_review' }).code,
    ).toBe('sku_mismatch');

    const tampered = { ...receipt, alipayTradeNo: 'TAMPERED-TRADE-NO' };
    expect(verifyReceiptObject(tampered, { secret: 'test-secret' }).code).toBe('digest_mismatch');

    const expired = makeSignedReceipt({ expiresAt: '2020-01-01T00:00:00.000Z' });
    expect(
      verifyReceiptObject(expired, {
        secret: 'test-secret',
        now: () => Date.parse('2027-01-01T00:00:00.000Z'),
      }).code,
    ).toBe('expired');
  });

  it('rejects multi-byte UTF-8 HMAC tokens and missing required receipt fields cleanly', () => {
    const receipt = makeSignedReceipt({ hmacToken: '中'.repeat(24) });
    expect(verifyReceiptObject(receipt, { secret: 'test-secret' }).code).toBe('invalid_signature');
    expect(verifyReceiptObject({}, { secret: 'test-secret' }).code).toBe('missing_fields');
  });

  it('exports deterministic JSON ledger with exact BigInt cent totals and strips secrets', () => {
    const rawOrders = [
      {
        orderId: 'PPP-B',
        skuId: 'resume_surgery',
        skuName: '简历手术',
        channel: 'agent_pay',
        amountYuan: 2.99,
        status: 'DELIVERED',
        inputText: 'PRIVATE_USER_TEXT',
        fullDeliverable: { secret: 'NEVER_EXPORT' },
      },
      {
        orderId: 'PPP-A',
        skuId: 'contract_audit',
        skuName: '合同扫雷',
        channel: 'vibe_pay',
        amountYuan: 1.99,
        status: 'QR_ISSUED',
      },
    ];
    const json = exportOrdersLedgerJson(rawOrders, { exportedAt: '2027-01-01T00:00:00.000Z' });
    expect(json).not.toContain('PRIVATE_USER_TEXT');
    expect(json).not.toContain('NEVER_EXPORT');
    const parsed = JSON.parse(json) as {
      schema: string;
      summary: { orderCount: number; deliveredCount: number; totalAmountYuan: string; settledAmountYuan: string };
      orders: Array<{ orderId: string }>;
    };
    expect(parsed.schema).toBe(LEDGER_SCHEMA);
    expect(parsed.summary.orderCount).toBe(2);
    expect(parsed.summary.deliveredCount).toBe(1);
    expect(parsed.summary.totalAmountYuan).toBe('4.98');
    expect(parsed.summary.settledAmountYuan).toBe('2.99');
    expect(parsed.orders.map((o) => o.orderId)).toEqual(['PPP-A', 'PPP-B']);
  });

  it('escapes RFC 4180 CSV fields and neutralizes formula injection payloads', () => {
    expect(escapeCsvCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
    expect(escapeCsvCell('+1+1')).toBe("'+1+1");
    expect(escapeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(escapeCsvCell('normal, value')).toBe('"normal, value"');

    const csv = exportOrdersLedgerCsv([
      {
        orderId: 'PPP-CSV',
        skuId: 'contract_audit',
        skuName: '=HYPERLINK("http://evil")',
        channel: 'vibe_pay',
        amountYuan: 1.9,
        status: 'DELIVERED',
      },
    ]);
    const lines = csv.trim().split('\n');
    expect(lines[0]).toContain('orderId,skuId,skuName');
    expect(lines[1]).toContain('"\'=HYPERLINK(""http://evil"")"');
    expect(lines[1]).toContain(',1.90,');
  });

  it('enforces replay-attack nonce guard on POST /api/webhook/alipay and serves GET /api/orders/export', async () => {
    const createResp = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        skuId: 'paper_review',
        skuName: '论文摘要与逻辑审稿官',
        amountYuan: 0.99,
        channel: 'agent_pay',
        inputText: '我们觉得现有的工具非常不好用，所以设计了一个非常厉害的框架。',
      }),
    });
    const { order } = (await createResp.json()) as {
      order: { orderId: string; hmacToken: string };
    };
    const nowTs = Date.now();

    // Expired nonce timestamp rejected with 403
    const expiredHook = await fetch(`${baseUrl}/api/webhook/alipay`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-ppp-nonce': 'nonce-exp',
        'x-ppp-timestamp': String(nowTs - 10 * 60 * 1000),
      },
      body: JSON.stringify({ orderId: order.orderId, hmacToken: order.hmacToken }),
    });
    expect(expiredHook.status).toBe(403);

    // First valid nonce succeeds
    const firstHook = await fetch(`${baseUrl}/api/webhook/alipay`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-ppp-nonce': 'nonce-live-1',
        'x-ppp-timestamp': String(nowTs),
      },
      body: JSON.stringify({ orderId: order.orderId, hmacToken: order.hmacToken }),
    });
    expect(firstHook.status).toBe(200);
    const hookData = (await firstHook.json()) as { order: { payloadDigest?: string } };
    expect(hookData.order.payloadDigest).toMatch(/^[0-9a-f]{64}$/);

    // Replayed nonce rejected with 409
    const replayedHook = await fetch(`${baseUrl}/api/webhook/alipay`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-ppp-nonce': 'nonce-live-1',
        'x-ppp-timestamp': String(nowTs),
      },
      body: JSON.stringify({ orderId: order.orderId, hmacToken: order.hmacToken }),
    });
    expect(replayedHook.status).toBe(409);

    // Ledger JSON & CSV export endpoints
    const exportJsonResp = await fetch(`${baseUrl}/api/orders/export?format=json`);
    expect(exportJsonResp.status).toBe(200);
    expect(exportJsonResp.headers.get('x-content-type-options')).toBe('nosniff');
    const ledger = (await exportJsonResp.json()) as { schema: string; summary: { deliveredCount: number } };
    expect(ledger.schema).toBe(LEDGER_SCHEMA);
    expect(ledger.summary.deliveredCount).toBe(1);

    const exportCsvResp = await fetch(`${baseUrl}/api/orders/export?format=csv`);
    expect(exportCsvResp.status).toBe(200);
    expect(exportCsvResp.headers.get('content-type')).toContain('text/csv');
    expect(await exportCsvResp.text()).toContain(order.orderId);

    const badFormat = await fetch(`${baseUrl}/api/orders/export?format=xml`);
    expect(badFormat.status).toBe(400);
  });
});
