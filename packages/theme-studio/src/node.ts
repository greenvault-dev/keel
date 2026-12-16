import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createKeyedLane, errorCode, isPlainName, systemClock } from "@keel-kit/base";
import { writeFileAtomic } from "@keel-kit/file-store";
import { err, ok } from "@keel-kit/result";
import { parseTheme, ThemeFailures } from "@keel-kit/theme";
import { record, type ThemeRecord, type ThemeStore } from "./store.ts";

export { scaffoldTheme, type ThemeRecord, type ThemeStore } from "./store.ts";

const lanes = createKeyedLane();
async function read(path: string): Promise<ThemeRecord | null> {
  try {
    const doc: unknown = JSON.parse(await readFile(path, "utf8"));
    const parsed = parseTheme(doc, "lenient");
    return parsed.ok ? { doc: parsed.value.theme, savedAt: (await stat(path)).mtimeMs } : null;
  } catch (e) {
    if (errorCode(e) === "ENOENT" || e instanceof SyntaxError) return null;
    throw e;
  }
}
async function entries(dir: string) {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((f) => f.isFile() && f.name.endsWith(".json"))
      .map((f) => f.name);
  } catch (e) {
    if (errorCode(e) === "ENOENT") return [];
    throw e;
  }
}
export function fileStore(dir: string): ThemeStore {
  const path = (id: string) => join(dir, id + ".json");
  const archive = (id: string) => join(dir, ".history", id);
  async function load(id: string) {
    if (!isPlainName(id)) return null;
    const r = await read(path(id));
    return r?.doc.id === id ? r : null;
  }
  return {
    load,
    async list() {
      const docs = await Promise.all(
        (await entries(dir)).toSorted().map((f) => load(f.slice(0, -5))),
      );
      return docs.flatMap((r) => (r ? [{ id: r.doc.id, label: r.doc.label }] : []));
    },
    async history(id) {
      const head = await load(id);
      if (!head) return [];
      const past = await Promise.all(
        (await entries(archive(id)))
          .toSorted()
          .toReversed()
          .map(async (f) => {
            const row = await read(join(archive(id), f));
            const savedAt = Number(f.split("_")[1]?.slice(0, -5));
            return row && Number.isFinite(savedAt) ? { ...row, savedAt } : row;
          }),
      );
      return [head, ...past.flatMap((r) => (r ? [r] : []))];
    },
    async save(doc, note) {
      const checked = record(doc, note, systemClock.now());
      if (!checked.ok) return checked;
      const id = checked.value.doc.id;
      if (!isPlainName(id))
        return err(
          ThemeFailures.make("invalid", "Choose a plain file name", {
            issues: [{ path: "id", kind: "schema", message: "Invalid file name" }],
          }),
        );
      return lanes.run(resolve(path(id)), async () => {
        await mkdir(dir, { recursive: true });
        const old = await load(id);
        if (old) {
          await mkdir(archive(id), { recursive: true });
          const index = (await entries(archive(id))).reduce((next, name) => {
            const i = Number(name.split("_")[0]);
            return Number.isSafeInteger(i) ? Math.max(next, i + 1) : next;
          }, 0);
          const saved = await writeFileAtomic(
            join(archive(id), String(index).padStart(12, "0") + "_" + old.savedAt + ".json"),
            JSON.stringify(old.doc, null, 2),
          );
          if (!saved.ok) throw new Error(saved.error.message);
        }
        const written = await writeFileAtomic(
          path(id),
          JSON.stringify(checked.value.doc, null, 2) + "\n",
        );
        if (!written.ok) throw new Error(written.error.message);
        return ok({ ...checked.value, savedAt: (await stat(path(id))).mtimeMs });
      });
    },
  };
}
