import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMicroAudit } from '../src/engine/auditors';
import { createPayPerProofServer } from '../server/index.mjs';

describe('pay-per-proof v2 true server paywall, Vibe Pay routes & deliverables', () => {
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

  it('detects high-risk traps in contract, resume, rental, and paper audits', () => {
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

  it('enforces a TRUE server-side paywall: never leaks paid findings/negotiation scripts before payment, unlocks full deliverable after verified settlement', async () => {
    const customRental =
      '租期未满提前退房扣除全部押金概不退还，且甲方有权在租期内随时涨租或单方解除合同，到期自动续费。';

    // 1. Preview endpoint MUST NOT leak lockedFindings, negotiationScript, or cleanRewriteDraft!
    const previewResp = await fetch(`${baseUrl}/api/audit/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ skuId: 'contract_audit', inputText: customRental }),
    });
    expect(previewResp.status).toBe(200);
    const previewJson = (await previewResp.json()) as { preview: Record<string, unknown> };
    expect(previewJson.preview.lockedFindings).toBeUndefined();
    expect(previewJson.preview.negotiationScript).toBeUndefined();
    expect(previewJson.preview.cleanRewriteDraft).toBeUndefined();
    expect(Array.isArray(previewJson.preview.lockedSummaries)).toBe(true);

    // 2. Order creation MUST NOT leak fullDeliverable!
    const createResp = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        skuId: 'contract_audit',
        skuName: '合同 10 秒避坑扫雷官',
        amountYuan: 1.99,
        channel: 'vibe_pay',
        inputText: customRental,
      }),
    });
    expect(createResp.status).toBe(201);
    const created = (await createResp.json()) as {
      order: { orderId: string; hmacToken: string; status: string; fullDeliverable?: unknown };
    };
    expect(created.order.status).toBe('QR_ISSUED');
    expect(created.order.fullDeliverable).toBeUndefined();

    // 3. Unpaid query & delivery MUST remain locked / 403
    const queryBefore = await fetch(`${baseUrl}/api/orders/${created.order.orderId}/query`, { method: 'POST' });
    const queryBeforeData = (await queryBefore.json()) as { paid: boolean; deliverable: unknown };
    expect(queryBeforeData.paid).toBe(false);
    expect(queryBeforeData.deliverable).toBeNull();

    const unpaidResp = await fetch(
      `${baseUrl}/api/orders/${created.order.orderId}/deliver?token=${created.order.hmacToken}`,
    );
    expect(unpaidResp.status).toBe(403);

    // 4. Forged webhook signature MUST be blocked with 403
    const forgedWebhook = await fetch(`${baseUrl}/api/webhook/alipay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: created.order.orderId, hmacToken: 'FORGED_SIGNATURE_123' }),
    });
    expect(forgedWebhook.status).toBe(403);

    // 5. Official /api/alipay/notify fails closed on invalid signature
    const rawNotify = await fetch(`${baseUrl}/api/alipay/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `out_trade_no=${created.order.orderId}&trade_status=TRADE_SUCCESS&sign=INVALID`,
    });
    expect(rawNotify.status).toBe(200);
    expect(await rawNotify.text()).toBe('fail');

    // 6. Legitimate settlement unlocks full server-held deliverable (including negotiation script & clean rewrite!)
    const validWebhook = await fetch(`${baseUrl}/api/webhook/alipay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: created.order.orderId, hmacToken: created.order.hmacToken }),
    });
    expect(validWebhook.status).toBe(200);

    const deliveredResp = await fetch(
      `${baseUrl}/api/orders/${created.order.orderId}/deliver?token=${created.order.hmacToken}`,
    );
    expect(deliveredResp.status).toBe(200);
    const deliveredData = (await deliveredResp.json()) as {
      unlocked: boolean;
      order: { inputText?: string };
      deliverable: { lockedFindings: unknown[]; negotiationScript?: string; cleanRewriteDraft?: string };
    };
    expect(deliveredData.unlocked).toBe(true);
    expect(deliveredData.order.inputText).toBe(customRental);
    expect(deliveredData.deliverable.lockedFindings.length).toBeGreaterThanOrEqual(2);
    expect(deliveredData.deliverable.negotiationScript).toContain('高情商沟通话术');
    expect(deliveredData.deliverable.cleanRewriteDraft).toBeTruthy();
  });

  it('serves GET /payment/return cleanly without 404 for synchronous Alipay return_url', async () => {
    const returnResp = await fetch(`${baseUrl}/payment/return`);
    expect(returnResp.status).toBe(200);
    expect(returnResp.headers.get('x-content-type-options')).toBe('nosniff');
    const html = await returnResp.text();
    expect(html).toContain('<div id="root">');
  });

  it('rejects multi-byte UTF-8 forged tokens and malformed URL encodings without crashing', async () => {
    const createResp = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        skuId: 'contract_audit',
        skuName: '合同 10 秒避坑扫雷官',
        amountYuan: 1.99,
        channel: 'vibe_pay',
        inputText: '乙方提前离职须支付违约金 10000 元。',
      }),
    });
    const { order } = (await createResp.json()) as { order: { orderId: string } };
    const multibyteToken = encodeURIComponent('中'.repeat(24));
    const deliverBad = await fetch(`${baseUrl}/api/orders/${order.orderId}/deliver?token=${multibyteToken}`);
    expect(deliverBad.status).toBe(403);

    const badUri = await fetch(`${baseUrl}/api/orders/%E0%A4%A/deliver?token=abc`);
    expect(badUri.status).toBe(400);
  });
});
