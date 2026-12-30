---
"@keel-kit/agent-contract": minor
---

Say how an answer ended, and let a tool account for a call whose result was lost.

- `turn_ended` takes a `reason`, `limit` or `lost`, and `endingOf` in `./transcript` reads the last answer as `stopped`, `interrupted`, `limit` or `failed`. Older logs read the same way.
- An in-process tool can get a `callId`, which stays the same when the host dies and the call is looked at again. With `recover` it returns the result it recorded for that call. Keel never runs a lost call again. `lostCallResult` tells the assistant that the outcome is unknown when no tool can answer. `Capabilities.callIds` and `recoversCalls` say what a backend does.
- `stepsTool` lets the assistant write down the steps of a longer job, and `stepsOf` reads the current list from the transcript. `isStepsCall` recognises its calls on every backend, and `callsTool` does the same for any tool of the app.
- An interrupt closes every message that still waits as `withdrawn`, so a stop no longer starts the next answer. A backend that steers may hold a message until the running step is over and then closes it `steered`.
- Backend conformance adds the roles `interrupt_waiting` and `recover_call`, and checks the ending of a stopped and of a crashed answer. The scripted backend plays all of it, with `readsBetweenSteps` for messages read between steps.
- A message that brings its own `tools` or `systemPromptAppend` is never steered into a running turn. A withdrawn message can be sent again under its clientId, and `byClientId` then names the new one. The scripted Messages client takes the last text of a message as the prompt, also behind the results of tools.
- A call that was cut off while it may have run ends `cancelled` with `lost: true`, in `item_final` and in the transcript. When its recorded result is found, a second `item_final` with `lost` says so, and the item becomes `completed` or `failed`. `neverRan` tells such a call from one that never began. `recover_call` checks that the found result reaches the chat. A stored end without `lost` reads as before.
