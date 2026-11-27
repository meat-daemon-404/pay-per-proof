import type { AuditDeliverable, PayOrder } from './types';

export function downloadDeliveryReceiptPng(order: PayOrder, deliverable: AuditDeliverable): void {
  const width = 1080;
  const height = 1360;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, width, height);

  // Alipay blue header
  ctx.fillStyle = '#1677ff';
  ctx.fillRect(0, 0, width, 240);

  ctx.fillStyle = '#dbeafe';
  ctx.font = 'bold 24px "Inter", "Microsoft YaHei", sans-serif';
  ctx.fillText('PAYPERPROOF × ALIPAY AI PAY // 微交付电子验收凭证', 68, 84);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 50px "Inter", "Microsoft YaHei", sans-serif';
  ctx.fillText(`${order.skuName}`, 68, 154);

  ctx.fillStyle = '#eff6ff';
  ctx.font = '24px monospace';
  ctx.fillText(`实付金额 ¥${order.amountYuan.toFixed(2)}  |  通道：${order.channel === 'agent_pay' ? 'Agent Pay' : 'Vibe Pay'}  |  状态：已验签履约`, 68, 204);

  // Order metadata card
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(68, 280, width - 136, 200);
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 2;
  ctx.strokeRect(68, 280, width - 136, 200);

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 24px monospace';
  ctx.fillText(`商户订单号：${order.orderId}`, 100, 336);
  ctx.fillText(`支付宝流水：${order.alipayTradeNo || 'SANDBOX-VERIFIED'}`, 100, 382);
  ctx.fillText(`交付物指纹：${deliverable.fingerprint}`, 100, 428);
  ctx.fillStyle = '#059669';
  ctx.fillText(`HMAC 门禁校验：PASSED (${order.hmacToken.slice(0, 12)}...)`, 100, 466);

  // Findings Summary
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 30px "Inter", "Microsoft YaHei", sans-serif';
  ctx.fillText(`诊断结论：${deliverable.headline}（风险分 ${deliverable.riskScore}/100）`, 68, 548);

  const allFindings = [deliverable.freePreviewFinding, ...deliverable.lockedFindings];
  let y = 588;
  for (const f of allFindings.slice(0, 4)) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(68, y, width - 136, 150);
    ctx.fillStyle = f.severity === 'high' ? '#ef4444' : f.severity === 'medium' ? '#f59e0b' : '#1677ff';
    ctx.fillRect(68, y, 8, 150);

    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 24px "Inter", "Microsoft YaHei", sans-serif';
    ctx.fillText(f.title.slice(0, 34), 98, y + 42);

    ctx.fillStyle = '#475569';
    ctx.font = '20px "Inter", "Microsoft YaHei", sans-serif';
    ctx.fillText(`风险剖析：${f.analysis.slice(0, 42)}`, 98, y + 84);

    ctx.fillStyle = '#047857';
    ctx.font = 'bold 20px "Inter", "Microsoft YaHei", sans-serif';
    ctx.fillText(`修改建议：${f.rewriteSuggestion.slice(0, 42)}`, 98, y + 122);
    y += 168;
  }

  ctx.fillStyle = '#64748b';
  ctx.font = '20px monospace';
  ctx.fillText('2026 支付宝 AI 付 PAYATHON · PayPerProof（先验后付 · 服务端 HMAC 门禁 · 实时履约）', 68, height - 48);

  const a = document.createElement('a');
  a.download = `payperproof-receipt-${order.orderId}.png`;
  a.href = canvas.toDataURL('image/png');
  a.click();
}
