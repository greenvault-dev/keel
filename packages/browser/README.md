# @keel-kit/browser

## Purpose

Launch headless Chromium, drive a page, inspect network activity or print HTML to PDF. Each session knows whether it owns the browser. Closing a CDP attachment leaves the original browser and its tabs running.

## Install

```sh
pnpm add @keel-kit/browser @keel-kit/base @keel-kit/drive @keel-kit/file-lock @keel-kit/log @keel-kit/proc @keel-kit/result playwright-core zod
pnpm exec playwright-core install chromium
```

Use the workspace's pinned Playwright version with its matching full Chromium build. For the conformance suite also install `@keel-kit/contract-kit` and Vitest.

## API

```ts
import { launch, measure, waitFor } from "@keel-kit/browser";

const started = await launch({ env: {}, preset: "phone", reducedMotion: true });
if (started.ok) {
  const session = started.value;
  try {
    await session.page.setContent("<h1>Ready</h1>");
    const ready = await waitFor(session.page, { kind: "text", text: "Ready" });
    if (ready.ok) {
      const result = await measure(session.page, [{ by: "role", role: "heading" }], {
        probes: ["font-size"],
      });
      if (result.ok) console.log(result.value);
    }
  } finally {
    await session.close();
  }
}
```

### Ownership and selection

Use `probeInstall({ platform: process.platform, env: {}, exists: existsSync })` with `existsSync` from `node:fs` to check the managed executable and standard Chrome and Edge locations. On Windows include the program and local application directories in `env`. A successful probe confirms file presence only. If launch returns `LAUNCH_FAILED`, check whether the runtime permits browser processes and writable temporary profiles. An explicit `channel` must be available. Without one, `resolveChannel` checks the ordered preferences and defaults to managed Chromium. `headed` requires a graphical session. Pass a minimal environment. Launch removes `DEBUG` and `PWDEBUG` from the child. Keep protocol debugging off in the calling process too.

The five `PRESETS` are viewport examples in CSS pixels. `autoplay`, `mute` and `offline-except-loopback` select fixed browser switches. The last applies a resolver rule. IP literals and other traffic can bypass name resolution.

Use a dedicated directory for `lockProfile(dir)`. It is made owner-only. Pass the successful handle to `launchProfile(dir, { env, lock })`. A launch consumes the matching lock and releases it on failure or close. A contended lock returns `PROFILE_LOCKED` with holder details. `killStragglers` is an explicit recovery operation for a directory the caller owns. It rechecks process identity and matches the full profile argument before requesting termination.

`extensions` accepts unpacked extensions with distinct manifest names and background service workers. Use `extensionPage(session, directory, path)` for a panel. Extensions and download directories use a persistent context, with a temporary profile when no directory was supplied. Save needed downloads before closing the context.

`cdpPort: "auto"` exposes a loopback endpoint. Keep it local. `attach(endpoint, { timeoutMs, pick })` selects an existing page. `WebDriver.from(session, scratch)` wraps either kind of session. `WebDriver.start` in `./driver` registers its launched process group with the supplied supervisor. It requires a local group leader and a readable process table. Use an existing scratch directory from drive. Concurrent calls to `WebDriver.close()` wait for the same teardown. Only the first successful call reports the browser as stopped or kept. The driver supports all web verbs except pinch. Waits support visible, hidden, text, URL, JavaScript and network quiet. Only evaluate trusted expressions.

### Observations and artifacts

`record(pageOrContext)` tracks console messages, errors, request marks, responses, failed loads and body bytes. The session recorder covers the whole context. Await `flush()` for size reads after request completion. `stop()` removes only its listeners. `timings` maps request marks to parsed Server-Timing entries. `networkSettledMs` returns the last completion time plus the quiet interval in epoch milliseconds, or undefined for an empty or unfinished ledger. Pass the recorder to include earlier traffic in a quiet wait.

`measure` reads bounding boxes, text, scroll sizes and numeric computed CSS properties, followed by expectation results. `snapshot` can return undefined while a document changes. Supply structure detectors to `classifyPage` in the neutral `./detect` entry. The first conclusive state wins.

`shot` and `startTrace` write new mode-0600 artifacts inside the given directory. Stop the trace to write a JSON timeline of requests, redacted logs and selected header metadata. It omits bodies and credential headers. Screenshots, page text, custom logs and evaluation results can still contain sensitive content. Keep scratch local.

`createFence` in `./fence` applies an optional hostname allowlist and forbidden URL patterns or predicates to requests Playwright routes. Install on the context before navigation and call the returned uninstaller when done. Allowed requests fall through to earlier handlers. Hits omit query strings. Service workers, redirects and other protocols can escape request routing. Use separate network isolation when required.

### PDF and sidecar

```ts
import { launchPdfRenderer } from "@keel-kit/browser/pdf";

const renderer = await launchPdfRenderer({
  launch: { env: {} }, maxConcurrent: 2, maxQueued: 4, closeTimeoutMs: 2000,
});
try {
  const result = await renderer.pdf({
    html: "<h1>Summary</h1>", css: "@page { size: A4; margin: 2cm }",
    paper: "css", footer: { text: "Page", fromPage: 1 },
    locale: "en", timeZone: "UTC", timeoutMs: 10000, maxBytes: 1000000,
  });
  if (result.ok) console.log(result.value.pdf.length);
} finally {
  await renderer.close();
}
```

Each print uses an offline context with scripts and service workers disabled. Inline assets as data URLs. `blockedRequests` includes routed aborts and resource references Chromium suppressed before routing. Use CSS paper or supply a format and margins. Allow bottom margin for the footer. The deadline includes queue time. Cleanup has its own bound. A stuck context retires the browser, which can interrupt other work on that instance. With `shared` the caller owns normal shutdown and schedules idle cleanup between uses.

To measure or fit static artwork, pass a trusted, self-contained function such as `prepareLayout: () => document.body.classList.add("print")` when launching the renderer. It runs in the offline page under print media before printing. It cannot capture local variables. Never take this function from a print request.

The `./pdf-sidecar` entry provides `serveRenderer(path, renderer)` and `connectRenderer(path)`. Put the Unix socket in an owner-only directory. Close the client, server and renderer separately. Each connection carries one `keel-pdf/1` request and reply, framed as a four-byte unsigned big-endian byte count and UTF-8 JSON, up to 64 MiB per frame. Use `encodeFrame` and `createFrameReader`. Requests carry `protocol`, `op` (`health` or `pdf`) and, for prints, `request`. Successful print replies carry a base64 `pdf`. The client decodes it.

- `keel-pdf-serve SOCKET` serves until interrupted.
- `keel-pdf-health SOCKET` exits zero on a valid health reply.
- `keel-pdf-relay SOCKET` reads framed requests on stdin and writes framed replies to stdout.

Pass `--version` in place of `SOCKET` to print the installed browser package version without starting a renderer or connecting to a socket.

## Seams

Pass an `Engine` for browser creation, `Clock` for elapsed time, `Random` for pool keys, `Logger` for diagnostics, `Exec` for profile recovery and a `ResourcePool<Browser>` for `sharedBrowser`. Applications provide detectors and fence rules. Driver failures use drive's vocabulary. PDF failures use `BrowserFailures`.

## Testing

`./testing` exports `pageContract` and `describePageConformance` for the Vitest binding. `FakePage` in `./testing/page` supports plain tag and id lookups on simple fixture markup. Run `pnpm exec vitest run packages/browser` from the workspace. Set `KEEL_BROWSER_TEST=1` to run the same contract against headless Chromium, the drive contract against WebDriver and local extension, CDP, supervisor and rendering checks.

## Lessons

Keep process ownership separate from page selection. Use browser events to see requests across pages and record sizes after completion. Remove only the listeners and routes a capture installed. Serialize browser replacement while giving each print an isolated context.
