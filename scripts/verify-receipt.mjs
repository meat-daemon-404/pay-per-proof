import fs from 'node:fs';
import path from 'node:path';
import {
  createReplayGuard,
  exportOrdersLedgerCsv,
  exportOrdersLedgerJson,
  verifyReceiptObject,
} from '../server/security.mjs';
import { auditReceiptBatch, formatBatchAuditMarkdown } from '../server/audit.mjs';

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function usage() {
  return [
    'PayPerProof v1.2 Receipt Verifier, Ledger Exporter & Batch Auditor',
    'Usage:',
    '  node scripts/verify-receipt.mjs verify --receipt <file.json> [--secret <hmac>] [--expect-amount <yuan>] [--expect-sku <id>] [--nonce <n>] [--timestamp <iso|ms>] [--ttl-ms <ms>] [--json]',
    '  node scripts/verify-receipt.mjs export-ledger --orders <data/orders.json> --format <json|csv> [--out <path>]',
    '  node scripts/verify-receipt.mjs audit-batch --orders <data/orders.json> [--secret <hmac>] [--verify-signatures] [--prices <prices.json>] [--format json|md] [--strict] [--out <path>]',
  ].join('\n');
}

function run() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const command = positionals[0];

  if (!command || flags.help || command === '--help' || command === 'help') {
    console.log(usage());
    return 0;
  }

  if (command === 'verify') {
    const receiptPath = flags.receipt;
    if (!receiptPath || typeof receiptPath !== 'string') {
      console.error('Error: --receipt <file.json> is required');
      return 2;
    }
    const raw = fs.readFileSync(path.resolve(receiptPath), 'utf-8');
    const receipt = JSON.parse(raw);
    const ttlMs = flags['ttl-ms'] ? Number(flags['ttl-ms']) : undefined;
    const replayGuard = flags.nonce ? createReplayGuard({ ttlMs }) : undefined;

    const result = verifyReceiptObject(receipt, {
      secret: typeof flags.secret === 'string' ? flags.secret : undefined,
      expectedAmountYuan:
        typeof flags['expect-amount'] === 'string' ? flags['expect-amount'] : undefined,
      expectedSkuId: typeof flags['expect-sku'] === 'string' ? flags['expect-sku'] : undefined,
      replayGuard,
      nonce: typeof flags.nonce === 'string' ? flags.nonce : undefined,
      timestamp: typeof flags.timestamp === 'string' ? flags.timestamp : undefined,
    });

    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.ok) {
      console.log(`OK ${receipt.orderId} digest=${result.computedDigest}`);
    } else {
      console.error(`FAIL [${result.code}] ${result.reason}`);
    }
    return result.ok ? 0 : 1;
  }

  if (command === 'export-ledger') {
    const ordersPath = typeof flags.orders === 'string' ? flags.orders : 'data/orders.json';
    const format = typeof flags.format === 'string' ? flags.format.toLowerCase() : 'json';
    if (format !== 'json' && format !== 'csv') {
      console.error('Error: --format must be json or csv');
      return 2;
    }
    const raw = JSON.parse(fs.readFileSync(path.resolve(ordersPath), 'utf-8'));
    const orders = Array.isArray(raw) ? raw : Array.isArray(raw.orders) ? raw.orders : [];
    const output =
      format === 'csv' ? exportOrdersLedgerCsv(orders) : exportOrdersLedgerJson(orders);

    if (typeof flags.out === 'string') {
      const target = path.resolve(flags.out);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, output, 'utf-8');
      console.log(`Exported ${orders.length} orders to ${target}`);
    } else {
      process.stdout.write(output);
    }
    return 0;
  }

  if (command === 'audit-batch') {
    const ordersPath = typeof flags.orders === 'string' ? flags.orders : 'data/orders.json';
    const format = flags.json
      ? 'json'
      : typeof flags.format === 'string'
        ? flags.format.toLowerCase()
        : 'json';
    if (format !== 'json' && format !== 'md' && format !== 'markdown') {
      console.error('Error: --format must be json or md');
      return 2;
    }
    const raw = JSON.parse(fs.readFileSync(path.resolve(ordersPath), 'utf-8'));
    const orders = Array.isArray(raw) ? raw : Array.isArray(raw.orders) ? raw.orders : [];
    const expectedSkuPrices =
      typeof flags.prices === 'string'
        ? JSON.parse(fs.readFileSync(path.resolve(flags.prices), 'utf-8'))
        : undefined;

    const report = auditReceiptBatch(orders, {
      secret: typeof flags.secret === 'string' ? flags.secret : undefined,
      verifySignatures: Boolean(flags['verify-signatures']),
      expectedSkuPrices,
      strict: Boolean(flags.strict),
    });

    const output =
      format === 'json'
        ? JSON.stringify(report, null, 2) + '\n'
        : formatBatchAuditMarkdown(report);

    if (typeof flags.out === 'string') {
      const target = path.resolve(flags.out);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, output, 'utf-8');
      console.log(`Audited ${orders.length} orders (ok=${report.ok}) -> ${target}`);
    } else {
      process.stdout.write(output);
    }
    return report.ok ? 0 : 1;
  }

  console.error(`Unknown command: ${command}\n\n${usage()}`);
  return 2;
}

try {
  process.exitCode = run();
} catch (err) {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 2;
}
