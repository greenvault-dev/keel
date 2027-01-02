# keel

TypeScript packages for web and phone apps with AI in them: streaming chat, agent sessions, sign-in, live data, jobs, themed UI, and the tools agents use to operate browsers and phones. Use one package or many. Each has one job and its own version.

**Building with an AI agent?** Point it at [llms.txt](llms.txt) or install the [plugin](#use-keel-with-an-agent).

## Find a package

<!-- index:start, written by `pnpm --filter @keel-kit/discovery write:guide` -->

### Chat, app shell and documents

- [copy](packages/copy/README.md): Keep interface texts in typed catalogues and format them per language
- [device](packages/device/README.md): Read display mode, viewport, keyboard and stored settings on the device
- [chat-state](packages/chat-state/README.md): Keep a chat's messages, pending sends and questions in sync with the server
- [app-shell](packages/app-shell/README.md): Build an app's frame with pages, navigation and settings
- [installable](packages/installable/README.md): Make a web app installable, with offline start and safe updates
- [chat-ui](packages/chat-ui/README.md): Add a complete AI chat: streaming answers, composer, tool activity, approvals and questions
- [agent-view](packages/agent-view/README.md): Let an agent see and act on what the person has on screen
- [client-health](packages/client-health/README.md): Collect reduced error and crash reports from web clients, with privacy first
- [documents](packages/documents/README.md): Store reports, workbooks and slides with revisions, comments and approvals
- [report-page](packages/report-page/README.md): Lay out a finished report as one HTML file that also prints well
- [report-ui](packages/report-ui/README.md): Edit reports, workbooks and presentations in React
- [workspace](packages/workspace/README.md): Switch between documents and AI tasks without losing your place

### AI agents

- [agent-contract](packages/agent-contract/README.md): Talk to any AI agent backend through one set of commands and events
- [cli-pin](packages/cli-pin/README.md): Install and verify one exact version of an agent CLI
- [agent-stdio](packages/agent-stdio/README.md): Connect to an agent CLI over stdin and stdout
- [agent-sessions](packages/agent-sessions/README.md): Run many AI agent sessions with queues, resume, limits and timeouts
- [agent-claude-wire](packages/agent-claude-wire/README.md): Read Claude Code's stream-json messages
- [mcp-kit](packages/mcp-kit/README.md): Connect to MCP servers or serve your own tools over MCP
- [agent-conformance](packages/agent-conformance/README.md): Test a new agent backend against recorded sessions
- [agent-claude-cli](packages/agent-claude-cli/README.md): Run Claude Code as the agent behind your app
- [agent-claude-sdk](packages/agent-claude-sdk/README.md): Run the Claude Agent SDK behind your app with an API key
- [agent-codex](packages/agent-codex/README.md): Run OpenAI Codex as the agent behind your app
- [agent-messages](packages/agent-messages/README.md): Run an agent loop with your own tools on the Claude API

### Model calls, cost and approvals

- [metrics](packages/metrics/README.md): Count how often something happens and tell whether a change is real, also for recorded conversations. Not for server telemetry
- [ask](packages/ask/README.md): Let an agent ask the person a question and wait for the answer
- [approval-gate](packages/approval-gate/README.md): Hold an agent's action until a person approves it
- [model-budget](packages/model-budget/README.md): Cap and record what AI model calls cost, per person, team or day
- [llm-client](packages/llm-client/README.md): Call Claude with streaming, retries and rate-limit handling
- [embeddings](packages/embeddings/README.md): Turn text into vectors locally for semantic search
- [structured-call](packages/structured-call/README.md): Get schema-checked JSON from a language model
- [judge](packages/judge/README.md): Score AI output against a rubric, or sort text into fixed labels

### Sign-in, server and messages

- [log](packages/log/README.md): Write structured logs with secrets redacted
- [env](packages/env/README.md): Validate environment variables and secrets at startup
- [http-guard](packages/http-guard/README.md): Limit requests per client and check origins and proxy addresses
- [lifecycle](packages/lifecycle/README.md): Add health checks, graceful shutdown and periodic tasks to a server
- [push](packages/push/README.md): Send Web Push notifications
- [auth](packages/auth/README.md): Sign people in with a password and manage their sessions
- [auth-passkey](packages/auth-passkey/README.md): Sign in with Face ID, Touch ID, a fingerprint or a security key
- [auth-pairing](packages/auth-pairing/README.md): Sign in a command line tool or headless device by comparing a code
- [mail](packages/mail/README.md): Send email and know whether it was accepted, failed or is uncertain

### Live data, storage and jobs

- [cron](packages/cron/README.md): Parse cron schedules with a time zone and find the next run
- [event-log](packages/event-log/README.md): Store events in order so that a reader can resume where it stopped
- [pg-kit](packages/pg-kit/README.md): Connect to Postgres with pools, migrations and row-level security
- [file-store](packages/file-store/README.md): Save JSON documents to files safely without a database
- [sqlite-kit](packages/sqlite-kit/README.md): Use SQLite with migrations in a single-process app
- [jobs](packages/jobs/README.md): Run background jobs and reminders on a schedule
- [log-stream](packages/log-stream/README.md): Stream ordered events to clients and resume after a dropped connection or reload
- [event-log-postgres](packages/event-log-postgres/README.md): Store a resumable event log in Postgres
- [pg-test](packages/pg-test/README.md): Test against a real Postgres database
- [jobs-postgres](packages/jobs-postgres/README.md): Queue background jobs in the same Postgres transaction as your data
- [event-log-file](packages/event-log-file/README.md): Store a resumable event log in plain files
- [event-log-sqlite](packages/event-log-sqlite/README.md): Store a resumable event log in SQLite

### UI components, themes and motion

- [tokens](packages/tokens/README.md): Calculate colours and generate palettes for a design system
- [motion](packages/motion/README.md): Calculate springs, swipes, flings and sheet movement without a UI framework
- [icons](packages/icons/README.md): Draw icons from platform-neutral paths
- [ui-contracts](packages/ui-contracts/README.md): Look up the props, states and variants every Keel UI component follows
- [theme](packages/theme/README.md): Define an app's look, with dark mode, as one checked theme document
- [figures](packages/figures/README.md): Draw small charts as SVG from data and a theme, in a browser, on a server or for a PDF
- [ui-guard](packages/ui-guard/README.md): Fail the check when app code bypasses the shared UI components
- [ui-web](packages/ui-web/README.md): Build React interfaces from ready components: buttons, forms, sheets, lists, tables, toasts, Markdown, code editor and terminal
- [ui-conformance](packages/ui-conformance/README.md): Test that a renderer or theme meets the accessibility and behaviour contracts
- [theme-studio](packages/theme-studio/README.md): Design and check a theme from one colour, in the browser or a CLI
- [ui-apple](native/apple/README.md): Show a chat transcript and themed controls in a SwiftUI or UIKit app
- [ui-compose](native/compose/README.md): Show a chat transcript and themed controls in a Jetpack Compose app

### Browser and phone automation

- [drive](packages/drive/README.md): Write your own driver or test against the one interface behind Keel's browser and phone drivers
- [proc](packages/proc/README.md): Start, supervise and clean up child processes
- [measure-harness](packages/measure-harness/README.md): Measure motion and take screenshots on a physical iPhone
- [browser](packages/browser/README.md): Launch and control a real browser, watch its console and network, or print a page to PDF
- [drive-cli](packages/drive-cli/README.md): Let an agent click through, check and screenshot a web page or phone app from the shell
- [ios-device](packages/ios-device/README.md): Operate an app on a physical iPhone or iPad: open, tap, type and screenshot
- [ios-sim](packages/ios-sim/README.md): Operate an app in the iOS Simulator: open, tap, type and screenshot
- [android](packages/android/README.md): Install, open and capture an app on an Android phone or emulator

### Foundations, checks and CI

- [dev-config](packages/dev-config/README.md): Start a TypeScript project with shared compiler, lint, format and pnpm settings
- [result](packages/result/README.md): Return expected failures as typed values instead of throwing
- [contract-kit](packages/contract-kit/README.md): Run one set of contract tests against every implementation of an interface
- [base](packages/base/README.md): Retry with backoff, limit rates and concurrency, time out, and inject clock, random and fetch
- [guards](packages/guards/README.md): Scan a repository for leaked names, secrets and banned patterns
- [consumer-check](packages/consumer-check/README.md): Check a project's Keel pins and adoption record, or link a local Keel checkout
- [file-lock](packages/file-lock/README.md): Let only one process on a machine do something at a time
- [ci-workflows](tools/ci-workflows/README.md): Reuse GitHub Actions gates for pnpm and uv repositories
- [test-gate](packages/test-gate/README.md): Queue heavy test runs so parallel agents do not overload one machine
- [burst](packages/burst/README.md): Run a heavy command on a rented cloud machine that is deleted afterwards
- [discovery](packages/discovery/README.md): Search Keel's packages, components and examples offline
- [ux-coverage](packages/ux-coverage/README.md): Track which user journeys were reviewed and what reviewers found

<!-- index:end -->

Keel has nothing for what is missing here, such as payments, calendars or maps.

## Install

Packages live under the npm scope `@keel-kit`. Pin exact versions. npm and pnpm install missing peers on their own, and the package's README says which optional ones you need:

```sh
pnpm add --save-exact @keel-kit/result
```

To try a change that is not released yet, build the packages from a checkout as described in [consumer-check](packages/consumer-check/README.md#trying-packages-before-a-release).

The Swift and Compose libraries are source packages. See [native](native/README.md).

## Use Keel with an agent

The [plugin](plugins/keel/README.md) works in Claude Code and Codex. It tells the agent which package fits a task before it writes its own.

```sh
claude plugin marketplace add greenvault-dev/keel
claude plugin install keel@keel
```

```sh
codex plugin marketplace add greenvault-dev/keel
codex plugin add keel@keel
```

Add the [project rule](plugins/keel/skills/adopt/references/project-rule.md) to your `CLAUDE.md` or `AGENTS.md`. Agents follow it more reliably than a skill alone. Once the packages are on npm, you can also search offline: install [`@keel-kit/discovery`](packages/discovery/README.md) and run `pnpm exec keel search "sign in with a fingerprint"`.

## Look around

The [interactive guide](tools/playground/README.md) shows every component, package and example. It runs from a checkout:

```sh
pnpm install --frozen-lockfile
pnpm guide
```

Open `#studio` in it to make a theme from one colour in [Theme studio](packages/theme-studio/README.md). The [workspace example](tools/workspace-example/README.md) is a complete app with reports, workbooks and presentations.

## How it fits together

- **One owner for every concept.** Packages import each other's types instead of repeating them.
- **Layers.** `foundation < core < adapter < kit < surface`, with `tooling` beside them. Cores run on any platform. Node, browser and React Native code sits in adapters.
- **Everything outside comes in as an argument.** Time, storage, transport and processes are passed in, and each package ships fakes and contract tests for them.
- **A theme is one document** that sets the whole look. Checks fail when app code goes around it.

[The architecture](docs/ARCHITECTURE.md) has the rules and links to the design of each domain. [keel-map.json](keel-map.json) holds the packages as data. To change Keel, read [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
