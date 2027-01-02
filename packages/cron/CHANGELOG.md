# @keel-kit/cron

## 0.1.0

### Minor Changes

- 0279e78: First release of cron: pure five-field cron in an explicit IANA zone. `parseCron` returns typed
  failures; `nextAfter`, `latestSlot` and `slotsBetween` compute slots across daylight-saving gaps and
  overlaps; `slotKey` names one slot for idempotent inserts.
  
  An item that is not a plain decimal number, such as `0x1` or `1e1`, is refused as `syntax`;
  `unsupported` is kept for the named features (`@` shortcuts, month and day names, `L`, `W`, `#`, `?`)
  and wrapping ranges. The README gains a ticker-loop recipe over `every` from `@keel-kit/base`.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [a221445]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
  - @keel-kit/result@0.1.0
