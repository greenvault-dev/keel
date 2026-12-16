import { signature } from "../schema.ts";
import type { ReportRow, ReportStore } from "../server.ts";
export function memoryReportStore(): ReportStore {
  const rows = new Map<string, ReportRow>();
  return {
    async record(report, receivedAt, account) {
      const key = JSON.stringify([account, signature(report)]);
      rows.set(key, {
        report: structuredClone(report),
        receivedAt,
        ...(account === undefined ? {} : { account }),
        count: (rows.get(key)?.count ?? 0) + 1,
      });
    },
    async list({ since = 0, limit }) {
      return structuredClone(
        [...rows.values()]
          .filter((r) => r.receivedAt >= since)
          .toSorted((a, b) => b.receivedAt - a.receivedAt)
          .slice(0, Math.max(0, limit)),
      );
    },
  };
}
