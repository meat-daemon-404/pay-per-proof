import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMicroAudit } from '../src/engine/auditors';
import { createPayPerProofServer } from '../server/index.mjs';

describe('pay-per-proof auditors, Vibe Pay routes & strict HMAC payment gate', () => {
  const server = createPayPerProofServer({ persistToDisk: false });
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

  it('detects high-risk traps in contract, resume, and paper audits', () => {
    const contract = runMicroAudit(
      'contract_audit',
      '乙方提前离职须支付违约金 10000 元，离职后 2 年内不得在同行业任职且无竞业补偿金，一切知识产权归甲方。',
    );
    expect(contract.riskScore).toBeGreaterThanOrEqual(75);
    expect(contract.lockedFindings.length).toBeGreaterThanOrEqual(2);

    const resume = runMicroAudit('resume_surgery', '负责后端开发，参与了大模型接入，完成了搜索功能，效果很好。');
    expect(resume.freePreviewFinding.title).toContain('零量化指标');

    const rental = runMicroAudit(
      'contract_audit',
      '租期未满提前退房扣除全部押金概不退还，且甲方有权在租期内随时涨租或单方解除合同，到期自动续费。',
    );
    expect(rental.riskScore).toBeGreaterThanOrEqual(75);
    expect(rental.freePreviewFinding.excerpt).toContain('原文定位');
  });

  it('blocks unpaid and tampered delivery requests with HTTP 403 and unlocks only after verified webhook', async () => {
    // 1. Create order
    const createResp = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        skuId: 'contract_audit',
        skuName: '合同 10 秒避坑扫雷官',
        amountYuan: 1.99,
        channel: 'vibe_pay',
        deliverableFingerprint: 'FP-TEST-001',
      }),
    });
    expect(createResp.status).toBe(201);
    const { order } = (await createResp.json()) as {
      order: { orderId: string; hmacToken: string; status: string };
    };
    expect(order.status).toBe('QR_ISSUED');

    // 2. Active trade query before payment MUST report unpaid
    const queryBefore = await fetch(`${baseUrl}/api/orders/${order.orderId}/query`, { method: 'POST' });
    expect(queryBefore.status).toBe(200);
    const queryBeforeData = (await queryBefore.json()) as { paid: boolean };
    expect(queryBeforeData.paid).toBe(false);

    // 3. Unpaid access MUST be blocked with 403
    const unpaidResp = await fetch(
      `${baseUrl}/api/orders/${order.orderId}/deliver?token=${order.hmacToken}`,
    );
    expect(unpaidResp.status).toBe(403);

    // 4. Forged webhook signature MUST be blocked with 403
    const forgedWebhook = await fetch(`${baseUrl}/api/webhook/alipay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: order.orderId, hmacToken: 'FORGED_SIGNATURE_123' }),
    });
    expect(forgedWebhook.status).toBe(403);

    // 5. Official /api/alipay/notify fails closed when unverified/unconfigured
    const rawNotify = await fetch(`${baseUrl}/api/alipay/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `out_trade_no=${order.orderId}&trade_status=TRADE_SUCCESS&sign=INVALID`,
    });
    expect(rawNotify.status).toBe(200);
    expect(await rawNotify.text()).toBe('fail');

    // 6. Legitimate webhook settles & verifies order
    const validWebhook = await fetch(`${baseUrl}/api/webhook/alipay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: order.orderId, hmacToken: order.hmacToken }),
    });
    expect(validWebhook.status).toBe(200);

    // 7. Delivery endpoint now unlocks cleanly with valid HMAC token
    const deliveredResp = await fetch(
      `${baseUrl}/api/orders/${order.orderId}/deliver?token=${order.hmacToken}`,
    );
    expect(deliveredResp.status).toBe(200);
    const deliveredData = (await deliveredResp.json()) as { unlocked: boolean };
    expect(deliveredData.unlocked).toBe(true);
  });

  it('serves GET /payment/return cleanly without 404 for synchronous Alipay return_url', async () => {
    const returnResp = await fetch(`${baseUrl}/payment/return`);
    expect(returnResp.status).toBe(200);
    const html = await returnResp.text();
    expect(html).toContain('<div id="root">');
  });
});
