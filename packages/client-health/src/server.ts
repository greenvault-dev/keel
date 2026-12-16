import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";
import { type ClientReport, type HealthSpec, reportSchema } from "./schema.ts";
export interface ReportRow {
  report: ClientReport;
  receivedAt: number;
  account?: string;
  count: number;
}
export interface ReportStore {
  record(r: ClientReport, receivedAt: number, account?: string): Promise<void>;
  list(o: { since?: number; limit: number }): Promise<readonly ReportRow[]>;
}
export const ReportFailures: Failures<{ invalid: {} }> = defineFailures({ invalid: z.object({}) });
export type ReportFailure = FailureOf<typeof ReportFailures>;
export function createReportParser<B extends string>(
  spec: HealthSpec<B>,
): (body: unknown) => Result<ClientReport<B>, ReportFailure> {
  const schema = reportSchema(spec);
  return (body) => {
    const parsed = schema.safeParse(body);
    return parsed.success
      ? ok(parsed.data)
      : err(ReportFailures.make("invalid", "Invalid report", {}));
  };
}
