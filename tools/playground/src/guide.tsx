import { type PackageEntry, reference, search } from "@keel-kit/discovery";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import pluginGuide from "../../../plugins/keel/README.md?raw";
import projectRule from "../../../plugins/keel/skills/adopt/references/project-rule.md?raw";
import { demos, Gallery } from "./gallery.tsx";
import { Lab } from "./lab.tsx";
import { Modes } from "./modes.tsx";
import { Studio } from "./studio.tsx";
import { TaskPage } from "./tasks.tsx";
import { Action, label, Provider, Sample, ui } from "./ui.tsx";

const pages = [
  ["start", "Getting started"],
  ["packages", "Package reference"],
  ["playground", "Playground"],
  ["studio", "Theme studio"],
  ["gallery", "Application gallery"],
  ["modes", "Chat modes"],
  ["tasks", "Started tasks"],
  ["agents", "Agent guide"],
] as const;
const { packages, components, examples } = reference;
const count = components.reduce((n, c) => n + c.examples.length, 0);

function Start() {
  return (
    <>
      <h1>Getting started</h1>
      <p className="intro">
        Build a workspace for people and agents. Start with a control, follow it into a working
        screen, then find the packages that own it.
      </p>
      <div className="tiles">
        <a href="#playground/button">
          <small>
            {components.length} primitives · {count} specimens
          </small>
          <strong>Try a component →</strong>Change props and compare themes.
        </a>
        <a href="#studio">
          <small>Theme studio</small>
          <strong>Edit a theme →</strong>Check contrast and compare revisions.
        </a>
        <a href="#gallery/Agents">
          <small>{demos.length} local demos</small>
          <strong>Review an action →</strong>See what changes when scope grows.
        </a>
      </div>
      <h2>Run the guide locally</h2>
      <p>
        From the toolkit checkout, install the locked dependencies and launch the guide. The local
        server prints its address. No API keys or backend are needed.
      </p>
      <Sample title="Shell" code={"pnpm install --frozen-lockfile\npnpm guide"} />
      <h2>Build your first screen</h2>
      <ol>
        <li>
          Find <a href="#packages/ui-web">ui-web</a> in the package reference. Match its React and
          toolkit peers to your installed versions. A catalogue entry describes this checkout and
          does not guarantee registry availability.
        </li>
        <li>
          Open <a href="#playground/button">Button</a>. Choose a specimen and edit its label. Copy
          the TSX example into your app and mount <code>Example</code>. It includes the stylesheet,
          copy provider, theme and sample registry.
        </li>
        <li>
          Replace sample callbacks and labels with your own actions and copy. Compare phone and
          desktop layouts and try keyboard input before adding the{" "}
          <a href="#packages/app-shell">app shell</a>.
        </li>
      </ol>
      <p>
        Already using an agent? <a href="#agents">Give it the local reference →</a>
      </p>
    </>
  );
}
function AgentGuide() {
  const cli = examples.find((e) => e.package === "discovery" && e.language === "sh");
  return (
    <>
      <h1>Agent guide</h1>
      <p className="intro">
        Find the owner of a behaviour before writing a new helper. The local CLI searches the same
        reference as this guide.
      </p>
      <h2>Install the agent plugin</h2>
      <p>
        Choose your client and run its commands once. Restart the client and look for
        <code> keel:use</code> in a fresh session. The six skills share the same source. Installing
        the plugin leaves project dependencies untouched.
      </p>
      {pluginGuide.split(/^## /m).map((section) => {
        const code = section.split("\x60\x60\x60sh\n")[1]?.split("\x60\x60\x60")[0]?.trim();
        return code ? (
          <Sample key={code} title={section.slice(0, section.indexOf("\n"))} code={code} />
        ) : null;
      })}
      <h2>Set project policy</h2>
      <p>Adapt this instruction for the context files your team shares.</p>
      <Sample title="Project instruction" code={projectRule.trim()} />
      <h2>From a task to an API</h2>
      <p>
        With <a href="#packages/discovery">discovery</a> installed as a development dependency, run
        the commands below through <code>pnpm exec</code> in the consuming project. Add{" "}
        <code>--json</code> for structured output.
      </p>
      {cli && <Sample title="CLI examples" code={cli.code} />}
      <h2>Check the fit</h2>
      <p>
        Use adoption to distinguish an installed version from an available package or a planned
        design. Check dependencies and platform labels for the exact entry point. Keep Node adapters
        out of browser code. Read examples with their surrounding docs, since a fragment can assume
        earlier setup.
      </p>
      <h2>Try a handoff</h2>
      <Sample
        title="Example brief"
        code={
          "Add a confirmation to our chat. Identify the existing request renderer, verify its installed peers and find the corresponding UI primitive. Show the real target and scope. Demonstrate denial and recovery in a local session with no external calls. Report any gaps."
        }
      />
      <p>
        Compare the <a href="#playground/decision">Decision</a> contract with the{" "}
        <a href="#studio">
          <small>Theme studio</small>
          <strong>Edit a theme →</strong>Check contrast and compare revisions.
        </a>
        <a href="#gallery/Agents">working approval</a>. The primitive draws the choices. Chat owns
        validation and the transport carries the answer.
      </p>
    </>
  );
}
function status(p: PackageEntry) {
  if (p.distribution === "package") return "Package · " + p.version;
  if (p.distribution === "design") return "Planned design";
  if (p.distribution === "tool") return "Workspace tool";
  if (p.distribution === "native") return "Native source · " + p.home;
  return "External · " + p.home;
}
function Packages({ name }: { name: string }) {
  const p = packages.find((x) => x.name === name);
  if (!p)
    return (
      <>
        <h1>Package reference</h1>
        <p>{packages.length} entries grouped by layer. Planned designs have no installable API.</p>
        {[...new Set(packages.map((x) => x.layer))].map((layer) => (
          <section key={layer}>
            <h2>{layer}</h2>
            <div className="tiles">
              {packages
                .filter((x) => x.layer === layer)
                .map((x) => (
                  <a href={"#packages/" + x.name} key={x.name}>
                    <small>{status(x)}</small>
                    <strong>{x.name}</strong>
                    {x.purpose}
                  </a>
                ))}
            </div>
          </section>
        ))}
      </>
    );
  return (
    <>
      <a href="#packages">← All packages</a>
      <h1>{p.distribution === "package" ? p.packageName : p.name}</h1>
      <small>
        {status(p)} · {p.layer} · {p.domain}
        {p.node && " · Node " + p.node}
      </small>
      <p className="intro">{p.purpose}</p>
      {p.dependsOn.length > 0 && (
        <>
          <h2>Dependencies</h2>
          <div className="pills">
            {p.dependsOn.map((d) => (
              <a href={"#packages/" + d} key={d}>
                {d}
              </a>
            ))}
          </div>
        </>
      )}
      {Object.keys(p.peers).length > 0 && (
        <details>
          <summary>Peer ranges</summary>
          <ui.KeyValue
            items={Object.entries(p.peers).map(([key, v]) => ({
              key: label(key),
              value: label(v + (p.optionalPeers.includes(key) ? " · optional" : "")),
            }))}
          />
        </details>
      )}
      {p.exports.length > 0 && (
        <>
          <h2>Entry points</h2>
          {p.exports.map((e) => (
            <details key={e.path}>
              <summary>
                <code>{e.path}</code> · {e.platform}
              </summary>
              <p>{e.symbols.join(" · ") || "No named exports"}</p>
              {e.types.length > 0 && <p>Types · {e.types.join(" · ")}</p>}
            </details>
          ))}
        </>
      )}
      {p.readme && (
        <>
          <h2>Package guide</h2>
          {p.readme.split(/^\x60\x60\x60/gm).map((part, i) => {
            if (i % 2) {
              const [language, ...code] = part.split("\n");
              return (
                <Sample key={i} title={language || "Example"} code={code.join("\n").trimEnd()} />
              );
            }
            return part.split(/\n\n+/).map((line, n) =>
              line.startsWith("# ") ? null : line.startsWith("##") ? (
                <h3 key={i + "-" + n}>{line.replace(/^#+ /, "")}</h3>
              ) : (
                <p className="prose" key={i + "-" + n}>
                  {line
                    .trim()
                    .split("\x60")
                    .map((piece, k) => (k % 2 ? <code key={k}>{piece}</code> : piece))}
                </p>
              ),
            );
          })}
        </>
      )}
    </>
  );
}
function Results({ query }: { query: string }) {
  const hits = search(query);
  const matches = [...pages, ...demos.map((d) => ["gallery/" + d.name, d.name] as const)].filter(
    ([, title]) => title.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <>
      <h1>Search results</h1>
      <p role="status">
        {hits.length + matches.length} matches for “{query}”
      </p>
      <div className="results">
        {matches.map(([id, title]) => (
          <a key={id} href={"#" + id}>
            {title}
          </a>
        ))}
        {hits.map((h, i) => {
          const id =
            h.kind === "component"
              ? "playground/" + components.find((c) => c.component === h.name)?.id
              : "packages/" + h.name;
          return (
            <a key={i} href={"#" + id}>
              <small>{h.kind}</small>
              <strong>{h.name}</strong>
              {h.summary}
            </a>
          );
        })}
      </div>
    </>
  );
}
export function Guide() {
  const [path, setPath] = useState(location.hash.slice(1)),
    [visitedStudio, visitStudio] = useState(path === "studio"),
    [query, setQuery] = useState(""),
    [dark, mode] = useState(false),
    [de, language] = useState(false);
  const main = useRef<HTMLElement>(null);
  const studio = useRef<HTMLDivElement>(null);
  const returnTo = useRef<number | null>(null);
  const term = query.trim();
  function searchGuide(value: string) {
    if (value.trim()) returnTo.current ??= window.scrollY;
    setQuery(value);
  }
  useLayoutEffect(() => {
    if (term) window.scrollTo(0, 0);
    else if (returnTo.current !== null) {
      window.scrollTo(0, returnTo.current);
      returnTo.current = null;
    }
  }, [term]);
  useEffect(() => {
    function navigate() {
      returnTo.current = null;
      const next = location.hash.slice(1);
      if (next === "studio") visitStudio(true);
      else studio.current?.querySelector<HTMLDialogElement>("dialog[open]")?.requestClose();
      setPath(next);
      setQuery("");
      if (
        location.hash.startsWith("#playground/") &&
        main.current?.contains(document.activeElement) &&
        document.activeElement?.tagName === "SELECT"
      )
        return;
      main.current?.focus();
      window.scrollTo(0, 0);
    }
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  const [page, ...parts] = path.split("/"),
    name = parts.join("/");
  const current = pages.find(([key]) => key === page) ?? pages[0];
  useEffect(() => {
    document.title = current[1] + " · Keel guide";
  }, [current]);
  const guide = path !== "studio" && (
    <div
      className="guide"
      onClick={(e) => {
        if (term && e.target instanceof Element && e.target.closest("a")) {
          returnTo.current = 0;
          setQuery("");
        }
      }}
    >
      <a
        href="#content"
        className="skip"
        onClick={(e) => {
          e.preventDefault();
          main.current?.focus();
        }}
      >
        Skip to content
      </a>
      <aside>
        <div className="row">
          <a className="brand" href="#start">
            <span>K</span>Keel
          </a>
          <Action onPress={() => mode(!dark)}>{dark ? "Light" : "Dark"}</Action>
        </div>
        <ui.Search
          label={label("Search the guide")}
          placeholder={label("Search the guide")}
          query={query}
          onQuery={searchGuide}
          onClose={() => setQuery("")}
        />
        <nav aria-label="Guide">
          {pages.map(([id, title]) => (
            <a
              key={id}
              href={"#" + id}
              aria-current={current[0] === id && !term ? "page" : undefined}
            >
              {title}
            </a>
          ))}
        </nav>
      </aside>
      <main id="content" tabIndex={-1} ref={main}>
        <div className="row breadcrumb">
          <small>Keel &nbsp; / &nbsp; {current[1]}</small>
          {(page === "modes" ||
            page === "tasks" ||
            (page === "gallery" && ["", "Agents", "Chat", "Report"].includes(name))) && (
            <Action onPress={() => language(!de)}>
              {"Controls · " + (de ? "English" : "Deutsch")}
            </Action>
          )}
        </div>
        {term && <Results query={term} />}
        <div hidden={!!term}>
          {page === "packages" ? (
            <Packages name={name} />
          ) : page === "playground" ? (
            <Lab name={name} />
          ) : page === "gallery" ? (
            <Gallery key={name} name={name} />
          ) : page === "modes" ? (
            <Modes name={name} />
          ) : page === "tasks" ? (
            <TaskPage />
          ) : page === "agents" ? (
            <AgentGuide />
          ) : (
            <Start />
          )}
        </div>
      </main>
    </div>
  );
  return (
    <Provider dark={dark} locale={de ? "de" : "en"}>
      {guide}
      {visitedStudio && (
        <div ref={studio} hidden={path !== "studio"}>
          <Studio />
        </div>
      )}
    </Provider>
  );
}
