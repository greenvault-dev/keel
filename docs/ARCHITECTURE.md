# keel architecture

Waves 1 to 11 include a pnpm workspace under `packages/` and `tools/` and two source libraries under [native](../native/README.md). The packages are on npm under `@keel-kit`. Each domain has a [design document](design/).

## What keel is

keel is a toolkit of small packages for building AI-centred web and phone apps: agent sessions, a themeable
design language with enforced primitives, chat and shell, realtime data, an application server kit, and the
tools agents use to drive browsers and phones.

It is designed as the toolkit we want to have, with the existing projects as evidence: each package keeps the
lessons an existing implementation paid for and fixes what was rushed or inconsistent. A package does not need
a consumer on day one. Over time every project that inspired a package adopts it, and its own copy is deleted.

The first app built on keel is galley, a private assistant app.

## Design rules

- **One owner per fact.** A concept is defined in exactly one package and imported everywhere else. The package
  map in [`keel-map.json`](../keel-map.json) at the repository root is the source of truth for names, layers and
  dependencies.
- **Brand-free.** No project, client, machine or personal names in package names, code, schemas, defaults or
  fixtures. Projects pass them in. A leak guard enforces this. Design documents may name source projects as
  lineage.
- **Layers.** `foundation < core < adapter < kit < surface`, with `tooling` beside them. A package may depend
  only on its own layer or below. No runtime package depends on a tooling package. The graph has no cycles.
- **Neutral cores, thin adapters.** Foundation and core packages run on any platform. Node, browser and React
  Native bindings sit in adapters or in named subpaths.
- **Injected seams.** Time, randomness, ids, fetch, sockets, storage, process spawning and logging come in
  through a dependencies object, never from globals. The shared ones live in `base` and `log`.
- **One error model.** Expected failures are `Result` values from `result` with declared failure kinds. Code
  throws only for bugs.
- **One form of conformance kit.** The owner of a seam ships its contract and its fakes under `./testing`.
  Every implementation of the seam, real or fake, passes the same named cases.
- **One event vocabulary from agent to screen.** Agent backends emit item-keyed events, the log stores them
  untranslated, and the chat fold reads them. Every stored event type is registered and versioned.
- **A theme is one document.** It defines a whole design language and every primitive obeys it. Application
  code is assembled from primitives only, and lint rules plus a scanner make anything else a failing check.
- **One CLI version per backend release.** Each agent backend that drives a CLI ships its own pin and installs
  exactly that version. Nothing falls back to another version or to `PATH`.
- **No speculative features.** Every element traces to a need seen in a project or to a stated goal.

## Domains

| Domain | What it provides | Packages | Design |
|---|---|---|---|
| Toolkit platform | Presets, error model, conformance-kit form, shared seams, guards, CI gates, discovery, playground, release and deploy path | 14 | [toolkit-platform](design/toolkit-platform.md) |
| Agent runtime | Neutral session contract, session manager, pinned-CLI installer, backends for Claude Code, the Agent SDK, Codex and the Messages API | 11 | [agent-runtime](design/agent-runtime.md) |
| Design foundation | Tokens, motion, icons, primitive contracts, themes, figures, enforcement, the web and native renderers | 12 | [design-foundation](design/design-foundation.md) |
| Application surface | Copy, device facts, chat state and chat UI, the app shell, installable-app support, client health, documents, finished report pages, report and workbook controls and workspace with a local example | 13 | [app-surface](design/app-surface.md) |
| Realtime and data | Sequenced event log with stores and transports, Postgres and SQLite kits, file store, jobs | 12 | [realtime-data](design/realtime-data.md) |
| Application server kit | Environment contract, logging, HTTP guards, lifecycle, auth, passkeys, pairing, push, mail | 9 | [app-server](design/app-server.md) |
| AI and automation | Question rules, approval gate, model budget, model client, structured calls, judge, embeddings, metrics for rates and recorded conversations | 8 | [ai-and-automation](design/ai-and-automation.md) |
| Interaction drivers | One browser package, the `drive` command, process ownership, iOS and Android drivers, on-device measurement | 8 | [interaction-drivers](design/interaction-drivers.md) |

## Build order

Waves follow the dependency graph, with the first app's needs first inside each wave. Optional, lazily loaded
dependencies do not constrain a package's wave. The workspace holds waves 1 to 11. The [mobile prototypes](../examples/native-comparison/README.md) build separately. The [workspace example](../tools/workspace-example/README.md), the local guide `playground`, the repository checks `toolkit-check` and the workflow package `ci-workflows` live under `tools/` and stay out of npm. The workflow files sit in `.github/workflows/` and callers pin the workflow package tag. The remaining workspace packages live under `packages/`.

| Wave | Packages |
|---|---|
| 1 | `dev-config`, `result`, `contract-kit`, `tokens`, `motion`, `icons`, `metrics` |
| 2 | `base`, `log`, `cron`, `guards`, `consumer-check` |
| 3 | `toolkit-check`, `file-lock`, `env`, `copy`, `event-log`, `pg-kit`, `file-store`, `sqlite-kit`, `jobs`, `drive` |
| 4 | `ci-workflows`, `test-gate`, `http-guard`, `lifecycle`, `push`, `agent-contract`, `cli-pin`, `ui-contracts`, `log-stream`, `event-log-postgres`, `pg-test`, `proc`, `measure-harness` |
| 5 | `auth`, `agent-stdio`, `agent-sessions`, `agent-claude-wire`, `mcp-kit`, `ask`, `theme`, `figures`, `ui-guard`, `device`, `browser`, `burst` |
| 6 | `auth-passkey`, `agent-conformance`, `approval-gate`, `chat-state`, `app-shell`, `installable`, `ui-web`, `ui-conformance`, `drive-cli` |
| 7 | `agent-claude-cli`, `agent-claude-sdk`, `chat-ui`, `ios-device`, `k3s-publish` |
| 7.5 | `discovery` |
| 8 | `agent-codex`, `agent-messages`, `agent-view`, `client-health`, `model-budget`, `llm-client`, `embeddings`, `auth-pairing`, `mail`, `jobs-postgres`, `event-log-file`, `ios-sim`, `theme-studio` |
| 8.5 | Theme authoring and rendering across existing packages, plus the Keel theme skill. Independent tooling at this dependency level includes `ux-coverage` |
| 9 | `structured-call`, `android`, `event-log-sqlite`, `ui-apple`, `ui-compose` and the mobile architecture trial |
| 10 | `judge` |
| 11 | `documents`, `report-page`, `report-ui`, `workspace`, `workspace-example`, `playground` |

`k3s-publish` is a reusable workflow that lives in the platform repository, not in keel.

## Finding a capability

Start with `pnpm guide` or the [discovery CLI](../packages/discovery/README.md). Both read the same generated reference. The package map describes planned work as well as shipped code. Workspace manifests and public exports identify the JavaScript packages in this build. A package map home under `native/` identifies a source library. Its setup instructions are available through `keel docs`. A consumer's `.keel/adoption.json` records its own decisions independently of what happens to be installed.

The [playground](../tools/playground/README.md) runs examples against the web renderer. Wave 7.5 introduced the guide. Wave 8 added Theme Studio and Wave 8.5 expanded its editor and theme format. The guide now builds in wave 11, because its gallery shows a report. The guide and standalone host mount the same [Theme studio](../packages/theme-studio/README.md). The [Keel plugin](../plugins/keel/README.md) ships in this repository under `plugins/`, outside the npm workspace. Its skills use discovery for current APIs. Project adoption decisions, personal instructions and client provisioning belong to the consumer.

## Decisions

| Decision | Outcome |
|---|---|
| Rendering stack | React DOM on the web. SwiftUI with UIKit on iOS and Jetpack Compose on Android. Each platform owns its native controls and release schedule. [Passage](../examples/native-comparison/README.md) retains the React Native comparison. |
| Web apps built on React Native Web | Adopt themes and tokens first. Plan the switch to `ui-web` once the first production mobile renderer is available. |
| Consent before an agent controls a physical phone | A line in the chat. The time-boxed claim stays for mutual exclusion and handback between sessions |
| Auth | keel's own packages, not better-auth |
| Router for the app shell | keel's own navigator |
| Locales | English and German for keel's own message namespaces |
| Registry and visibility | Public npm, published from this public MIT repository, under the scope `@keel-kit`, through keel's release workflow (`ci-workflows`), which is started by hand. Each package trusts only that workflow in the environment `release` |

## Open decisions

| Decision | Options | Waits on it |
|---|---|---|
| Languages of the first app | Each extra language is one translation pack per namespace | `copy` translation packs |

## Measurements before choices are final

Facts the design could not establish by reading are measured on the real thing, and each domain document
lists its own. The ones that can change the design:

- **Rendering.** `ui-web`'s first cut is measured against the best existing screens in an installed web app on
  an iPhone: scrolling, keyboard behaviour, transcript anchoring and frame pacing must match within one frame.
- **Agent CLIs.** Each restrictive start option (tool allow-list, setting sources, system-prompt append) is
  proven by a probe against the pinned CLI before a backend claims it.

The installed iPhone transcript trial and the gaps in the comparison are recorded in [design foundation](design/design-foundation.md#browser-measurements). The signed harness produced a recording with a decodable clock. The Claude adapters report their verified capabilities in [agent runtime](design/agent-runtime.md).

## Not in keel

What was considered and deliberately left out.

- **Stay in the platform repository:** Claude Code hook helpers, background-service installers, the deploy
  kustomize component, the per-machine device and simulator setup, and personal rules for agent behaviour. The reusable skills for using Keel ship here.
- **Stay product code:** time tracking, worktree and plugin handling, login-shell environment resolution,
  test sharding.
- **Not built until someone needs them:** an app starter template, Android
  emulator control, cross-host locks, a Python twin of the browser package.
- **Written in the first app against keel's contracts:** Postgres implementations of the session, proposal,
  budget and chat stores, and the app's own agent tools.

## Node support

The Node floor is the lowest supported version on which a package's suite passes without runtime flags for its APIs. Both SQLite packages keep the workspace floor. See the [SQLite measurements](design/realtime-data.md#measurements-before-choices-are-final) for the versions tested and their warnings.
