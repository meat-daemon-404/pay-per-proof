export const BATCH_AUDIT_SCHEMA: string;

export interface BatchAnomaly {
  index: number;
  orderId: string;
  severity: 'critical' | 'warning' | 'info';
  code: string;
  message: string;
}

export interface BatchAuditReport {
  schema: string;
  auditedAt: string;
  ok: boolean;
  summary: {
    recordCount: number;
    settledCount: number;
    totalAmountYuan: string;
    settledAmountYuan: string;
    anomalyCount: number;
    criticalCount: number;
    warningCount: number;
    infoCount: number;
    duplicateOrderCount: number;
    duplicateTradeNoCount: number;
    amountMismatchCount: number;
    invalidAmountCount: number;
    signatureFailedCount: number;
  };
  anomalies: BatchAnomaly[];
}

export function auditReceiptBatch(
  records: Array<Record<string, unknown>>,
  options?: {
    expectedSkuPrices?: Record<string, string | number | Array<string | number>>;
    verifySignatures?: boolean;
    secret?: string;
    strict?: boolean;
    auditedAt?: string;
    now?: () => number;
  },
): BatchAuditReport;

export function formatBatchAuditMarkdown(report: BatchAuditReport): string;
