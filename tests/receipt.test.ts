import { expect, it, vi } from 'vitest';
import { downloadDeliveryReceiptPng } from '../src/engine/receipt';
import type { AuditDeliverable, AuditFinding, PayOrder } from '../src/engine/types';

it('keeps the score and complete glyphs within the receipt margins', () => {
  const lines: { text: string; x: number; y: number }[] = [];
  const measureText = (text: string) => ({
    width: Array.from(text).reduce((sum, ch) => sum + (ch === 'i' ? 5 : 20), 0),
  });
  const ctx = {
    fillRect() {}, strokeRect() {}, measureText,
    fillText(text: string, x: number, y: number) { lines.push({ text, x, y }); },
  };
  const canvas = { getContext: () => ctx, toDataURL: () => 'data:image/png,' };
  const link = { click: vi.fn() };
  vi.stubGlobal('document', { createElement: (tag: string) => tag === 'canvas' ? canvas : link });
  const short = { title: '短标题', analysis: '短分析', rewriteSuggestion: '建议' } as AuditFinding;
  const long = {
    title: 'i'.repeat(33) + '😀',
    analysis: '例'.repeat(70),
    rewriteSuggestion: 'i'.repeat(60),
  } as AuditFinding;
  const report = {
    headline: '长'.repeat(80), riskScore: 82,
    freePreviewFinding: short, lockedFindings: [long], fingerprint: 'test',
  } as AuditDeliverable;
  const order = { orderId: 'layout-only', skuName: '示例', amountYuan: 0, hmacToken: '' } as PayOrder;
  try {
    downloadDeliveryReceiptPng(order, report);
  } finally {
    vi.unstubAllGlobals();
  }

  const summary = lines.filter(line => line.y >= 548 && line.y < 1280);
  expect(summary).toHaveLength(7);
  expect(summary[0].text).toMatch(/…（风险分 82\/100）$/);
  expect(summary[1].text).toBe(short.title);
  expect(summary[4].text).toBe(long.title);
  expect(summary[5].text).toMatch(/^风险剖析：例+…$/);
  expect(summary[6].text).toBe('修改建议：' + long.rewriteSuggestion);
  for (const { text, x } of summary) {
    expect(x + measureText(text).width).toBeLessThanOrEqual(1080 - x);
  }
  expect(link.click).toHaveBeenCalledOnce();
});
