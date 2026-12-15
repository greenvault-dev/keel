import { defineFailures, err, type FailureOf, type Failures, type Result } from "@keel-kit/result";
import { z } from "zod";

const empty = z.object({});
export const BrowserFailures: Failures<{
  pdf_timeout: {};
  too_large: {};
  render_failed: {};
  busy: {};
  aborted: {};
  closed: {};
}> = defineFailures({
  pdf_timeout: empty,
  too_large: empty,
  render_failed: empty,
  busy: empty,
  aborted: empty,
  closed: empty,
});
export type BrowserFailure = FailureOf<typeof BrowserFailures>;
export function failure(kind: BrowserFailure["kind"]): Result<never, BrowserFailure> {
  return err(
    BrowserFailures.make(
      kind,
      kind === "pdf_timeout" ? "PDF rendering timed out" : "PDF " + kind.replaceAll("_", " "),
    ),
  );
}
