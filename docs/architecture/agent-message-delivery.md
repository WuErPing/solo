# Agent message delivery

## What an acknowledgement means

The Web and Android clients assign a message ID before the first send. An explicit retry of an unchanged pending message uses the same ID. Each RPC has its own request ID.

The daemon serializes admission per agent. Before calling the provider it atomically replaces the agent JSON record with the running state and a receipt containing the message ID and a digest of the text, images and attachments. A matching retry returns success without another provider invocation or memory entry. Reusing the ID for different content returns an error. Failed writes prevent dispatch.

The most recent 256 IDs per agent survive daemon restarts. Missing IDs, older evicted IDs and older daemons fall outside this guarantee. A receipt confirms acceptance only. A host can stop before provider execution or after an external side effect. A running record without a live provider after restart becomes an interrupted turn. Inspect the conversation and external results before continuing. Provider crash recovery retains its existing one-retry budget.

Hosts advertise `agentMessageReceipts`. A read-only `agent_message_status_request` carries `requestId`, `agentId` and `messageId`. It returns the same correlated `send_agent_message_response` envelope as admission. Missing receipts never cause automatic resubmission.

## Outgoing messages

| Status | What happens next |
|---|---|
| Queued | One item can advance after a running agent reports a successful finish with no pending permission. |
| Waiting for stop | Send and interrupt requests cancellation and waits for idle. Another Stop pauses the replacement. |
| Sending | The message remains in the outbox until the daemon acknowledges it. |
| Not sent | Review the message or retry. Missing images block submission of partial content. |
| Unconfirmed | Check the receipt or review the conversation. Reconnect checks supported hosts without replaying a prompt. |
| Paused | Resume manually after reviewing the conversation. Editing creates a new submission. |

Web and Android use local AsyncStorage records keyed by host, agent and message. The outbox includes unsent text and attachment references without additional application-level encryption. Image cleanup also checks persisted messages on disconnected hosts. Successful delivery removes the local outbox entry. Restoring the app pauses queued work and treats interrupted sends as unconfirmed. New draft edits survive both delayed success and failure.

## Turn and transport boundaries

The daemon waits up to two seconds for the previous provider invocation to return after a terminal event. A turn sequence guards delayed cleanup, watchdogs and crash recovery. Stale terminal events keep their history boundary but cannot finish a newer turn. The app ignores older status snapshots and prevents canceled or unsuccessful turns from advancing the queue.

The daemon registers cancellation before handing an accepted turn to the provider. A successful Stop also cancels a pending crash retry. Stopping, deleting or archiving the agent before Kimi Code starts prevents that scheduled invocation. A stop cannot undo work already performed by a running process. The UI waits for the resulting state and lets the user retry on rejection or timeout. Running agents show recent activity and indicate a quiet period after one minute. A quiet period can occur during a long tool call. See [agent stall detection](agent-stall-detection.md) for daemon intervention.

When several ordinary schedules are due together, the executor checks each slot again immediately before dispatch. Pausing, deleting or rescheduling a waiting job invalidates the old slot. If a plan changes during execution, the result stays attributed to the original slot and the new plan keeps its next start time. [Ideas](../product/ideas.md) performs its own version and quota checks.

Each session keeps one inbound processor across socket reconnects. The last socket leaving starts the grace timer. A reconnect cancels that timer and queues the backlog before live messages. An earlier timer or a slow writer finishing cleanup cannot expire a later connection. Terminal output subscriptions are released on unsubscribe or session cleanup.

Interactive sends, cancels, resumes and tmux writes require a connected transport. The socket writer publishes queue entries and wakeups under the same lock so an empty wakeup cannot prematurely terminate the writer. [Tmux pane input](tmux-pane-content-loading.md#132-send-once-and-reconcile-the-result) has separate delivery semantics.

## Regression checks

Run `make ci` from the repository root. For transport recovery, run the following from the app directory with freshly built daemon and bridge artifacts and isolated test data.

```sh
npx playwright test e2e/{grace-period-recovery,reconnect-resilience,message-ordering,rapid-fire-messages,timeline-pagination,relay-data-socket-timeout-regression}.spec.ts
```

The lost-receipt test drops an acknowledgement from a local mock provider, reconnects, checks the receipt and retries the same ID. It checks the resulting user and assistant rows. The Go queue stress test drives 40,000 messages through short bursts. Tests of real tmux byte delivery use their own temporary socket directory.
