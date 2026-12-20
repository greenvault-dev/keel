# @keel-kit/installable

## Purpose

Add the Vite plugin to a root-served HTTPS app (localhost works for development). It emits a web manifest, build meta tag and module worker. Change the build id whenever shipped content changes. Pass colours from the resolved theme. Cache only public assets. A navigation tries the network first and falls back to the precached shell. API paths bypass the cache.

## Install

Set each version variable to the exact version of its package and check the declared peer ranges.

```sh
pnpm add --save-exact "@keel-kit/installable@$INSTALLABLE_VERSION" "@keel-kit/base@$BASE_VERSION" "@keel-kit/result@$RESULT_VERSION" "@keel-kit/log@$LOG_VERSION" "@keel-kit/copy@$COPY_VERSION" "@keel-kit/device@$DEVICE_VERSION" "@keel-kit/push@$PUSH_VERSION" "@keel-kit/lifecycle@$LIFECYCLE_VERSION" zod@4 react@19 vite@8
```

## Browser leave warnings

Use `guardReload(window, holds)` from `@keel-kit/installable/web` to acquire a managed hold and a browser leave warning together. Call the returned function with a reason when work becomes pending and release the hold after the write succeeds or is discarded. Other active holds stay registered. Browser settings and user activity affect whether a prompt is shown.

## API

```ts
import { installablePlugin } from "@keel-kit/installable/vite"

const plugin = installablePlugin({
  manifest: { name, shortName, icons, themeColor, backgroundColor, startUrl: "/" },
  plan: { build, precache: ["/index.html"], fallback: "/index.html", assets: ["/assets/"] },
  worker: { cachePrefix: "reader-", fallback, actionIds: ["open"] },
})
```

Capture installation before rendering. Use app-prefixed device storage. Supply a session store for reload markers. Register `installableCopy` for English and German.

```ts
import { createUpdater, createReloadHolds } from "@keel-kit/installable"
import { captureInstallPrompt, workerUpdateSource, armUpdateTriggers } from "@keel-kit/installable/web"
import { systemClock as clock } from "@keel-kit/base"

const install = captureInstallPrompt({ storage })
const holds = createReloadHolds(isEditingWithContent)
const source = workerUpdateSource({ scriptUrl: "/sw.js", clock })
const updater = createUpdater({ source, policy: "prompt", clock, storage, holds, reload: () => location.reload() })
const disarm = armUpdateTriggers(updater, { clock, intervalMs: 60000 })
```

## Seams

Use `useInstall`, `useUpdate`, `usePush` and `useReloadHold(holds, dirty, "draft")` from `/react`. Prompt from a click with `install.prompt()` or show the iOS guide. Accept or dismiss an offered update. Automatic policy `at-safe-moment` treats startup, navigation and hiding the page as safe. Signal router changes with `updater.trigger("navigation")`. A hold blocks both policies. On teardown call disarm, updater.dispose and install.dispose.

For apps without a worker use `versionPollSource` with a build string or JSON commit endpoint. For a custom worker call `installWorker` from `/worker`. Use a unique cache prefix per app. In the page pass subscription routes to `createPush`, call enable from a gesture and unregister before signing out. Wire `onNotificationNavigate` to the router and forward the presence reporter’s second argument to fetch for keepalive. Cancel both when leaving. Use `setBadge(0)` to clear the badge.


## Testing

Install the matching `@keel-kit/contract-kit` as a development dependency. The update-source contract expects a pending build. The push-api contract needs a sandbox endpoint. Memory fakes live under `/testing/update-source`, `/testing/push-api` and `/testing/worker-container`.

## Lessons

An installed worker can change between the prompt and the click. Activation checks its build again and waits for control before reloading. A target marker prevents loops when a cache returns stale HTML.

When the Vite plan sets `fallback`, a successful first install caches that shell, the manifest and the static entry scripts and their imported styles and assets before the worker takes control. A controlled offline reload therefore needs no online warm-up reload. List lazy chunks and additional public files such as icons from the public directory in `precache`. Do not put user data in the fallback HTML. Cache eviction, remote resources and disconnected data access remain outside this guarantee.
