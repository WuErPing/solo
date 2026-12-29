import { QueueOptions } from "./queue-options";
import { useState } from "react";
import { Text, View } from "react-native";
import { useSessionStore } from "@/stores/session-store";
import type { ProviderSnapshotEntry } from "@server/server/agent/agent-sdk-types";
import { Button } from "@/components/ui/button";
import { Choices, Field, styles } from "./idea-ui";
import { type IdeaPlan, providerName, repeatName, metered } from "./idea-model";

export function PlanFields({
  advanced,
  scheduler,
  taskId,
  recovery,
  runOnce,
  entries,
  serverId,
  plan,
  change,
}: {
  advanced: boolean;
  scheduler: boolean;
  taskId?: string;
  recovery: boolean;
  runOnce: boolean;
  entries?: ProviderSnapshotEntry[];
  serverId: string;
  plan: IdeaPlan;
  change: (p: Partial<IdeaPlan>) => void;
}) {
  const otherProviders = (advanced ? (entries ?? []) : [])
    .filter((e) => e.enabled && ["claude", "opencode", "pi"].includes(e.provider))
    .map((e) => e.provider);
  const workspaces = useSessionStore((s) => s.sessions[serverId]?.workspaces);
  const projects = Array.from(
    new Set(Array.from(workspaces?.values() ?? [], (w) => w.workspaceDirectory).filter(Boolean)),
  ).slice(0, 6);
  return (
    <>
      <View style={styles.stack}>
        <Field
          label="Project directory"
          testID="idea-cwd"
          value={plan.cwd}
          placeholder="~/code/project or /absolute/path"
          onChange={(cwd) => change({ cwd })}
        />
        {projects.length > 0 && (
          <Choices
            values={projects}
            name="project"
            active={plan.cwd}
            onChange={(cwd) => change({ cwd })}
            label={(path) => path.split("/").slice(-2).join("/")}
          />
        )}
      </View>
      {runOnce ? (
        <Text style={styles.meta}>
          Starts a new Agent session. Follow progress, approve requests and continue the conversation there.
          The first reply stays with this idea. Waits up to one hour for the project and quota.
        </Text>
      ) : (
        <Timing plan={plan} change={change} advanced={advanced} />
      )}
      <View style={styles.stack}>
        <Text style={styles.label}>Agent</Text>
        <Choices
          name="provider"
          values={["auto", "kimi", "codex", ...otherProviders]}
          active={plan.provider}
          label={providerName}
          onChange={(provider) => {
            if (provider !== plan.provider)
              change({
                provider,
                reserve: metered(provider) ? (metered(plan.provider) ? plan.reserve : 20) : 0,
                model: undefined,
                thinking: undefined,
                modeId: undefined,
              });
          }}
        />
        <Text style={styles.meta}>
          {plan.provider === "auto" ? "Auto selects an eligible provider on this host. The default choices are Kimi and Codex. " : ""}
          Uses the host’s CLI account and permissions. Make sure Usage tracks the same account.
        </Text>
      </View>
      {metered(plan.provider) ? (
        <View style={styles.stack}>
          <Text style={styles.label}>Minimum remaining before starting</Text>
          <Choices
            name="reserve"
            values={["0", "10", "20", "30", "50"]}
            active={String(plan.reserve)}
            label={(v) => v + "%"}
            onChange={(v) => change({ reserve: Number(v) })}
          />
          <Text style={styles.meta}>
            Waits if Usage is unavailable or any applicable limit has {plan.reserve}% or less left. This check
            cannot cap the cost of a turn.
          </Text>
        </View>
      ) : (
        <Text style={styles.meta}>This provider runs without a quota check.</Text>
      )}
      {advanced && (
        <>
          {!runOnce && <Verification plan={plan} change={change} />}
          <Settings plan={plan} change={change} entries={entries}>
            {!runOnce && scheduler && (
              <QueueOptions serverId={serverId} taskId={taskId} plan={plan} change={change} />
            )}
          </Settings>
        </>
      )}
      {!runOnce && <RecoveryOptions supported={recovery} plan={plan} change={change} />}
      {!runOnce && ["auto", "kimi"].includes(plan.provider) && !plan.modeId && (
        <Text style={styles.meta}>
          Kimi Code uses Ask When Needed (yolo) for unattended work. Routine edits and commands can run
          automatically.
        </Text>
      )}
    </>
  );
}

type Options = { plan: IdeaPlan; change: (patch: Partial<IdeaPlan>) => void };

function RecoveryOptions({ plan, change, supported }: Options & { supported: boolean }) {
  if (!supported) {
    if (!plan.catchUp && !plan.keepRunning) return null;
    return (
      <View style={styles.stack}>
        <Text style={styles.meta}>Reconnect or update Solo on this host to keep recovery options.</Text>
        <Button
          variant="secondary"
          onPress={() => change({ catchUp: undefined, keepRunning: undefined })}
        >
          Remove recovery options
        </Button>
      </View>
    );
  }
  return (
    <>
      <View style={styles.stack}>
        <Text style={styles.label}>If the start window is missed</Text>
        <Choices
          name="catch-up"
          values={["skip", "latest"]}
          active={plan.catchUp === false ? "skip" : "latest"}
          label={(v) => (v === "latest" ? "Catch up once" : "Skip")}
          onChange={(v) => change({ catchUp: v === "latest" })}
        />
        {plan.catchUp !== false && (
          <Text style={styles.meta}>
            Only the latest missed run can start after the window closes. Quota checks still apply.
          </Text>
        )}
      </View>
      <View style={styles.stack}>
        <Text style={styles.label}>When the Solo service restarts</Text>
        <Choices
          name="restart"
          values={["interrupt", "continue"]}
          active={plan.keepRunning === false ? "interrupt" : "continue"}
          label={(v) => (v === "continue" ? "Keep running" : "Interrupt")}
          onChange={(v) => change({ keepRunning: v === "continue" })}
        />
        {plan.keepRunning !== false && (
          <Text style={styles.meta}>
            A separate process continues even if Solo closes. Use Stop run to cancel. Shutting down
            the computer interrupts the process.
          </Text>
        )}
      </View>
    </>
  );
}

function Timing({ plan, change, advanced }: Options & { advanced: boolean }) {
  return (
    <>
      <View style={styles.stack}>
        <Text style={styles.label}>When</Text>
        <Choices
          name="repeat"
          values={
            advanced
              ? ["now", "once", "daily", "weekdays", "weekly", "cron", "interval"]
              : ["once", "daily", "weekdays", "weekly"]
          }
          active={plan.repeat}
          label={repeatName}
          onChange={(repeat) =>
            change({
              repeat,
              intervalMinutes: repeat === "interval" ? (plan.intervalMinutes ?? 60) : undefined,
              cron: repeat === "cron" ? (plan.cron ?? "0 9 * * 1-5") : undefined,
            })
          }
        />
      </View>
      {plan.repeat === "now" ? (
        <Text style={styles.meta}>
          Starts as soon as the project and agent are available. The initial window lasts one hour.
        </Text>
      ) : plan.repeat === "cron" ? (
        <Field
          key="cron"
          testID="task-cron"
          label={"Cron · " + plan.zone + " · minute hour day month weekday"}
          value={plan.cron ?? ""}
          onChange={(cron) => change({ cron })}
        />
      ) : plan.repeat === "interval" ? (
        <Field
          key="interval"
          testID="task-interval"
          label="Interval in minutes"
          getInitialValue={() => String(plan.intervalMinutes ?? 60)}
          onChange={(value) => change({ intervalMinutes: /^\d+$/.test(value) ? Number(value) : 0 })}
        />
      ) : (
        <>
          <Field
            label={plan.repeat === "once" ? "Run date" : "First date"}
            testID="idea-date"
            value={plan.date}
            placeholder="YYYY-MM-DD"
            onChange={(date) => change({ date })}
            maxLength={10}
          />
          <View style={styles.stack}>
            <Text style={styles.label}>Start window · {plan.zone}</Text>
            <Choices
              name="window"
              values={["00:00–08:00", "08:00–09:00"]}
              active={plan.start + "–" + plan.end}
              label={(v) => v}
              onChange={(v) => {
                const [start, end] = v.split("–");
                change({ start, end });
              }}
            />
            <View style={styles.inline}>
              <View style={styles.fill}>
                <Field
                  label="From"
                  value={plan.start}
                  onChange={(start) => change({ start })}
                  testID="idea-start"
                  maxLength={5}
                />
              </View>
              <View style={styles.fill}>
                <Field
                  label="Until"
                  value={plan.end}
                  onChange={(end) => change({ end })}
                  testID="idea-end"
                  maxLength={5}
                />
              </View>
            </View>
            <Text style={styles.meta}>
              {plan.end < plan.start ? "Ends the next day. " : ""}Work may finish after the window closes.
            </Text>
          </View>
        </>
      )}
      {["cron", "interval"].includes(plan.repeat) && (
        <Text style={styles.meta}>
          The initial window ends at the next occurrence or after one hour, whichever comes first.
        </Text>
      )}
    </>
  );
}
function Verification({ plan, change }: Options) {
  return (
    <View style={styles.stack}>
      <Text style={styles.label}>Execution</Text>
      <Choices
        name="execution"
        active={plan.attempts ? "verify" : "single"}
        values={["single", "verify"]}
        label={(v) => (v === "single" ? "Single run" : "Verify & retry")}
        onChange={(v) =>
          change(
            v === "single"
              ? { check: undefined, attempts: undefined, verifyPrompt: undefined }
              : {
                  attempts: plan.attempts ?? 3,
                  check: plan.verifyPrompt !== undefined ? undefined : (plan.check ?? ""),
                },
          )
        }
      />
      {plan.attempts ? (
        <>
          <Choices
            name="method"
            values={["command", "review"]}
            label={(v) => (v === "command" ? "Command" : "Separate agent")}
            active={plan.verifyPrompt !== undefined ? "review" : "command"}
            onChange={(v) =>
              change(
                v === "command"
                  ? { verifyPrompt: undefined, check: plan.check ?? "" }
                  : { check: undefined, verifyPrompt: plan.verifyPrompt ?? "" },
              )
            }
          />
          {plan.verifyPrompt !== undefined ? (
            <Field
              key="review"
              label="Review criteria"
              testID="task-review"
              multiline
              getInitialValue={() => plan.verifyPrompt ?? ""}
              onChange={(verifyPrompt) => change({ verifyPrompt })}
            />
          ) : (
            <Field
              key="check"
              label="Verification command"
              testID="task-check"
              placeholder="make ci"
              getInitialValue={() => plan.check ?? ""}
              onChange={(check) => change({ check })}
            />
          )}
          <Text style={styles.meta}>
            {plan.verifyPrompt !== undefined
              ? "Uses a fresh session on the same provider. Each review consumes quota."
              : "Runs in Bash on the host, outside the agent sandbox. Only use trusted commands."}{" "}
            A failed check sends the diagnostic to the next attempt.
          </Text>
          <Text style={styles.label}>Maximum attempts</Text>
          <Choices
            name="attempts"
            values={["1", "2", "3", "5", "10"]}
            active={String(plan.attempts)}
            label={(v) => v}
            onChange={(v) => change({ attempts: Number(v) })}
          />
        </>
      ) : null}
    </View>
  );
}

function TimeoutOptions({ plan, change }: Options) {
  return (
    <>
      <Text style={styles.label}>{plan.agentSession ? "First turn timeout" : "Total timeout"}</Text>
      <Choices
        name="timeout"
        values={plan.agentSession ? ["", "5", "15", "30"] : ["", "5", "15", "30", "60", "120"]}
        active={String(plan.timeoutMinutes || "")}
        label={(v) => (v ? v + " min" : plan.agentSession ? "Agent default" : "Host default")}
        onChange={(v) => change({ timeoutMinutes: v ? Number(v) : undefined })}
      />
      {!plan.agentSession && !plan.timeoutMinutes && (
        <Text style={styles.meta}>
          Tasks run in the background until the agent finishes or you stop the run. Older hosts may
          apply a five-minute limit.
        </Text>
      )}
    </>
  );
}

function Settings({ plan, change, entries, children }: React.PropsWithChildren<Options & { entries?: ProviderSnapshotEntry[] }>) {
  const options =
    plan.provider === "kimi" && !plan.agentSession
      ? [
          { id: "default", label: "Default" },
          { id: "plan", label: "Plan" },
          { id: "yolo", label: "Ask when needed (yolo)" },
        ]
      : (entries?.find((e) => e.provider === plan.provider)?.modes ?? []);
  const [more, setMore] = useState(!!(plan.model || plan.modeId || plan.thinking || plan.timeoutMinutes));
  return (
    <>
      <Button size="sm" variant="secondary" onPress={() => setMore(!more)}>
        {more ? "Hide advanced options" : "Advanced options"}
      </Button>
      {more && (
        <>
          {children}
          <TimeoutOptions plan={plan} change={change} />
          {plan.provider === "auto" ? (
            <Text style={styles.meta}>
              Choose one provider to set its model, thinking level and permissions.
            </Text>
          ) : (
            <View key={plan.provider} style={styles.stack}>
              <Field
                label="Model ID"
                placeholder="Host default"
                testID="task-model"
                getInitialValue={() => plan.model ?? ""}
                onChange={(model) => change({ model })}
              />
              <Field
                label="Thinking level ID"
                placeholder="Host default"
                testID="task-thinking"
                getInitialValue={() => plan.thinking ?? ""}
                onChange={(thinking) => change({ thinking })}
              />
              <Text style={styles.label}>Permissions</Text>
              <Choices
                name="mode"
                values={["", ...options.map((o) => o.id)]}
                active={
                  !plan.agentSession && plan.provider === "kimi" && plan.modeId === "bypassPermissions"
                    ? "yolo"
                    : (plan.modeId ?? "")
                }
                label={(v) =>
                  options.find((o) => o.id === v)?.label ?? (plan.agentSession ? "Agent default" : "Task default")
                }
                onChange={(modeId) => change({ modeId })}
              />
            </View>
          )}
        </>
      )}
    </>
  );
}
