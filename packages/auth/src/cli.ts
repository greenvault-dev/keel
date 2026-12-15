import type { Secret } from "@keel-kit/env";
import type { AccountResult, Auth } from "./model.ts";

export interface AuthCliIo {
  readPassword(): Promise<Secret>;
  write(text: string): void;
  error(text: string): void;
}
/** argv excludes the executable. Passwords enter through a hidden prompt or stdin. */
export async function runAuthCli<R extends string>(
  auth: Auth<R>,
  argv: readonly string[],
  io: AuthCliIo,
): Promise<number> {
  const [command, subject, arg] = argv;
  function print(value: unknown) {
    io.write(JSON.stringify(value));
    return 0;
  }
  if (command === "list" && argv.length === 1) return print(await auth.accounts.list());
  if (subject && argv.length === 2) {
    if (command === "sessions") return print(await auth.listSessions(subject));
    if (command === "revoke-all") return print(await auth.revokeAll(subject));
    if (command === "loopback") {
      const a = await auth.accounts.get(subject);
      if (!a || a.disabled) {
        io.error("account unavailable");
        return 1;
      }
      io.write(await auth.loopbackLinks.issue(subject));
      return 0;
    }
  }
  if (command === "revoke" && subject && arg && argv.length === 3)
    return print(await auth.revoke(subject, arg));
  let result: Awaited<AccountResult<R>> | undefined;
  if (subject && arg && argv.length === 3) {
    if (command === "ensure" || command === "create")
      result = await auth.accounts[command]({
        identifier: subject,
        role: arg,
        password: await io.readPassword(),
      });
    if (command === "role") result = await auth.accounts.setRole(subject, arg);
  }
  if (subject && argv.length === 2) {
    if (command === "password")
      result = await auth.accounts.setPassword(subject, await io.readPassword());
    if (command === "disable" || command === "enable")
      result = await auth.accounts.disable(subject, command === "disable");
  }
  if (!result) {
    io.error(
      "expected list, create, ensure, password, role, disable, enable, sessions, revoke, revoke-all or loopback",
    );
    return 2;
  }
  if (!result.ok) {
    io.error(result.error.kind);
    return 1;
  }
  return print(result.value);
}
