# @keel-kit/device

## Purpose

Share the device's form, keyboard slot and storage between surfaces. The root is platform neutral. Only `./web` reads browser APIs.

## Install

Set each version variable to the exact version of its package and check the declared peer ranges. Install matching peers, especially when using a prerelease.

```sh
pnpm add --save-exact "@keel-kit/device@$DEVICE_VERSION" "@keel-kit/base@$BASE_VERSION" "@keel-kit/ui-contracts@$UI_CONTRACTS_VERSION" zod@4
```

Add the matching `@keel-kit/contract-kit` as a development dependency for `./testing`.

## API

```ts
import { prefixed, storedItem } from "@keel-kit/device";
import { browserStorage, displayMode, widthFormSource } from "@keel-kit/device/web";
import { z } from "zod";

const storage = browserStorage("local");
if (storage) {
  const panel = storedItem(prefixed(storage, "layout"), "panel", z.enum(["left", "right"]));
  panel.save("left");
  const side = panel.load();
}
const form = widthFormSource();
const current = form.get();
const mode = displayMode();
```

`browserStorage` returns null when access is blocked. `safeStorage` wraps a throwing backend. Unavailable reads return null, enumeration returns an empty list and writes become no-ops. `prefixed` exposes only keys below a dot-separated prefix. Use sibling prefixes for isolation. `storedItem` expects JSON that round-trips through its schema. Missing, unreadable and invalid values load as undefined. Invalid writes leave the previous item intact. Use `clear()` to remove it.

Pass session storage and an injected Random to `tabId`. Each fresh session store gets a separate token that survives reload. A browser that clones an opener's session storage can copy the token too. Use independent sessions when opening tabs. The token grants no authority.

`formForWidth` selects desktop from 768 CSS pixels. The browser source uses the same breakpoint and notifies on changes only. Cancel subscriptions on teardown.

Create one `createKeyboardSlot(viewport, { defaultHeight })` per device. Hold it while a field has focus. A default hold tracks positive measurements and uses the supplied height in their absence. A freeze hold keeps the current inset. Acquire the next hold before releasing the old one. Only the newest cancel can release the slot. With no owner, the inset is zero and the slot unsubscribes from the viewport.

## Seams

Supply synchronous `KeyValueStorage` to persistence helpers and `FormSource` to layout consumers. The web adapters accept an injected window. `tabId` accepts `Random` from base. The keyboard slot consumes a focus-aware `ViewportSource` from ui-contracts. It never measures a keyboard itself.

## Testing

`./testing` exports both contracts, their describe functions and `KEYBOARD_TRACES`. Give the storage kit an empty, isolated backend. Give the form kit a source and a change function that crosses the breakpoint each time. Use `memoryStorage` from `./testing/key-value-storage` and `memoryFormSource` from `./testing/form-source` to drive consumers without a browser.

## Lessons

Keep a single slot above individual fields. Releasing it during a handover briefly removes the inset. A viewport can also keep reporting a dismissed keyboard, so the final release must clear the inset even when no new measurement arrives.
