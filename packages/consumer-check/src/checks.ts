// One function per check. Each reads the loaded repository and returns its findings; none reads
// the network or runs a program.

import { ok } from "@keel-kit/result";
import { checkActionPins } from "./action-pins.ts";
import { ADOPTION_FILE, adoptionSchema } from "./adoption.ts";
import type { CheckFinding, ConsumerCheckId, ConsumerConfig } from "./index.ts";
import { LINK_STATE_FILE } from "./link.ts";
import { pnpmSettingsDrift } from "./pnpm-settings.ts";
import {
  escapeRegExp,
  isObject,
  type ParsedObject,
  parseYaml,
  type Read,
  type Repo,
  type TextFile,
} from "./repo.ts";
import { inScopes, scopedName } from "./scope.ts";
import { exactVersion, isExactVersion, satisfies } from "./versions.ts";

/** A check either judges the repository or names the file it could not read. */
type Check = (repo: Repo, config: ConsumerConfig) => Read<CheckFinding[]>;
type PureCheck = (repo: Repo, config: ConsumerConfig) => CheckFinding[];

/** A check that reads only what loadRepo already read, and so always judges. */
const pure =
  (check: PureCheck): Check =>
  (repo, config) =>
    ok(check(repo, config));

const finding = (check: ConsumerCheckId, where: string, message: string): CheckFinding => ({
  check,
  where,
  message,
});

/** Third-party packages that, like keel's own, are exact pins in applications. */
const EXACT_THIRD_PARTY = ["zod"] as const;

/** Dependency fields that install something. peerDependencies are ranges by nature. */
const INSTALL_FIELDS = ["dependencies", "devDependencies", "optionalDependencies"] as const;
const ALL_FIELDS = [...INSTALL_FIELDS, "peerDependencies"] as const;

const LOCAL_SPEC = /^(link|file|portal):/;

function entries(value: unknown): [string, unknown][] {
  return isObject(value) ? Object.entries(value) : [];
}

/** A package name with any "@version" suffix removed: "@s/a@1" is "@s/a", "a@^2" is "a". */
function withoutVersion(spec: string): string {
  const at = spec.indexOf("@", spec.startsWith("@") ? 1 : 0);
  return at === -1 ? spec : spec.slice(0, at);
}

interface Dep {
  readonly where: string;
  readonly field: string;
  /** The key in the manifest; for an alias, the name the code imports. */
  readonly key: string;
  /** The package installed: the alias target for "npm:<name>@<range>", else the key. */
  readonly name: string;
  /** The version spec; for an alias, the range after the target name. */
  readonly spec: string;
}

/** An "npm:<name>@<range>" alias: the target name and its range ("" when none is given). */
function alias(spec: string): { name: string; range: string } | undefined {
  if (!spec.startsWith("npm:")) return undefined;
  const target = spec.slice("npm:".length);
  const name = withoutVersion(target);
  return { name, range: target.slice(name.length + 1) };
}

function deps(repo: Repo, fields: readonly string[]): Dep[] {
  const out: Dep[] = [];
  for (const m of repo.manifests) {
    for (const field of fields) {
      for (const [key, spec] of entries(m.json[field])) {
        if (typeof spec !== "string") continue;
        const target = alias(spec);
        out.push({
          where: m.path,
          field,
          key,
          name: target?.name ?? key,
          spec: target?.range ?? spec,
        });
      }
    }
  }
  return out;
}

/** How a dependency is written in a finding: "zod", or "kr (npm:@s/result)" for an alias. */
const depLabel = (d: Dep): string => (d.key === d.name ? d.name : `${d.key} (npm:${d.name})`);

// The package an override key targets: "a>b@1" (pnpm) targets b, and so do the resolutions paths
// "a/b" and "**/b"; a scoped name keeps its scope.
function overrideTarget(key: string): string {
  const last = key.slice(key.lastIndexOf(">") + 1).trim();
  const segments = last.split("/");
  const tail = segments.at(-1) ?? "";
  const scope = segments.at(-2);
  return withoutVersion(scope?.startsWith("@") === true ? `${scope}/${tail}` : tail);
}

/** Every override in the repository: npm `overrides` (nested), `resolutions`, `pnpm.overrides`, pnpm-workspace `overrides`. */
function overrides(repo: Repo): { where: string; key: string; target: string; value: string }[] {
  const out: { where: string; key: string; target: string; value: string }[] = [];
  const walk = (where: string, prefix: string, value: unknown): void => {
    for (const [key, inner] of entries(value)) {
      const path = prefix === "" ? key : `${prefix} > ${key}`;
      if (key !== ".") {
        const target = overrideTarget(key);
        const self = isObject(inner) ? inner["."] : inner;
        const text = typeof self === "string" ? self : "";
        out.push({ where, key: path, target, value: text });
      }
      if (isObject(inner)) walk(where, path, inner);
    }
  };
  for (const m of repo.manifests) {
    walk(`${m.path} overrides`, "", m.json["overrides"]);
    walk(`${m.path} resolutions`, "", m.json["resolutions"]);
    const pnpm = m.json["pnpm"];
    if (isObject(pnpm)) walk(`${m.path} pnpm.overrides`, "", pnpm["overrides"]);
  }
  if (repo.pnpmWorkspace !== undefined) {
    walk("pnpm-workspace.yaml overrides", "", repo.pnpmWorkspace["overrides"]);
  }
  return out;
}

const noLocalLinks: PureCheck = (repo, config) => {
  const out: CheckFinding[] = [];
  for (const d of deps(repo, ALL_FIELDS)) {
    if (inScopes(d.name, config.scopes) && LOCAL_SPEC.test(d.spec)) {
      out.push(
        finding(
          "no-local-links",
          d.where,
          `${d.field}.${depLabel(d)} is "${d.spec}"; install it from the registry (before a release, from a local one: "Trying packages before a release" in consumer-check's README)`,
        ),
      );
    }
  }
  for (const o of overrides(repo)) {
    if (inScopes(o.target, config.scopes) && LOCAL_SPEC.test(o.value)) {
      out.push(finding("no-local-links", o.where, `${o.key} points at "${o.value}"`));
    }
  }
  const lock = repo.lockfile;
  if (lock?.kind === "pnpm") {
    out.push(...pnpmLockLinks(lock.path, lock.docs, config.scopes));
  } else if (lock?.kind === "npm") {
    for (const [key, entry] of entries(lock.doc["packages"])) {
      const name = key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
      if (!key.includes("node_modules/") || !inScopes(name, config.scopes) || !isObject(entry))
        continue;
      const resolved = entry["resolved"];
      if (
        entry["link"] === true ||
        (typeof resolved === "string" && resolved.startsWith("file:"))
      ) {
        out.push(finding("no-local-links", lock.path, `"${key}" is a local link`));
      }
    }
  }
  return out;
};

/** A lockfile dependency value is a version string, or an object holding one (importers). */
function lockVersion(entry: unknown): string | undefined {
  const version = isObject(entry) ? entry["version"] : entry;
  return typeof version === "string" ? version : undefined;
}

/**
 * An importer's dependency on a member of the same workspace: the manifest spec is `workspace:` and pnpm
 * recorded a `link:` whose target, read from the importer's folder, stays inside the repository. A
 * workspace that lists a folder outside the repository (`../other-checkout/packages/*`) is still a local link.
 */
function isWorkspaceMember(importer: string, entry: unknown, version: string): boolean {
  const specifier = isObject(entry) ? entry["specifier"] : undefined;
  if (typeof specifier !== "string" || !specifier.startsWith("workspace:")) return false;
  if (!version.startsWith("link:")) return false;
  const target = version.slice("link:".length);
  if (target.startsWith("/") || /^[A-Za-z]:/.test(target)) return false;
  const segments: string[] = [];
  for (const segment of [...importer.split("/"), ...target.split(/[/\\]/)]) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") segments.push(segment);
    else if (segments.pop() === undefined) return false;
  }
  return true;
}

/**
 * Every local link a pnpm lockfile records for a listed scope: in the dependencies of an importer,
 * in its top-level `overrides`, and in the `snapshots` and `packages` entries (their dependencies,
 * a key that resolves to a local spec, or a directory resolution). An override or a link removed
 * from the manifests can stay in the lockfile, and the next frozen install uses it. A `workspace:`
 * dependency on a member inside the repository is no local link (see isWorkspaceMember).
 */
function pnpmLockLinks(
  path: string,
  docs: readonly ParsedObject[],
  scopes: readonly string[],
): CheckFinding[] {
  const out: CheckFinding[] = [];
  const report = (message: string): void => {
    out.push(finding("no-local-links", path, message));
  };
  const local = (name: string, version: string | undefined): version is string =>
    inScopes(name, scopes) && version !== undefined && LOCAL_SPEC.test(version);
  for (const doc of docs) {
    for (const [importer, body] of entries(doc["importers"])) {
      for (const field of ALL_FIELDS) {
        for (const [name, entry] of entries(isObject(body) ? body[field] : undefined)) {
          const version = lockVersion(entry);
          if (local(name, version) && !isWorkspaceMember(importer, entry, version))
            report(`importer "${importer}" resolves ${name} to "${version}"`);
        }
      }
    }
    for (const [key, value] of entries(doc["overrides"])) {
      const version = lockVersion(value);
      if (local(overrideTarget(key), version))
        report(`lockfile overrides "${key}" points at "${version}"`);
    }
    for (const section of ["snapshots", "packages"]) {
      for (const [key, body] of entries(doc[section])) {
        const name = withoutVersion(key.replace(/^\//, ""));
        const own = key.replace(/^\//, "").slice(name.length + 1);
        const resolution = isObject(body) ? body["resolution"] : undefined;
        if (local(name, own)) {
          report(`${section} "${key}" is a local link`);
        } else if (
          inScopes(name, scopes) &&
          isObject(resolution) &&
          (resolution["type"] === "directory" || "directory" in resolution)
        ) {
          report(`${section} "${key}" resolves to a local directory`);
        }
        for (const field of INSTALL_FIELDS) {
          for (const [dep, entry] of entries(isObject(body) ? body[field] : undefined)) {
            const version = lockVersion(entry);
            if (local(dep, version)) report(`${section} "${key}" resolves ${dep} to "${version}"`);
          }
        }
      }
    }
  }
  return out;
}

/** The version a `catalog:` spec stands for, or the spec itself. */
function resolveCatalog(repo: Repo, name: string, spec: string): string | undefined {
  if (!spec.startsWith("catalog:")) return spec;
  const catalogName = spec.slice("catalog:".length) || "default";
  const ws = repo.pnpmWorkspace;
  if (ws === undefined) return undefined;
  const named = isObject(ws["catalogs"]) ? ws["catalogs"][catalogName] : undefined;
  const catalog = catalogName === "default" && named === undefined ? ws["catalog"] : named;
  const value = isObject(catalog) ? catalog[name] : undefined;
  return typeof value === "string" ? value : undefined;
}

const exactPins: PureCheck = (repo, config) => {
  const out: CheckFinding[] = [];
  const exactThirdParty: readonly string[] = EXACT_THIRD_PARTY;
  for (const d of deps(repo, INSTALL_FIELDS)) {
    if (!inScopes(d.name, config.scopes) && !exactThirdParty.includes(d.name)) continue;
    if (LOCAL_SPEC.test(d.spec) || d.spec.startsWith("workspace:")) continue;
    const version = resolveCatalog(repo, d.name, d.spec);
    if (version === undefined) {
      out.push(
        finding(
          "exact-pins",
          d.where,
          `${d.field}.${depLabel(d)} is "${d.spec}", which no catalog defines`,
        ),
      );
    } else if (!isExactVersion(version)) {
      const shown = version === d.spec ? `"${d.spec}"` : `"${d.spec}" (${version})`;
      out.push(
        finding(
          "exact-pins",
          d.where,
          `${d.field}.${depLabel(d)} is ${shown}; pin an exact version`,
        ),
      );
    }
  }
  for (const o of overrides(repo)) {
    if (inScopes(o.target, config.scopes) && !LOCAL_SPEC.test(o.value)) {
      out.push(
        finding(
          "exact-pins",
          o.where,
          `${o.key} overrides a keel package; pin it in the manifest instead`,
        ),
      );
    }
  }
  return out;
};

/** The dev-config package, whose pnpm-settings.yaml is the template a pnpm workspace copies. */
const DEV_CONFIG = scopedName("dev-config");
const SETTINGS_TEMPLATE = "pnpm-settings.yaml";

/** The installed template: from the root's node_modules, else the first workspace package that has it. */
function settingsTemplate(repo: Repo): Read<{ path: string; value: unknown } | undefined> {
  for (const m of repo.manifests) {
    const modules = m.dir === "" ? "node_modules" : `${m.dir}/node_modules`;
    const path = `${modules}/${DEV_CONFIG}/${SETTINGS_TEMPLATE}`;
    const text = repo.text(path);
    if (!text.ok) return text;
    if (text.value === undefined) continue;
    const parsed = parseYaml(path, text.value);
    if (!parsed.ok) return parsed;
    return ok({ path, value: parsed.value.value });
  }
  return ok(undefined);
}

const pnpmSettings: Check = (repo, config) => {
  // The settings are pnpm's; an npm repository has no workspace file to hold them.
  if (repo.manager !== "pnpm") return ok([]);
  const file = "pnpm-workspace.yaml";
  const problems: { key: string; message: string }[] = [];
  const template = settingsTemplate(repo);
  if (!template.ok) return template;
  if (template.value === undefined) {
    const declared = deps(repo, INSTALL_FIELDS).some((d) => d.name === DEV_CONFIG);
    problems.push({
      key: "",
      message: declared
        ? `${DEV_CONFIG} is a dependency but is not installed, so there is no ${SETTINGS_TEMPLATE} to compare with; run pnpm install, then keel-check`
        : `${DEV_CONFIG} is not installed, so there is no ${SETTINGS_TEMPLATE} to compare with; add it as a dev dependency and run pnpm install`,
    });
  } else {
    problems.push(
      ...pnpmSettingsDrift(template.value.value, repo.pnpmWorkspace, repo.pnpmWorkspaceDoc),
    );
  }
  // Every listed scope is released through keel's own gate, so the release-age delay skips it. An
  // entry the installed template lists is the template comparison's to report, once.
  const excluded = repo.pnpmWorkspace?.["minimumReleaseAgeExclude"];
  const fromTemplate = isObject(template.value?.value)
    ? template.value.value["minimumReleaseAgeExclude"]
    : undefined;
  for (const scope of config.scopes) {
    const entry = `${scope}/*`;
    if (Array.isArray(fromTemplate) && fromTemplate.includes(entry)) continue;
    if (!Array.isArray(excluded) || !excluded.includes(entry)) {
      problems.push({
        key: "minimumReleaseAgeExclude",
        message: `missing ${JSON.stringify(entry)}`,
      });
    }
  }
  const seen = new Set<string>();
  const out: CheckFinding[] = [];
  for (const p of problems) {
    const where = p.key === "" ? file : `${file} ${p.key}`;
    if (seen.has(`${where}\n${p.message}`)) continue;
    seen.add(`${where}\n${p.message}`);
    out.push(finding("pnpm-settings", where, p.message));
  }
  return ok(out);
};

interface NodePin {
  readonly where: string;
  readonly what: string;
  readonly version: string | undefined;
}

const NODE_IMAGES = new Set(["node", "library/node", "docker.io/node", "docker.io/library/node"]);

/** The node versions a Dockerfile's FROM lines name, with ARG defaults substituted. */
function dockerNodePins(file: TextFile): NodePin[] {
  const pins: NodePin[] = [];
  const args = new Map<string, string>();
  // Stage names (FROM ... AS <name>): a later FROM <name> builds on the stage, not on an image.
  const stages = new Set<string>();
  const lines = file.text.split("\n");
  lines.forEach((line, i) => {
    const arg = /^\s*ARG\s+([A-Za-z_]\w*)=("?)([^"\s]*)\2\s*$/i.exec(line);
    if (arg !== null) args.set(arg[1] ?? "", arg[3] ?? "");
    const from = /^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
    if (from === null) return;
    const known = stages.has((from[1] ?? "").toLowerCase());
    if (from[2] !== undefined) stages.add(from[2].toLowerCase());
    if (known) return;
    const image = (from[1] ?? "").replace(
      /\$\{(\w+)(?::?-([^}]*))?\}|\$(\w+)/g,
      (_m, braced: string | undefined, fallback: string | undefined, bare: string | undefined) =>
        args.get(braced ?? bare ?? "") ?? fallback ?? "",
    );
    const ref = image.split("@")[0] ?? "";
    const slash = ref.lastIndexOf("/");
    const colon = ref.indexOf(":", slash + 1);
    const name = colon === -1 ? ref : ref.slice(0, colon);
    if (!NODE_IMAGES.has(name)) return;
    const tag = colon === -1 ? "" : ref.slice(colon + 1);
    // Only a full x.y.z counts, as for .node-version: "22-alpine" moves with every 22.x release.
    const version = /^v?(\d+\.\d+\.\d+)(?![\d.])/.exec(tag)?.[1];
    pins.push({ where: `${file.path}:${i + 1}`, what: `FROM ${image.split("@")[0]}`, version });
  });
  return pins;
}

function devEnginesNode(json: ParsedObject): string | undefined {
  const devEngines = json["devEngines"];
  const runtime = isObject(devEngines) ? devEngines["runtime"] : undefined;
  const list = Array.isArray(runtime) ? runtime : [runtime];
  for (const r of list) {
    if (isObject(r) && r["name"] === "node" && typeof r["version"] === "string")
      return r["version"];
  }
  return undefined;
}

const nodePins: Check = (repo) => {
  const out: CheckFinding[] = [];
  const pins: NodePin[] = [];
  const ranges: { where: string; range: string }[] = [];
  for (const file of [".node-version", ".nvmrc"]) {
    const text = repo.text(file);
    if (!text.ok) return text;
    if (text.value === undefined) continue;
    const value = text.value.trim();
    pins.push({
      where: file,
      what: file,
      version: exactVersion(value) ? value.replace(/^v/, "") : undefined,
    });
  }
  const root = repo.manifests[0];
  const devEngine = root === undefined ? undefined : devEnginesNode(root.json);
  if (devEngine !== undefined) {
    if (isExactVersion(devEngine))
      pins.push({ where: "package.json", what: "devEngines.runtime", version: devEngine });
    else ranges.push({ where: "package.json devEngines.runtime", range: devEngine });
  }
  for (const d of repo.dockerfiles) pins.push(...dockerNodePins(d));
  for (const m of repo.manifests) {
    const engines = m.json["engines"];
    const node = isObject(engines) ? engines["node"] : undefined;
    if (typeof node === "string") ranges.push({ where: `${m.path} engines.node`, range: node });
  }

  for (const pin of pins.filter((p) => p.version === undefined)) {
    out.push(finding("node-pins", pin.where, `${pin.what} names no exact Node version; pin x.y.z`));
  }
  const versioned = pins.filter((p) => p.version !== undefined);
  const reference = versioned[0];
  if (reference === undefined) return ok(out);
  for (const pin of versioned.slice(1)) {
    if (pin.version !== reference.version) {
      out.push(
        finding(
          "node-pins",
          pin.where,
          `${pin.what} is Node ${pin.version}, but ${reference.what} is ${reference.version}`,
        ),
      );
    }
  }
  for (const r of ranges) {
    const admits = satisfies(reference.version ?? "", r.range);
    if (admits === undefined) {
      out.push(finding("node-pins", r.where, `cannot read the range "${r.range}"`));
    } else if (!admits) {
      out.push(
        finding(
          "node-pins",
          r.where,
          `"${r.range}" excludes Node ${reference.version} from ${reference.what}`,
        ),
      );
    }
  }
  return ok(out);
};

const actionPins: PureCheck = (repo) =>
  checkActionPins(repo.actionFiles).findings.map((f) => finding("action-pins", f.where, f.message));

const SHA256 = "sha256:[0-9a-f]{64}";
/**
 * The text before a word that can only be an image: a compose or workflow `image:` or `container:`,
 * a Dockerfile `FROM`. The bare name counts there.
 */
const IMAGE_SLOT =
  /(?:^|\s)(?:-\s+)?(?:(?:image|container):\s*["']?|FROM\s+(?:--platform=\S+\s+)?)$/i;
/** A Dockerfile `ARG NAME=` default: an image when tagged (`ARG PG=name:17`), not as a bare word. */
const ARG_SLOT = /^\s*ARG\s+\w+=["']?$/;

/**
 * The image references to `pattern` in one line, each with its digest or undefined. A reference is
 * the name with a digest anywhere (`name@sha256:…`, `name:17@sha256:…`); the name with a tag
 * (`name:17`) in an image slot or an `ARG` default; the bare name in an image slot. The same word
 * as a YAML key (`name:`), a URL scheme, user or host (`name://name:pw@name:5432`), a value or an
 * argument (`name:5432`) is not one.
 */
function imageReferences(line: string, pattern: string): (string | undefined)[] {
  const re = new RegExp(
    `(?<![\\w./@-])${escapeRegExp(pattern)}(?:(:[\\w.-]+)(?:@(${SHA256}))?|@(${SHA256}))?(?![\\w/.:@-])`,
    "g",
  );
  const out: (string | undefined)[] = [];
  for (const m of line.matchAll(re)) {
    const [, tag, taggedDigest, bareDigest] = m;
    const digest = taggedDigest ?? bareDigest;
    const before = line.slice(0, m.index);
    if (
      digest !== undefined ||
      IMAGE_SLOT.test(before) ||
      (tag !== undefined && ARG_SLOT.test(before))
    ) {
      out.push(digest);
    }
  }
  return out;
}

const imagePins: Check = (repo, config) => {
  const out: CheckFinding[] = [];
  for (const { pattern, files } of config.pinnedImages ?? []) {
    const digests = new Map<string, string>();
    for (const path of files) {
      const text = repo.text(path);
      if (!text.ok) return text;
      if (text.value === undefined) {
        out.push(finding("image-pins", path, `listed for ${pattern}, but the file does not exist`));
        continue;
      }
      let matches = 0;
      text.value.split("\n").forEach((line, i) => {
        for (const digest of imageReferences(line, pattern)) {
          matches++;
          const where = `${path}:${i + 1}`;
          if (digest === undefined)
            out.push(finding("image-pins", where, `${pattern} has no @sha256 digest`));
          else if (!digests.has(digest)) digests.set(digest, where);
        }
      });
      if (matches === 0)
        out.push(finding("image-pins", path, `${pattern} does not appear; an empty match fails`));
    }
    if (digests.size > 1) {
      out.push(
        finding(
          "image-pins",
          [...digests.values()].join(", "),
          `${pattern} is pinned to ${digests.size} different digests; use one`,
        ),
      );
    }
  }
  return ok(out);
};

function triggers(doc: ParsedObject): string[] {
  const on = doc["on"];
  if (typeof on === "string") return [on];
  if (Array.isArray(on)) return on.filter((t): t is string => typeof t === "string");
  return Object.keys(isObject(on) ? on : {});
}

function jobs(doc: ParsedObject): Map<string, ParsedObject> {
  return new Map(entries(doc["jobs"]).filter((e): e is [string, ParsedObject] => isObject(e[1])));
}

function needsOf(job: ParsedObject): string[] {
  const needs = job["needs"];
  if (typeof needs === "string") return [needs];
  return Array.isArray(needs) ? needs.filter((n): n is string => typeof n === "string") : [];
}

const calls = (job: ParsedObject, workflow: string): boolean =>
  typeof job["uses"] === "string" && new RegExp(`(^|/)${workflow}\\.ya?ml(@|$)`).test(job["uses"]);

const deployPreconditions: PureCheck = (repo) => {
  const out: CheckFinding[] = [];
  let publishes = false;
  for (const wf of repo.workflows) {
    const all = jobs(wf.doc);
    const callers = [...all].filter(([, job]) => calls(job, "k3s-publish"));
    if (callers.length === 0) continue;
    publishes = true;
    const extra = triggers(wf.doc).filter((t) => t !== "push");
    if (extra.length > 0) {
      out.push(
        finding(
          "deploy-preconditions",
          wf.path,
          `calls k3s-publish, so it runs on push only; remove ${extra.join(", ")}`,
        ),
      );
    }
    const seen = new Set<string>();
    const queue = callers.flatMap(([, job]) => needsOf(job));
    while (queue.length > 0) {
      const id = queue.shift() ?? "";
      if (seen.has(id)) continue;
      seen.add(id);
      const job = all.get(id);
      if (job === undefined) continue;
      if ("if" in job) {
        out.push(
          finding(
            "deploy-preconditions",
            `${wf.path} jobs.${id}`,
            "a job the publish needs has an if:; a skip would silently stop the deploy",
          ),
        );
      }
      queue.push(...needsOf(job));
    }
  }
  if (!publishes) return out;
  const gated = repo.workflows.some(
    (wf) =>
      triggers(wf.doc).includes("merge_group") &&
      [...jobs(wf.doc).values()].some((j) => calls(j, "node-gate")),
  );
  if (!gated) {
    out.push(
      finding(
        "deploy-preconditions",
        ".github/workflows",
        "k3s-publish is called, but no workflow runs node-gate on merge_group",
      ),
    );
  }
  return out;
};

const adoptionFile: Check = (repo, config) => {
  const text = repo.text(ADOPTION_FILE);
  if (!text.ok) return text;
  if (text.value === undefined) {
    return ok([
      finding(
        "adoption-file",
        ADOPTION_FILE,
        "missing; list each keel package as planned, adopted or declined",
      ),
    ]);
  }
  let json: unknown;
  try {
    json = JSON.parse(text.value);
  } catch {
    return ok([finding("adoption-file", ADOPTION_FILE, "not valid JSON")]);
  }
  const parsed = adoptionSchema.safeParse(json);
  if (!parsed.success) {
    return ok(
      parsed.error.issues.map((i) =>
        finding("adoption-file", `${ADOPTION_FILE} ${i.path.join(".")}`.trim(), i.message),
      ),
    );
  }
  const out: CheckFinding[] = [];
  const entriesByName = new Map(parsed.data.map((e) => [e.package, e]));
  const used = new Map<string, string>();
  for (const d of deps(repo, ALL_FIELDS)) {
    if (inScopes(d.name, config.scopes) && !used.has(d.name)) used.set(d.name, d.where);
  }
  for (const e of parsed.data) {
    if (!inScopes(e.package, config.scopes)) {
      out.push(
        finding(
          "adoption-file",
          ADOPTION_FILE,
          `${e.package} is outside the scopes ${config.scopes.join(", ")}`,
        ),
      );
    } else if (e.status === "adopted" && !used.has(e.package)) {
      out.push(
        finding(
          "adoption-file",
          ADOPTION_FILE,
          `${e.package} is adopted, but no manifest depends on it`,
        ),
      );
    }
  }
  for (const [name, where] of used) {
    const status = entriesByName.get(name)?.status;
    if (status !== "adopted") {
      out.push(
        finding(
          "adoption-file",
          ADOPTION_FILE,
          `${where} depends on ${name}, which is ${status ?? "not listed"}; mark it adopted`,
        ),
      );
    }
  }
  return ok(out);
};

/** A link state in the root, or in a workspace package that a link from inside it left there. */
const linkState: Check = (repo) => {
  const out: CheckFinding[] = [];
  for (const m of repo.manifests) {
    const path = m.dir === "" ? LINK_STATE_FILE : `${m.dir}/${LINK_STATE_FILE}`;
    const text = repo.text(path);
    if (!text.ok) return text;
    if (text.value !== undefined) {
      out.push(finding("link-state", path, "a keel-link was left behind; run keel-unlink"));
    }
  }
  return ok(out);
};

export const CHECKS: Readonly<Record<ConsumerCheckId, Check>> = {
  "no-local-links": pure(noLocalLinks),
  "exact-pins": pure(exactPins),
  "pnpm-settings": pnpmSettings,
  "node-pins": nodePins,
  "action-pins": pure(actionPins),
  "image-pins": imagePins,
  "deploy-preconditions": pure(deployPreconditions),
  "adoption-file": adoptionFile,
  "link-state": linkState,
};
