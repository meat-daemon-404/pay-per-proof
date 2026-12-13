import { expect, it } from 'vitest';
import { runMicroAudit } from '../src/engine/auditors';

it('keeps supplementary characters intact at the 42-unit preview boundary', () => {
  const prefix = '稿'.repeat(41);
  const input = prefix + '𠮷尾';
  const contract = runMicroAudit('contract_audit', input);
  const paper = runMicroAudit('paper_review', input);
  expect(contract.freePreviewFinding.excerpt).toBe(`原文定位：“${prefix}…”`);
  expect(paper.freePreviewFinding.excerpt).toBe(prefix);
  expect(paper.lockedFindings[0].excerpt).toBe(`原文定位：“${prefix}…”`);
});

it('keeps a whole supplementary character that fits exactly', () => {
  const input = '稿'.repeat(40) + '𠮷';
  expect(runMicroAudit('contract_audit', input).freePreviewFinding.excerpt)
    .toBe(`原文定位：“${input}”`);
});

it.each([
  ['方法' + '文'.repeat(45), '😀'],
  ['方法' + '文'.repeat(45), 'e\u0301'],
  ['方法' + '文'.repeat(44), '👩‍🔬'],
])('does not split %s + %s in a matched sentence', (prefix, cluster) => {
  const paper = runMicroAudit('paper_review', prefix + cluster + '尾');
  expect(paper.freePreviewFinding.excerpt).toBe(`原文定位：“${prefix}…”`);
});
