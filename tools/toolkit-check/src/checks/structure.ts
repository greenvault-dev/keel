// Checks over names and the package graph: manifest, unique-names, publisher, map-deps, cycles, waves and
// fixed-groups.
import { isDeepStrictEqual } from "node:util";
import { type Context, listSome } from "../context.ts";
import { manifestEdges, PRESETS_PACKAGE, PUBLISHER_FILE, scopePrefix } from "../workspace.ts";

const KEBAB = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const SCOPE = /^@[a-z0-9][a-z0-9-]*$/;

/** Every package.json was read and carries a valid `keel` field (load findings are made while loading). */
export function checkManifest(ctx: Context): void {
  ctx.examine("manifest", ctx.ws.packages.length + ctx.ws.loadFindings.length);
}

export function checkUniqueNames(ctx: Context): void {
  const { ws } = ctx;
  const seen = new Map<string, string>();
  for (const pkg of ws.packages) {
    ctx.examine("unique-names");
    const where = `${pkg.dir}/package.json`;
    const earlier = seen.get(pkg.json.name);
    if (earlier !== undefined)
      ctx.find("unique-names", where, `name ${pkg.json.name} is also used by ${earlier}`);
    else seen.set(pkg.json.name, where);
    if (!KEBAB.test(pkg.shortName))
      ctx.find("unique-names", where, `name ${JSON.stringify(pkg.shortName)} is not kebab-case`);
    const folder = pkg.dir.slice(pkg.dir.lastIndexOf("/") + 1);
    if (folder !== pkg.shortName)
      ctx.find(
        "unique-names",
        where,
        `folder ${folder} differs from the package name ${pkg.shortName}`,
      );
    const entry = ctx.mapByName.get(pkg.shortName);
    if (entry === undefined) {
      ctx.find("unique-names", where, `${pkg.shortName} has no entry in keel-map.json`);
      continue;
    }
    if (pkg.keel !== undefined && entry.layer !== pkg.keel.layer)
      ctx.find(
        "unique-names",
        where,
        `keel.layer is ${pkg.keel.layer} but keel-map.json says ${entry.layer}`,
      );
    if (entry.home !== "keel")
      ctx.find(
        "unique-names",
        ctx.mapWhere(entry),
        `set "home" of ${pkg.shortName} to "keel": the package lives in this workspace, but keel-map.json gives it the home ${JSON.stringify(entry.home)}`,
      );
  }
  const mapNames = new Set<string>();
  for (const entry of ws.map) {
    ctx.examine("unique-names");
    if (mapNames.has(entry.name))
      ctx.find("unique-names", ctx.mapWhere(entry), `${entry.name} is listed twice`);
    mapNames.add(entry.name);
    if (!KEBAB.test(entry.name))
      ctx.find(
        "unique-names",
        ctx.mapWhere(entry),
        `${JSON.stringify(entry.name)} is not kebab-case`,
      );
  }
}

export function checkPublisher(ctx: Context): void {
  const { ws } = ctx;
  const { scope, author, repository } = ws.publisher;
  ctx.examine("publisher");
  if (!SCOPE.test(scope))
    ctx.find(
      "publisher",
      PUBLISHER_FILE,
      `"scope" must be an npm scope such as "@name", found ${JSON.stringify(scope)}`,
    );
  // The manifests derive `git+<repository>.git`, so the owner holds the plain page URL.
  const plainRepository =
    /^https:\/\/[^\s/?#]+(\/[^\s/?#]+)+$/.test(repository) && !repository.endsWith(".git");
  if (author === "" || author !== author.trim() || !plainRepository)
    ctx.find(
      "publisher",
      PUBLISHER_FILE,
      '"author" must be a name and "repository" a plain https URL: no trailing slash, ".git", query or fragment',
    );
  for (const pkg of ws.packages) {
    ctx.examine("publisher");
    const where = `${pkg.dir}/package.json`;
    if (SCOPE.test(scope) && !pkg.json.name.startsWith(scopePrefix(ws)))
      ctx.find(
        "publisher",
        where,
        `name ${JSON.stringify(pkg.json.name)} must use the scope ${scope}`,
      );
    const want = { type: "git", url: `git+${repository}.git`, directory: pkg.dir };
    if (pkg.json.author !== author || !isDeepStrictEqual(pkg.json.repository, want))
      ctx.find(
        "publisher",
        where,
        `"author" must be ${JSON.stringify(author)} and "repository" ${JSON.stringify(want)}`,
      );
  }
}

/** Manifest keel dependencies equal the map's dependsOn; the presets package is an implied dev edge. */
export function checkMapDeps(ctx: Context): void {
  const { ws } = ctx;
  for (const entry of ws.map) {
    for (const dep of entry.dependsOn) {
      ctx.examine("map-deps");
      if (!ctx.mapByName.has(dep.name))
        ctx.find(
          "map-deps",
          ctx.mapWhere(entry),
          `${entry.name} depends on ${dep.name}, which the map does not list`,
        );
    }
  }
  for (const pkg of ws.packages) {
    const entry = ctx.mapByName.get(pkg.shortName);
    if (entry === undefined) continue; // unique-names reports it
    ctx.examine("map-deps");
    const where = `${pkg.dir}/package.json`;
    const edges = new Map(
      manifestEdges(ws, pkg)
        .filter((e) => !(e.name === PRESETS_PACKAGE && !e.runtime))
        .map((e) => [e.name, e]),
    );
    const mapped = new Map(
      entry.dependsOn
        .filter((d) => !(d.name === PRESETS_PACKAGE && d.dev === true))
        .map((d) => [d.name, d]),
    );
    for (const [name, dep] of mapped) {
      const edge = edges.get(name);
      if (edge === undefined) {
        ctx.find(
          "map-deps",
          where,
          `keel-map.json lists ${name}, the manifest does not depend on it`,
        );
        continue;
      }
      if (dep.dev === true && edge.runtime)
        ctx.find(
          "map-deps",
          where,
          `${name} is a dev edge in keel-map.json but a runtime dependency here`,
        );
      if (dep.dev !== true && !edge.runtime)
        ctx.find(
          "map-deps",
          where,
          `${name} is a runtime edge in keel-map.json but only a devDependency here`,
        );
      if (dep.optional === true && !edge.optional)
        ctx.find(
          "map-deps",
          where,
          `${name} is optional in keel-map.json but not an optional peer here`,
        );
      // An optional peer is either a lazy edge (optional in the map) or one limited to some subpaths (`only`, as
      // contract-kit is for ./testing): a consumer that never loads them does not install it.
      if (edge.optional && dep.optional !== true && dep.only === undefined)
        ctx.find(
          "map-deps",
          where,
          `${name} is an optional peer here but a required edge of every subpath in keel-map.json; mark the edge optional or limit it with "only"`,
        );
    }
    for (const name of edges.keys()) {
      if (!mapped.has(name))
        ctx.find(
          "map-deps",
          where,
          `depends on ${name}, which keel-map.json does not list for ${pkg.shortName}`,
        );
    }
  }
}

/** The package graph from the map and the manifests, every edge kind included, has no cycle. */
export function checkCycles(ctx: Context): void {
  const { ws } = ctx;
  const edges = new Map<string, Set<string>>();
  const add = (from: string, to: string): void => {
    ctx.examine("cycles");
    const set = edges.get(from) ?? new Set<string>();
    set.add(to);
    edges.set(from, set);
    if (!edges.has(to)) edges.set(to, new Set());
  };
  for (const entry of ws.map) {
    if (!edges.has(entry.name)) edges.set(entry.name, new Set());
    for (const dep of entry.dependsOn) add(entry.name, dep.name);
  }
  for (const pkg of ws.packages) for (const e of manifestEdges(ws, pkg)) add(pkg.shortName, e.name);

  // Tarjan's strongly connected components; a component of two or more, or a self edge, is a cycle.
  let index = 0;
  const indexOf = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];
  const visit = (v: string): void => {
    indexOf.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    for (const w of edges.get(v) ?? []) {
      if (!indexOf.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v) ?? 0, low.get(w) ?? 0));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v) ?? 0, indexOf.get(w) ?? 0));
      }
    }
    if (low.get(v) === indexOf.get(v)) {
      const component: string[] = [];
      for (let w = stack.pop(); w !== undefined; w = stack.pop()) {
        onStack.delete(w);
        component.push(w);
        if (w === v) break;
      }
      if (component.length > 1 || edges.get(v)?.has(v) === true) cycles.push(component.toSorted());
    }
  };
  for (const v of [...edges.keys()].toSorted()) if (!indexOf.has(v)) visit(v);
  for (const cycle of cycles)
    ctx.find(
      "cycles",
      ctx.mapWhere(ctx.mapByName.get(cycle[0] ?? "")),
      `dependency cycle among ${cycle.join(", ")}`,
    );
}

/** wave(dependency) <= wave(package) for every edge but the optional, lazy ones. */
export function checkWaves(ctx: Context): void {
  for (const entry of ctx.ws.map) {
    for (const dep of entry.dependsOn) {
      if (dep.optional === true) continue;
      const target = ctx.mapByName.get(dep.name);
      if (target === undefined) continue; // map-deps reports it
      ctx.examine("waves");
      if (target.wave > entry.wave)
        ctx.find(
          "waves",
          ctx.mapWhere(entry),
          `${entry.name} (wave ${entry.wave}) depends on ${dep.name} (wave ${target.wave}); a dependency builds in the same or an earlier wave`,
        );
    }
  }
}

function normaliseGroups(groups: readonly (readonly string[])[]): string[][] {
  return groups.map((g) => [...g].toSorted()).toSorted((a, b) => a.join().localeCompare(b.join()));
}

/** The keel.fixedGroup most members of a configured group declare (the first by name on a tie). */
function groupName(
  group: readonly string[],
  declared: ReadonlyMap<string, string>,
): string | undefined {
  const counts = new Map<string, number>();
  for (const n of group) {
    const d = declared.get(n);
    if (d !== undefined) counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  return [...counts]
    .toSorted(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([name]) => name)[0];
}

/**
 * `.changeset/config.json` "fixed" equals the groups that `keel.fixedGroup` declares. Each package out of step is
 * one finding at its package.json that leads with the fix; a declared group "fixed" lacks entirely, or a group
 * none of whose packages declares one, is one finding at the config.
 */
export function checkFixedGroups(ctx: Context): void {
  const { ws } = ctx;
  const config = ".changeset/config.json";
  ctx.examine("fixed-groups");
  const derived = new Map<string, string[]>();
  const declared = new Map<string, string>();
  const manifestOf = new Map<string, string>();
  for (const pkg of ws.packages) {
    manifestOf.set(pkg.json.name, `${pkg.dir}/package.json`);
    const group = pkg.keel?.fixedGroup;
    if (group === undefined) continue;
    derived.set(group, [...(derived.get(group) ?? []), pkg.json.name]);
    declared.set(pkg.json.name, group);
  }
  const fixed = ws.changeset?.fixed;
  if (
    !Array.isArray(fixed) ||
    !fixed.every((g) => Array.isArray(g) && g.every((n) => typeof n === "string"))
  ) {
    ctx.find("fixed-groups", config, '"fixed" must be an array of package-name arrays');
    return;
  }
  const configured = normaliseGroups(fixed.map((g) => (Array.isArray(g) ? g.map(String) : [])));
  const want = normaliseGroups([...derived.values()]);
  if (isDeepStrictEqual(configured, want)) return;

  let found = 0;
  const find = (where: string, message: string): void => {
    found++;
    ctx.find("fixed-groups", where, message);
  };
  const inConfig = new Set(configured.flat());
  const named = new Map<string, number>();
  for (const group of configured) {
    const name = groupName(group, declared);
    if (name === undefined) {
      find(
        config,
        `give ${listSome(group)} one keel.fixedGroup, or take their group out of "fixed" in ${config}: none of them declares keel.fixedGroup`,
      );
      continue;
    }
    named.set(name, (named.get(name) ?? 0) + 1);
    for (const member of group) {
      const at = manifestOf.get(member);
      const own = declared.get(member);
      if (at === undefined)
        find(config, `take ${member} out of "fixed": it is no package of this workspace`);
      else if (own === undefined)
        find(
          at,
          `add keel.fixedGroup "${name}" to ${member}, or take it out of "fixed" in ${config}: it is fixed with the packages of keel.fixedGroup "${name}" there`,
        );
      else if (own !== name)
        find(
          at,
          `change keel.fixedGroup of ${member} to "${name}", or move it in "fixed" of ${config} to the group of keel.fixedGroup "${own}": "fixed" puts it with the packages of "${name}"`,
        );
    }
  }
  for (const [name, count] of named)
    if (count > 1)
      find(config, `merge the ${count} groups of keel.fixedGroup "${name}" in "fixed" into one`);
  for (const [group, members] of derived) {
    const missing = members.filter((m) => !inConfig.has(m));
    if (missing.length === members.length)
      find(
        config,
        `add the group ${JSON.stringify(members.toSorted())} to "fixed": keel.fixedGroup "${group}" declares it, and "fixed" holds none of its packages`,
      );
    else
      for (const member of missing)
        find(
          manifestOf.get(member) ?? config,
          `add ${member} to the group of keel.fixedGroup "${group}" in "fixed" of ${config}, or remove keel.fixedGroup from its package.json`,
        );
  }
  if (found === 0)
    find(
      config,
      `"fixed" must equal the groups declared by keel.fixedGroup: want ${JSON.stringify(want)}, found ${JSON.stringify(configured)}`,
    );
}
