# Analysis: Create Schedule Flow

## Overview

End-to-end flow for creating a schedule in Solo's schedule subsystem. A schedule periodically executes a prompt against an agent using either a cron expression or a fixed interval.

### Timezone-Aware Scheduling

The schedule system implements timezone-aware cron scheduling:

1. **User Input**: Users enter cron expressions in their local timezone (e.g., "每天 00:25" in Asia/Shanghai)
2. **Storage**: Frontend converts local time to UTC for storage (`cronToUTC`)
3. **Evaluation**: Backend evaluates UTC expressions directly (no double-conversion)
4. **Display**: Frontend converts UTC back to local time for display (`cronFromUTC`)

**Key Utilities** (in `app/src/utils/cron-timezone.ts`):
- `detectTimezone()`: Detects user's IANA timezone (e.g., "Asia/Shanghai")
- `cronToUTC(expression, timezone)`: Converts local cron to UTC
- `cronFromUTC(expression, timezone)`: Converts UTC cron to local time
- `describeCron(expression)`: Generates friendly description (e.g., "每天 00:25")

**Backend Self-Healing**:
- `fixupNextRunAt()` in `daemon/internal/schedule/store.go` recomputes `nextRunAt` for active schedules on load
- Fixes stale values from previous buggy NextRunAt computation

---

## Flow Diagram

```
[/h/<serverId>/schedules/create → SchedulesScreen → ScheduleCreateModal]
        ↓
[Hook: useCreateSchedule] ──→ [React Query: invalidate schedules list]
        ↓
[Client: daemon-client.scheduleCreate()]
        ↓
[WebSocket RPC: "schedule/create"]
        ↓
[Daemon: Session.handleScheduleCreate()]
        ↓
[Store: schedule.Store.Create()] ──→ [Host schedules.json]
        ↓
[Return ScheduleSummary]
```

---

## 1. User Interface Layer

**File:** `app/src/components/schedule-create-modal.tsx`

The modal collects the following fields from the user:

| Field | Required | Default | Description |
|-------|----------|---------|-------------|
| `name` | No | `""` | Human-readable schedule name |
| `prompt` | **Yes** | `""` | The instruction sent to the agent on each run |
| `cadenceType` | **Yes** | `"cron"` | `"cron"` or `"every"` |
| `cronExpression` | Conditional | `"0 9 * * *"` | Standard cron expression (when `cadenceType=cron`) |
| `everyMs` | Conditional | `"3600000"` | Interval in milliseconds (when `cadenceType=every`) |
| `selectedProviderId` | Yes | `null` | Enabled provider on this host |
| `cwd` | No | Empty | Manual directory or one of up to six recent workspaces on this host |
| `maxRuns`, `expiresAt` | No | Unset | Optional limits carried through from an assistant proposal |

### Form Validation

The form requires a nonblank prompt and an enabled provider. A fixed interval must be a positive safe integer in milliseconds. For cron, the app checks the five-field expression before and after UTC conversion. Partial or invalid input can produce an empty preview. Closing the form resets the values.

### Preview and time conversion

The create and edit forms share [WorkspaceChoices and SchedulePreview](../../app/src/components/automation-context.tsx). The summary displays the host, directory, provider, permission expectations and any execution limits. Selecting **Show UTC expression** reveals the value sent to the daemon.

- [nextRuns](../../app/src/utils/schedule-preview.ts) estimates up to three occurrences from the current time, applying the supplied count and expiry. Interval estimates start one interval from now. Croner evaluates the converted expression in UTC. The preview creates no jobs.
- The [detail screen](../../app/src/screens/schedule-detail-screen.tsx) starts with the active schedule's host-provided `nextRunAt` and estimates up to two more runs. It accounts for recorded runs and excludes dates at or after expiry.
- The [timezone converter](../../app/src/utils/cron-timezone.ts) uses the current offset. For example, Monday 00:30 in Asia/Shanghai becomes Sunday 16:30 UTC (`30 16 * * 0`). Numeric minutes support fractional-hour offsets. A single numeric hour and numeric weekdays with unrestricted month and day of month allow the weekday to shift across midnight.
- A saved UTC expression stays fixed across daylight saving transitions. Review complex custom ranges, lists and steps in UTC. The client preview and daemon use different parsers, so the host's next run is authoritative.

---

## 2. React Hook Layer

**File:** `app/src/hooks/use-create-schedule.ts`

### Interface

```typescript
interface CreateScheduleInput {
  name?: string | null;
  prompt: string;
  cadence: ScheduleCadence;
  target: ScheduleTarget;
  cwd?: string | null;
  maxRuns?: number;
  expiresAt?: string;
}

interface CreateScheduleResult {
  createSchedule: (input: CreateScheduleInput) => Promise<ScheduleSummary>;
  isCreating: boolean;
}
```

### Behavior

- Wraps `useMutation` from `@tanstack/react-query`
- Calls `client.scheduleCreate(...)` via `useHostRuntimeClient`
- On success, inserts the summary once by ID into the host list cache and invalidates that query
- Returns `isCreating` (maps to `mutation.isPending`) for loading states

### Target Construction

The manual form builds `{ type: "provider", providerId: selectedProviderId }`. Existing-agent and new-agent targets are supported by the [wire contract](app-bridge-schedule-module.md#scheduletarget). When editing such a target in the provider form, choose a provider explicitly and review the resulting change before saving.

---

## 3. App-Bridge Client Layer

See [ScheduleRpc](../../app-bridge/src/client/schedule-rpc.ts). Creation and editing forward the working directory and optional limits. Updates include `scheduleId`.

### Method Signature

```typescript
async scheduleCreate(options: CreateScheduleOptions): Promise<ScheduleCreatePayload>
```

### RPC Message Construction

The connection manager supplies a request ID when the caller omits it. The following example shows the resulting message for a Monday morning job in Shanghai.

```json
{
  "type": "schedule/create",
  "requestId": "example-1",
  "name": "Weekly review",
  "prompt": "Summarize the changes from the last week.",
  "cadence": { "type": "cron", "expression": "30 16 * * 0", "timezone": "Asia/Shanghai" },
  "target": { "type": "provider", "providerId": "claude" },
  "cwd": "/work/project"
}
```

### Request/Response Pattern

- Sends correlated session request via WebSocket
- Waits for response type: `"schedule/create/response"`
- Timeout: 10 seconds

---

## 4. Protocol Layer

**File:** `protocol/message_schedule.go`

[ScheduleCreateRequest and ScheduleCreateResponse](../../protocol/message_schedule.go) carry the correlated request ID. The response payload contains a schedule summary on success or an error string on failure.

---

## 5. Daemon Handler Layer

**File:** `daemon/internal/server/session_schedule.go`

### Handler

```go
func (s *Session) handleScheduleCreate(m *protocol.ScheduleCreateRequest) {
    sched, err := s.scheduleStore.Create(*m)
    if err != nil {
        s.sendScheduleCreateResponse(m.RequestID, nil, err.Error())
        return
    }
    summary := toScheduleSummary(sched)
    s.sendScheduleCreateResponse(m.RequestID, &summary, "")
}
```

### Error Handling

- Store-level validation errors → returned as string in `error` field
- Success → returns `ScheduleSummary` (runs array omitted)

---

## 6. Schedule Store Layer

**File:** `daemon/internal/schedule/store.go`

### Validation Rules

| Check | Error Message |
|-------|--------------|
| Blank or whitespace-only prompt | `"prompt is required"` |
| `Cadence.Type` not in `{"cron", "every"}` | `"invalid cadence type: X"` |
| `Cadence.Type == "every" && EveryMs <= 0` | `"everyMs must be positive"` |
| `Cadence.Type == "cron" && Expression == ""` | `"cron expression is required"` |

The store also validates the target. A provider needs a provider ID, an agent needs an agent ID, and a new-agent template needs a provider and working directory.

### Next Run Computation

The [Go scheduler](../../daemon/internal/schedule/cron.go) adds `everyMs` for fixed intervals. For cron it validates the IANA zone, parses five fields with `robfig/cron` and computes the next occurrence in UTC. Invalid zones or expressions and schedules with no next occurrence yield no next time. The store's nonempty-expression check alone does not ensure that a job can run.

### Storage

[Store.Create](../../daemon/internal/schedule/store.go) assigns an ID, marks the record active, initializes an empty run history and computes `nextRunAt`. The daemon configures `<SoloHome>/schedules.json`. The store protects its map with a mutex, writes JSON through a temporary file and reloads it on startup. A store constructed without a data path operates in memory.

---

## 7. Response Flow

### Success Response (selected fields)

```json
{
  "type": "schedule/create/response",
  "payload": {
    "requestId": "example-1",
    "schedule": {
      "id": "ac9fe5f767d34d05",
      "name": "Weekly review",
      "prompt": "Summarize the changes from the last week.",
      "cadence": { "type": "cron", "expression": "30 16 * * 0", "timezone": "Asia/Shanghai" },
      "target": { "type": "provider", "providerId": "claude" },
      "cwd": "/work/project",
      "status": "active",
      "createdAt": "2026-12-25T12:00:00Z",
      "updatedAt": "2026-12-25T12:00:00Z",
      "nextRunAt": "2026-12-27T16:30:00Z"
    },
    "error": null
  }
}
```

### Error Response

```json
{
  "type": "schedule/create/response",
  "payload": {
    "requestId": "...",
    "schedule": null,
    "error": "prompt is required"
  }
}
```

---

## Related Files

| Layer | File | Purpose |
|-------|------|---------|
| UI | `app/src/components/schedule-create-modal.tsx` | Form modal |
| UI | `app/src/screens/schedules-screen.tsx` | List view |
| Hook | `app/src/hooks/use-create-schedule.ts` | Creation mutation |
| Hook | `app/src/hooks/use-schedules.ts` | List query |
| Client | `app-bridge/src/client/schedule-rpc.ts` | RPC client method |
| Schema | `app-bridge/src/server/schedule/rpc-schemas.ts` | Zod request/response schemas |
| Protocol | `protocol/message_schedule.go` | Go message types |
| Handler | `daemon/internal/server/session_schedule.go` | Session RPC handlers |
| Store | `daemon/internal/schedule/store.go` | State and JSON persistence |
| Types | `app-bridge/src/server/schedule/types.ts` | Domain model types |
