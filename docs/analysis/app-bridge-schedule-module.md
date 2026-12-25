# Analysis: `app-bridge/src/server/schedule/`

## Overview

The bridge defines validation and types in [types.ts](../../app-bridge/src/server/schedule/types.ts) and [rpc-schemas.ts](../../app-bridge/src/server/schedule/rpc-schemas.ts). [ScheduleRpc](../../app-bridge/src/client/schedule-rpc.ts) sends the requests. The [Go handlers](../../daemon/internal/server/session_schedule.go) manage the host's schedules. See the [creation flow](create-schedule-flow.md) for local-time previews and persistence.

## Domain Model

### `StoredSchedule`

The canonical persisted schedule record.

| Field | Type | Notes |
|-------|------|-------|
| `prompt` | `string` | The instruction sent to the agent on each run |
| `cadence` | `ScheduleCadence` | Discriminated union: `every` or `cron` |
| `target` | `ScheduleTarget` | Provider, existing agent or new agent template |
| `cwd` | `string \| null` (optional) | Working directory on the selected host |
| `status` | `ScheduleStatus` | `active \| paused \| completed` |
| `nextRunAt` | `string \| null` | ISO-8601 timestamp of next scheduled execution |
| `lastRunAt` | `string \| null` | ISO-8601 timestamp of last execution |
| `pausedAt` | `string \| null` | When the schedule was paused |
| `expiresAt` | `string \| null` | Optional expiration deadline |
| `maxRuns` | `number \| null` | Optional execution cap |
| `runs` | `ScheduleRun[]` | Full execution history |

### `ScheduleCadence`

Discriminated union of two recurrence patterns with optional timezone support:

- **`{ type: "every", everyMs: number, timezone?: string }`** — Fixed interval in milliseconds.
- **`{ type: "cron", expression: string, timezone?: string }`** — Standard cron expression string.

**Timezone Field**:
- Optional IANA timezone name (e.g., "Asia/Shanghai", "America/New_York")
- Defaults to UTC if not specified
- Used for timezone-aware cron scheduling:
  - User enters cron in local time
  - Frontend converts to UTC for storage
  - Backend evaluates UTC expression directly
  - Display converts back to local time

### `ScheduleTarget`

- `{ type: "provider", providerId }` selects the provider used by the manual create and edit forms.
- `{ type: "agent", agentId }` reuses an existing agent by nonempty string ID.
- `{ type: "new-agent", config }` uses the shared [agent session template](../decisions/adr-001-shared-agent-template-for-loop-and-schedule.md).
- A synthetic `unknown` target lets the client read obsolete records and offer a supported replacement. The create/update schema also accepts `self`, but the Go store rejects it. Send one of the three supported targets above.

### `ScheduleRun`

Single execution snapshot:

| Field | Type | Notes |
|-------|------|-------|
| `id` | `string` | Run identifier |
| `scheduledFor` | `string` | Planned execution time |
| `startedAt` | `string` | Actual start time |
| `endedAt` | `string \| null` | Completion time |
| `status` | `"running" \| "succeeded" \| "failed"` | Execution status |
| `agentId` | `string \| null` | Agent that executed the run |
| `output` | `string \| null` | Run output |
| `error` | `string \| null` | Error message if failed |

### `ScheduleSummary`

`StoredSchedule` with the `runs` array omitted. Used for list views to avoid transmitting full history.

---

## RPC Surface

The client matches each response to its request ID.

| Request | Response | Payload Notes |
|---------|----------|---------------|
| `schedule/create` | `schedule/create/response` | Returns a `ScheduleSummary` |
| `schedule/update` | `schedule/update/response` | Includes `scheduleId` and the updated configuration |
| `schedule/assist` | `schedule/assist/response` | Returns a proposal or clarification for review |
| `schedule/list` | `schedule/list/response` | Returns `ScheduleSummary[]` |
| `schedule/inspect` | `schedule/inspect/response` | Returns full `StoredSchedule` |
| `schedule/logs` | `schedule/logs/response` | Returns `ScheduleRun[]` for a given schedule |
| `schedule/pause` | `schedule/pause/response` | Toggles status to `paused` |
| `schedule/resume` | `schedule/resume/response` | Toggles status back to `active` |
| `schedule/delete` | `schedule/delete/response` | Returns deleted `scheduleId` |

The client allows 10 seconds for schedule management requests and 120 seconds for [assistant proposals](../architecture/schedule-assistant.md). An assistant proposal still needs confirmation before the app sends a mutation.

## Execution limits and previews

Create and update forward `cwd`, `maxRuns` and `expiresAt` when supplied. Times are strings on the wire. The detail screen reads `runs` from the full record to calculate remaining occurrences. List summaries omit that history. See [preview and time conversion](create-schedule-flow.md#preview-and-time-conversion).
