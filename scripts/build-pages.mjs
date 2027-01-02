import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  LEDGER_SCHEMA,
  computeReceiptDigest,
  exportOrdersLedgerCsv,
  exportOrdersLedgerJson,
  signOrderHmac,
} from '../server/security.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SITE_DIR = path.join(ROOT, '_site');
const SAMPLES_DIR = path.join(SITE_DIR, 'samples');
const SAMPLE_SECRET = 'payperproof-public-demo-secret-not-live';

fs.rmSync(SITE_DIR, { recursive: true, force: true });
fs.mkdirSync(SAMPLES_DIR, { recursive: true });

// 1. Build deterministic sample orders + signed receipt
const sampleOrders = [
  {
    orderId: 'PPP-DEMO-0001',
    skuId: 'contract_audit',
    skuName: '合同 10 秒避坑扫雷官',
    channel: 'vibe_pay',
    amountYuan: 1.99,
    status: 'DELIVERED',
    alipayMode: 'demo',
    createdAt: '2027-01-01T09:00:00.000Z',
    paidAt: '2027-01-01T09:00:12.000Z',
    deliveredAt: '2027-01-01T09:00:12.000Z',
    alipayTradeNo: '20270101220014DEMO0001',
    deliverableFingerprint: 'SHA256-SIM-4A92C10B',
  },
  {
    orderId: 'PPP-DEMO-0002',
    skuId: 'resume_surgery',
    skuName: '简历 HR 毒舌手术台',
    channel: 'agent_pay',
    amountYuan: 2.99,
    status: 'DELIVERED',
    alipayMode: 'demo',
    createdAt: '2027-01-01T09:10:00.000Z',
    paidAt: '2027-01-01T09:10:04.000Z',
    deliveredAt: '2027-01-01T09:10:04.000Z',
    alipayTradeNo: '20270101220014DEMO0002',
    deliverableFingerprint: 'SHA256-SIM-7F3E2219',
  },
  {
    orderId: 'PPP-DEMO-0003',
    skuId: 'paper_review',
    skuName: '论文摘要与逻辑审稿官',
    channel: 'vibe_pay',
    amountYuan: 0.99,
    status: 'QR_ISSUED',
    alipayMode: 'demo',
    createdAt: '2027-01-01T09:15:00.000Z',
    deliverableFingerprint: 'SHA256-SIM-1C88A0D4',
  },
];

const primaryReceipt = {
  ...sampleOrders[0],
  hmacToken: signOrderHmac(
    sampleOrders[0].orderId,
    sampleOrders[0].skuId,
    sampleOrders[0].amountYuan,
    sampleOrders[0].deliverableFingerprint,
    SAMPLE_SECRET,
  ),
};
primaryReceipt.payloadDigest = computeReceiptDigest(primaryReceipt);

const receiptPath = path.join(SAMPLES_DIR, 'sample-receipt.json');
const ordersRawPath = path.join(ROOT, '.tmp-sample-orders.json');
const ledgerJsonPath = path.join(SAMPLES_DIR, 'sample-ledger.json');
const ledgerCsvPath = path.join(SAMPLES_DIR, 'sample-ledger.csv');
const auditJsonPath = path.join(SAMPLES_DIR, 'sample-audit.json');
const auditMdPath = path.join(SAMPLES_DIR, 'sample-audit.md');

fs.writeFileSync(receiptPath, JSON.stringify(primaryReceipt, null, 2) + '\n', 'utf-8');
fs.writeFileSync(ordersRawPath, JSON.stringify({ orders: sampleOrders }, null, 2) + '\n', 'utf-8');

let verifyOut;
let auditOut;
try {
  // Run the real CLI verifier, ledger exporter & batch auditor
  verifyOut = execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'scripts', 'verify-receipt.mjs'),
      'verify',
      '--receipt',
      receiptPath,
      '--secret',
      SAMPLE_SECRET,
      '--expect-amount',
      '1.99',
      '--expect-sku',
      'contract_audit',
      '--json',
    ],
    { encoding: 'utf-8' },
  );
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'scripts', 'verify-receipt.mjs'),
      'export-ledger',
      '--orders',
      ordersRawPath,
      '--format',
      'csv',
      '--out',
      ledgerCsvPath,
    ],
    { encoding: 'utf-8' },
  );
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'scripts', 'verify-receipt.mjs'),
      'audit-batch',
      '--orders',
      ordersRawPath,
      '--format',
      'json',
      '--out',
      auditJsonPath,
    ],
    { encoding: 'utf-8' },
  );
  execFileSync(
    process.execPath,
    [
      path.join(ROOT, 'scripts', 'verify-receipt.mjs'),
      'audit-batch',
      '--orders',
      ordersRawPath,
      '--format',
      'md',
      '--out',
      auditMdPath,
    ],
    { encoding: 'utf-8' },
  );
  auditOut = fs.readFileSync(auditJsonPath, 'utf-8');
} finally {
  fs.rmSync(ordersRawPath, { force: true });
}

const ledgerJson = exportOrdersLedgerJson(sampleOrders, { exportedAt: '2027-01-01T09:20:00.000Z' });
fs.writeFileSync(ledgerJsonPath, ledgerJson, 'utf-8');
const ledgerCsv = exportOrdersLedgerCsv(sampleOrders);
const verifyObj = JSON.parse(verifyOut);
if (!verifyObj.ok) {
  throw new Error('Sample receipt failed CLI verification: ' + JSON.stringify(verifyObj));
}
const ledgerSummary = JSON.parse(ledgerJson).summary;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; object-src 'none';" />
  <title>PayPerProof v1.2 · 微交付雇佣台</title>
  <style>
    :root { --bg:#0b1020; --panel:#121931; --border:#253156; --text:#eef2ff; --muted:#97a5cc; --accent:#3b82f6; --ok:#22c55e; --code:#080c18; }
    * { box-sizing: border-box; }
    body { margin:0; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; background:var(--bg); color:var(--text); line-height:1.6; }
    .wrap { max-width:1040px; margin:0 auto; padding:28px 20px 64px; }
    header { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:12px; border-bottom:1px solid var(--border); padding-bottom:18px; margin-bottom:28px; }
    .badge { display:inline-block; padding:3px 10px; border-radius:999px; font-size:12px; background:rgba(59,130,246,.16); color:#93c5fd; border:1px solid rgba(59,130,246,.4); }
    .btn { display:inline-block; padding:9px 15px; border-radius:8px; text-decoration:none; font-size:14px; font-weight:600; border:1px solid var(--border); color:var(--text); background:var(--panel); cursor:pointer; }
    .btn-primary { background:var(--accent); border-color:var(--accent); color:#fff; }
    h1 { margin:8px 0 6px; font-size:28px; }
    .sub { color:var(--muted); margin:0; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:14px; margin:24px 0; }
    .card { background:var(--panel); border:1px solid var(--border); border-radius:12px; padding:16px; margin-bottom:18px; }
    .kpi { font-size:24px; font-weight:700; margin:4px 0; }
    .label { font-size:12px; color:var(--muted); text-transform:uppercase; letter-spacing:.04em; }
    .actions { display:flex; flex-wrap:wrap; gap:10px; }
    table { width:100%; border-collapse:collapse; font-size:13px; }
    th, td { text-align:left; padding:9px 10px; border-bottom:1px solid var(--border); }
    th { color:var(--muted); font-weight:600; }
    pre { background:var(--code); border:1px solid var(--border); border-radius:10px; padding:14px; overflow:auto; max-height:300px; font-size:12px; color:#cbd5f5; }
    .ok { color:var(--ok); }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:12px; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <span class="badge">v1.2 · Zero-CDN Security Showcase</span>
        <h1 id="title">微交付雇佣台 · PayPerProof</h1>
        <p class="sub" id="subtitle">Vibe Pay + Agent Pay · 服务端支付门禁 · HMAC/SHA-256 验签与重放防护</p>
      </div>
      <div style="display:flex;gap:8px;align-items:center;">
        <button class="btn" id="langBtn" type="button">EN / 中文</button>
        <a class="btn btn-primary" href="https://github.com/meat-daemon-404/pay-per-proof">GitHub Repo</a>
      </div>
    </header>

    <div class="grid">
      <div class="card"><div class="label" id="lblOrders">样本订单</div><div class="kpi">${ledgerSummary.orderCount}</div><div class="sub">${ledgerSummary.deliveredCount} delivered</div></div>
      <div class="card"><div class="label" id="lblTotal">总金额 (BigInt)</div><div class="kpi">¥${ledgerSummary.totalAmountYuan}</div><div class="sub">Settled: ¥${ledgerSummary.settledAmountYuan}</div></div>
      <div class="card"><div class="label" id="lblVerify">CLI 验签状态</div><div class="kpi ok">PASS</div><div class="mono">${esc(verifyObj.code)}</div></div>
      <div class="card"><div class="label" id="lblSchema">台账 Schema</div><div class="kpi" style="font-size:15px;">${esc(LEDGER_SCHEMA)}</div><div class="sub">RFC 4180 safe CSV</div></div>
    </div>

    <div class="card">
      <h2 style="margin:0 0 10px;font-size:17px;" id="dlHeading">CLI 生成的已验证凭证与脱敏台账</h2>
      <div class="actions">
        <a class="btn" href="./samples/sample-receipt.json" download>⬇ sample-receipt.json</a>
        <a class="btn" href="./samples/sample-ledger.json" download>⬇ sample-ledger.json</a>
        <a class="btn" href="./samples/sample-ledger.csv" download>⬇ sample-ledger.csv</a>
        <a class="btn" href="./samples/sample-audit.json" download>⬇ sample-audit.json</a>
        <a class="btn" href="./samples/sample-audit.md" download>⬇ sample-audit.md</a>
      </div>
    </div>

    <div class="card">
      <h2 style="margin:0 0 12px;font-size:17px;" id="tblHeading">脱敏账本明细</h2>
      <table>
        <thead><tr><th>Order ID</th><th>SKU</th><th>Channel</th><th>Amount</th><th>Status</th><th>Fingerprint</th></tr></thead>
        <tbody>
          ${sampleOrders
            .map(
              (o) =>
                `<tr><td class="mono">${esc(o.orderId)}</td><td>${esc(o.skuName)}</td><td class="mono">${esc(o.channel)}</td><td>¥${o.amountYuan.toFixed(2)}</td><td>${esc(o.status)}</td><td class="mono">${esc(o.deliverableFingerprint)}</td></tr>`,
            )
            .join('\n          ')}
        </tbody>
      </table>
    </div>

    <div class="card">
      <h2 style="margin:0 0 10px;font-size:17px;" id="cliHeading">CLI 验签输出（node scripts/verify-receipt.mjs）</h2>
      <pre>${esc(verifyOut.trim())}</pre>
    </div>

    <div class="card">
      <h2 style="margin:0 0 10px;font-size:17px;" id="csvHeading">CSV 台账预览（防公式注入转义）</h2>
      <pre>${esc(ledgerCsv.trim())}</pre>
    </div>

    <div class="card">
      <h2 style="margin:0 0 10px;font-size:17px;" id="auditHeading">批量审计输出（audit-batch）</h2>
      <pre>${esc(auditOut.trim())}</pre>
    </div>
  </div>
  <script>
    (function(){
      var zh = true;
      document.getElementById('langBtn').addEventListener('click', function(){
        zh = !zh;
        document.getElementById('title').textContent = zh ? '微交付雇佣台 · PayPerProof' : 'PayPerProof v1.1 · Micro-Delivery Escrow';
        document.getElementById('subtitle').textContent = zh ? 'Vibe Pay + Agent Pay · 服务端支付门禁 · HMAC/SHA-256 验签与重放防护' : 'Vibe Pay + Agent Pay · Server-side paywall · HMAC/SHA-256 receipt verifier & replay guard';
        document.getElementById('lblOrders').textContent = zh ? '样本订单' : 'Sample Orders';
        document.getElementById('lblTotal').textContent = zh ? '总金额 (BigInt)' : 'Total (BigInt)';
        document.getElementById('lblVerify').textContent = zh ? 'CLI 验签状态' : 'CLI Verification';
        document.getElementById('lblSchema').textContent = zh ? '台账 Schema' : 'Ledger Schema';
        document.getElementById('dlHeading').textContent = zh ? 'CLI 生成的已验证凭证与脱敏台账' : 'Verified Receipt & Sanitized Ledger Downloads';
        document.getElementById('tblHeading').textContent = zh ? '脱敏账本明细' : 'Sanitized Ledger Entries';
        document.getElementById('cliHeading').textContent = zh ? 'CLI 验签输出（node scripts/verify-receipt.mjs）' : 'CLI Verification Output (node scripts/verify-receipt.mjs)';
        document.getElementById('csvHeading').textContent = zh ? 'CSV 台账预览（防公式注入转义）' : 'CSV Ledger Preview (Formula-Injection Safe)';
      });
    })();
  </script>
</body>
</html>
`;

fs.writeFileSync(path.join(SITE_DIR, 'index.html'), html, 'utf-8');
fs.writeFileSync(path.join(SITE_DIR, '.nojekyll'), '', 'utf-8');

const extHits = html.match(/https?:\/\/(?!github\.com\/meat-daemon-404\/pay-per-proof)/g) || [];
if (extHits.length > 0) {
  throw new Error('Unexpected external URLs in _site/index.html: ' + extHits.join(', '));
}
console.log(`Built _site/ (verified=${verifyObj.ok}, orders=${ledgerSummary.orderCount}, total=${ledgerSummary.totalAmountYuan})`);
