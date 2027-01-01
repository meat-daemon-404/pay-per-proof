import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { computeReceiptDigest, signOrderHmac } from '../server/security.mjs';

const CLI = path.resolve('scripts/verify-receipt.mjs');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppp-cli-'));

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function writeJson(name, data) {
  const filePath = path.join(tempDir, name);
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
  return filePath;
}

describe('verify-receipt CLI', () => {
  it('verifies a valid receipt JSON file and exits 0', () => {
    const receipt = {
      orderId: 'PPP-CLI-1',
      skuId: 'contract_audit',
      amountYuan: 1.99,
      channel: 'vibe_pay',
      status: 'DELIVERED',
      deliverableFingerprint: 'SHA256-SIM-12345678',
      paidAt: '2027-01-01T00:00:00.000Z',
    };
    receipt.hmacToken = signOrderHmac(
      receipt.orderId,
      receipt.skuId,
      receipt.amountYuan,
      receipt.deliverableFingerprint,
      'cli-secret',
    );
    receipt.payloadDigest = computeReceiptDigest(receipt);
    const receiptPath = writeJson('valid.json', receipt);

    const out = execFileSync(
      process.execPath,
      [CLI, 'verify', '--receipt', receiptPath, '--secret', 'cli-secret', '--expect-amount', '1.99', '--json'],
      { encoding: 'utf-8' },
    );
    const parsed = JSON.parse(out);
    expect(parsed.ok).toBe(true);
    expect(parsed.code).toBe('ok');
  });

  it('exits 1 on a tampered receipt payloadDigest', () => {
    const receipt = {
      orderId: 'PPP-CLI-2',
      skuId: 'contract_audit',
      amountYuan: 1.99,
      channel: 'vibe_pay',
      status: 'DELIVERED',
      deliverableFingerprint: 'SHA256-SIM-12345678',
      hmacToken: signOrderHmac('PPP-CLI-2', 'contract_audit', 1.99, 'SHA256-SIM-12345678', 'cli-secret'),
      payloadDigest: '0'.repeat(64),
    };
    const receiptPath = writeJson('tampered.json', receipt);

    let exitCode = 0;
    try {
      execFileSync(
        process.execPath,
        [CLI, 'verify', '--receipt', receiptPath, '--secret', 'cli-secret', '--json'],
        { encoding: 'utf-8' },
      );
    } catch (err) {
      exitCode = err.status;
    }
    expect(exitCode).toBe(1);
  });

  it('exports orders.json into sanitized CSV ledger file', () => {
    const ordersPath = writeJson('orders.json', {
      orders: [
        {
          orderId: 'PPP-LEDGER-1',
          skuId: 'resume_surgery',
          skuName: '简历精修',
          channel: 'agent_pay',
          amountYuan: 2.99,
          status: 'DELIVERED',
          fullDeliverable: { secret: 'HIDDEN' },
        },
      ],
    });
    const outCsv = path.join(tempDir, 'ledger.csv');
    execFileSync(
      process.execPath,
      [CLI, 'export-ledger', '--orders', ordersPath, '--format', 'csv', '--out', outCsv],
      { encoding: 'utf-8' },
    );
    const content = fs.readFileSync(outCsv, 'utf-8');
    expect(content).toContain('PPP-LEDGER-1');
    expect(content).toContain('2.99');
    expect(content).not.toContain('HIDDEN');
  });

  it('prints CLI usage cleanly with --help', () => {
    const out = execFileSync(process.execPath, [CLI, '--help'], { encoding: 'utf-8' });
    expect(out).toContain('verify-receipt.mjs verify');
    expect(out).toContain('export-ledger');
  });
});
