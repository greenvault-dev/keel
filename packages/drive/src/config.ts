// Machine identity: `<config>/drive.json`, written by a person and never by the CLI.
import type { Json } from "@keel-kit/base";
import { z } from "zod";

/**
 * What one machine knows about itself. Every field is optional; an absent file is an empty config.
 * Unknown keys are refused, so a misspelt setting is reported instead of ignored.
 */
export interface MachineConfig {
  /** Short alias -> device identifier (a UDID or a serial). Human output shows only the alias. */
  readonly aliases?: Readonly<Record<string, string>>;
  /** Code signing for the device runner and the measurement harness. */
  readonly signing?: { readonly team?: string; readonly bundlePrefix?: string };
  /** The device runner's project, its derived-data folder and its port. */
  readonly runner?: {
    readonly project?: string;
    readonly derivedData?: string;
    readonly port?: number;
  };
  /** Where the measurement harness is built from. */
  readonly harness?: { readonly dir?: string };
  /** The default simulator, by device name and runtime. */
  readonly simulator?: { readonly name?: string; readonly runtime?: string };
  /** Preferred browser channels, most preferred first; the browser package checks the names. */
  readonly channels?: readonly string[];
  /** Base capabilities for a remote device session. */
  readonly appiumCaps?: Readonly<Record<string, Json>>;
}

const text = z.string().min(1);

export const machineConfigSchema: z.ZodType<MachineConfig> = z.strictObject({
  aliases: z.record(text, text).exactOptional(),
  signing: z
    .strictObject({ team: text.exactOptional(), bundlePrefix: text.exactOptional() })
    .exactOptional(),
  runner: z
    .strictObject({
      project: text.exactOptional(),
      derivedData: text.exactOptional(),
      port: z.number().int().min(1).max(65_535).exactOptional(),
    })
    .exactOptional(),
  harness: z.strictObject({ dir: text.exactOptional() }).exactOptional(),
  simulator: z
    .strictObject({ name: text.exactOptional(), runtime: text.exactOptional() })
    .exactOptional(),
  channels: z.array(text).exactOptional(),
  appiumCaps: z.record(z.string(), z.json()).exactOptional(),
});

/**
 * How human output names a device: its alias. A device without one shows no part of its identifier, only
 * `unaliased device`, numbered by `ordinal` (its place in discovery order, from 1) when one is given.
 * Output that shows such a label tells the person to name the device under `aliases` in drive.json.
 * `aliases` maps alias -> device identifier, the same direction as `MachineConfig.aliases`, so pass
 * `config.aliases` as it is: `deviceLabel("SERIAL-1", { "test-phone": "SERIAL-1" })` is `test-phone`.
 */
export function deviceLabel(
  id: string,
  aliases?: Readonly<Record<string, string>>,
  o?: { readonly ordinal?: number },
): string {
  if (aliases !== undefined) {
    for (const [alias, target] of Object.entries(aliases)) if (target === id) return alias;
  }
  return o?.ordinal === undefined ? "unaliased device" : `unaliased device ${o.ordinal}`;
}
