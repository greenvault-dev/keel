// SecretManifest: the neutral list of an app's secrets, which deploy tooling renders into whatever pulls
// secrets into mounted files.

import { z } from "zod";
import { RUNTIME_MODES, type RuntimeMode } from "./secret.ts";

export interface SecretManifestEntry {
  /** The variable that holds the secret. */
  name: string;
  /** The variable that names a file holding it instead: `<name>_FILE`. */
  fileVar: string;
  description: string;
  /** The modes in which boot fails without it; empty for an optional secret or a group member. */
  requiredIn: RuntimeMode[];
}

export interface SecretManifest {
  version: 1;
  entries: SecretManifestEntry[];
}

/** Strict: a reader of version 1 rejects a field it does not know. */
export const secretManifestSchema: z.ZodType<SecretManifest> = z.strictObject({
  version: z.literal(1),
  entries: z.array(
    z.strictObject({
      name: z.string().min(1),
      fileVar: z.string().min(1),
      description: z.string(),
      requiredIn: z.array(z.enum(RUNTIME_MODES)),
    }),
  ),
});
