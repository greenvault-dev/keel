# @keel-kit/auth

## 0.1.0

### Minor Changes

- 2183668: First release of auth with Argon2id passwords, scoped cookies, bearer sessions, capabilities, magic and loopback links, a CLI, Hono and browser adapters, and contract-tested memory, SQLite and Postgres stores. The Node crypto adapter requires Node 24.7 or later.
- 384e86d: Pair devices through auth sessions, record and send mail with explicit delivery uncertainty, enqueue scoped jobs in caller transactions and persist event logs in local files. Auth exposes reusable revisioned records and imported bearer validation. Event-log shares its index between the memory and file stores.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- 65e10cf: Add backend recording and snapshot checks, hash-bound approvals, passkey enrollment and login, and a supervised browser CLI. Retire password sessions on validation when the credential policy requires a passkey.
- Updated dependencies [2183668]
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [f94b114]
- Updated dependencies [a221445]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [f94b114]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [f94b114]
- Updated dependencies [68a0f80]
  - @keel-kit/http-guard@0.1.0
  - @keel-kit/base@0.1.0
  - @keel-kit/env@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/lifecycle@0.1.0
  - @keel-kit/log@0.1.0
  - @keel-kit/pg-kit@0.1.0
  - @keel-kit/sqlite-kit@0.1.0
