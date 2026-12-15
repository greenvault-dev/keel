import { type DriveErrorCode, type DriveFailure, DriveFailures } from "@keel-kit/drive";
import { err, type Result } from "@keel-kit/result";
export function fail(
  kind: DriveErrorCode,
  message: string,
  hint = "Check the browser session and try again",
): Result<never, DriveFailure> {
  return err(DriveFailures.make(kind, message, { hint }));
}
