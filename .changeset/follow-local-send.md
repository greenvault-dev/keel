---
"@keel-kit/ui-contracts": minor
"@keel-kit/ui-web": minor
"@keel-kit/chat-state": minor
"@keel-kit/chat-ui": minor
"@keel-kit/discovery": patch
---

Change `endRequest` on an end-anchored virtual list to resume following the newest item. Chat uses the store's `localSendCount` to return to the latest message when sending a new prompt. Incoming messages and retries preserve the reading position. The guide documents the new list option.
