import { useExclusiveAction } from "@/hooks/use-exclusive-action";
import { isValidCron, detectPreset, buildCronFromPreset, type FrequencyPreset, type CadenceType } from "@/utils/schedule-preview";
import { SchedulePreview, WorkspaceChoices } from "@/components/automation-context";
import { useCallback, useEffect, useMemo, useState } from "react";
import { View, Text, Pressable, ScrollView } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { AdaptiveModalSheet, AdaptiveTextInput } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { useCreateSchedule } from "@/hooks/use-create-schedule";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { detectTimezone, cronToUTC } from "@/utils/cron-timezone";
import { HelpCircle } from "lucide-react-native";
import type { ScheduleCadence, ScheduleTarget } from "@server/server/schedule/types";

interface ScheduleCreateModalProps {
  visible: boolean;
  onClose: () => void;
  serverId: string;
  initialValues?: ScheduleCreateInitialValues;
}

/** Prefill values for the assistant's "Edit in form" path. Cadence is LOCAL (pre-UTC-conversion). */
export interface ScheduleCreateInitialValues {
  name?: string | null;
  prompt?: string;
  cadence?: ScheduleCadence;
  target?: ScheduleTarget;
  cwd?: string | null;
  maxRuns?: number;
  expiresAt?: string;
}

export function ScheduleCreateModal({ visible, onClose, serverId, initialValues }: ScheduleCreateModalProps) {
  const { theme } = useUnistyles();
  const { entries: providers, isLoading: isProvidersLoading } = useProvidersSnapshot(serverId, {
    enabled: visible,
  });
  const { createSchedule, isCreating } = useCreateSchedule({ serverId });

  const [name, setName] = useState("");
  const [cwd, setCwd] = useState("");
  const [prompt, setPrompt] = useState("");
  const [cadenceType, setCadenceType] = useState<CadenceType>("cron");
  const [frequencyPreset, setFrequencyPreset] = useState<FrequencyPreset>("daily");
  const [hour, setHour] = useState("9");
  const [minute, setMinute] = useState("0");
  const [cronExpression, setCronExpression] = useState("0 9 * * *");
  const [everyMs, setEveryMs] = useState("3600000");
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null);
  const timezone = useMemo(() => detectTimezone(), []);
  const [error, setError] = useState<string | null>(null);
  // Seeded from initialValues only — the form has no UI for these (yet); they pass through on submit.
  const [maxRuns, setMaxRuns] = useState<number | undefined>(undefined);
  const [expiresAt, setExpiresAt] = useState<string | undefined>(undefined);

  // Seed fields when the assistant's "Edit in form" opens the modal with proposal values.
  useEffect(() => {
    if (!visible || !initialValues) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initialization: seed form fields from proposal values
    setName(initialValues.name ?? "");
    if (initialValues.prompt !== undefined) setPrompt(initialValues.prompt);
    setCwd(initialValues.cwd ?? "");
    if (initialValues.cadence) {
      if (initialValues.cadence.type === "cron") {
        setCadenceType("cron");
        const detected = detectPreset(initialValues.cadence.expression);
        setFrequencyPreset(detected.preset);
        setHour(detected.hour);
        setMinute(detected.minute);
        setCronExpression(initialValues.cadence.expression);
      } else {
        setCadenceType("every");
        setEveryMs(String(initialValues.cadence.everyMs));
      }
    }
    // Only provider targets map onto this form; agent/new-agent stay unselected for the user.
    setSelectedProviderId(initialValues.target?.type === "provider" ? initialValues.target.providerId : null);
    setMaxRuns(initialValues.maxRuns);
    setExpiresAt(initialValues.expiresAt);
    setError(null);
  }, [visible, initialValues]);

  const providerOptions = useMemo(() => {
    return (providers ?? []).map((provider) => ({
      id: provider.provider,
      label: provider.label || provider.provider,
      description: provider.description || "",
      status: provider.status,
      enabled: provider.enabled,
    }));
  }, [providers]);

  // Compute the local cron expression from preset + time
  const localCron = useMemo(() => {
    if (cadenceType === "every") return null;
    if (frequencyPreset === "custom") return cronExpression.trim();
    if (!/^\d{1,2}$/.test(hour) || !/^\d{1,2}$/.test(minute)) return null;
    const h = parseInt(hour, 10);
    const m = parseInt(minute, 10);
    if (Number.isNaN(h) || Number.isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
    return buildCronFromPreset(frequencyPreset, h, m);
  }, [cadenceType, frequencyPreset, hour, minute, cronExpression]);

  // Compute UTC preview
  const utcCron = useMemo(() => {
    if (!localCron || !isValidCron(localCron)) return null;
    const expression = cronToUTC(localCron, timezone);
    return isValidCron(expression) ? expression : null;
  }, [localCron, timezone]);

  const handlePresetChange = useCallback((preset: FrequencyPreset) => {
    setFrequencyPreset(preset);
    if (preset !== "custom") {
      const h = Number(hour || "9");
      const m = parseInt(minute, 10) || 0;
      setCronExpression(buildCronFromPreset(preset, h, m));
    }
  }, [hour, minute]);

  const handleCadenceTypeChange = useCallback((type: CadenceType) => {
    setCadenceType(type);
  }, []);

  const handleClose = useCallback(() => {
    setName("");
    setCwd("");
    setPrompt("");
    setCadenceType("cron");
    setFrequencyPreset("daily");
    setHour("9");
    setMinute("0");
    setCronExpression("0 9 * * *");
    setEveryMs("3600000");
    setSelectedProviderId(null);
    setMaxRuns(undefined);
    setExpiresAt(undefined);
    setError(null);
    onClose();
  }, [onClose]);

  const handleSubmit = useExclusiveAction(async () => {
    setError(null);
    if (!prompt.trim()) {
      setError("Prompt is required");
      return;
    }
    if (!selectedProviderId || !providerOptions.some((option) => option.id === selectedProviderId && option.enabled)) {
      setError("Please select a provider");
      return;
    }

    let cadence: ScheduleCadence;
    if (cadenceType === "cron") {
      if (!utcCron) {
        setError("Invalid schedule expression");
        return;
      }
      cadence = { type: "cron", expression: utcCron, timezone };
    } else {
      const ms = Number(everyMs.trim());
      if (!Number.isSafeInteger(ms) || ms <= 0) {
        setError("Interval must be a positive number");
        return;
      }
      cadence = { type: "every", everyMs: ms };
    }

    const target: ScheduleTarget = { type: "provider", providerId: selectedProviderId };

    try {
      await createSchedule({
        name: name.trim() || null,
        prompt: prompt.trim(),
        cadence,
        target,
        cwd: cwd.trim() || null,
        ...(maxRuns !== undefined ? { maxRuns } : {}),
        ...(expiresAt ? { expiresAt } : {}),
      });
      handleClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to create schedule");
    }
  });

  return (
    <AdaptiveModalSheet title="New Schedule" visible={visible} onClose={() => { if (!isCreating) handleClose(); }} scrollable={false}>
      <ScrollView pointerEvents={isCreating ? "none" : "auto"} style={styles.scroll} contentContainerStyle={styles.content}>
        {error ? (
          <View style={styles.errorBanner} testID="schedule-create-error">
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}

        <View style={styles.field}>
          <Text style={styles.label}>Name</Text>
          <AdaptiveTextInput editable={!isCreating}
            style={styles.input}
            placeholder="Optional name"
            value={name}
            onChangeText={setName}
            placeholderTextColor={theme.colors.foregroundMuted}
            testID="schedule-create-name-input"
          />
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>Working Directory</Text>
          <AdaptiveTextInput editable={!isCreating}
            style={styles.input}
            placeholder="/path/to/project"
            value={cwd}
            onChangeText={setCwd}
            placeholderTextColor={theme.colors.foregroundMuted}
            testID="schedule-create-cwd-input"
          />
          <WorkspaceChoices serverId={serverId} onChoose={setCwd} />
          <Text style={styles.helperText}>Used to group this schedule with a project</Text>
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>Prompt *</Text>
          <AdaptiveTextInput editable={!isCreating}
            style={[styles.input, styles.textArea]}
            placeholder="What should the agent do?"
            value={prompt}
            onChangeText={setPrompt}
            multiline
            numberOfLines={3}
            placeholderTextColor={theme.colors.foregroundMuted}
            testID="schedule-create-prompt-input"
          />
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>Cadence *</Text>
          <SegmentedControl
            size="sm"
            options={[
              { value: "cron" as CadenceType, label: "Cron" },
              { value: "every" as CadenceType, label: "Interval" },
            ]}
            value={cadenceType}
            onValueChange={handleCadenceTypeChange}
          />
        </View>

        {cadenceType === "cron" ? (
          <>
            <View style={styles.field}>
              <Text style={styles.label}>Frequency</Text>
              <SegmentedControl
                size="sm"
                options={[
                  { value: "daily" as FrequencyPreset, label: "Daily" },
                  { value: "hourly" as FrequencyPreset, label: "Hourly" },
                  { value: "weekly" as FrequencyPreset, label: "Mondays" },
                  { value: "custom" as FrequencyPreset, label: "Custom" },
                ]}
                value={frequencyPreset}
                onValueChange={handlePresetChange}
              />
            </View>

            {frequencyPreset !== "custom" ? (
              <View style={styles.field}>
                <Text style={styles.label}>Time</Text>
                <View style={styles.timeRow}>
                  {frequencyPreset !== "hourly" && (<>
                  <View style={styles.timeField}>
                    <AdaptiveTextInput editable={!isCreating}
                      style={styles.timeInput}
                      placeholder="00"
                      value={hour}
                      onChangeText={setHour}
                      keyboardType="numeric"
                      maxLength={2}
                      placeholderTextColor={theme.colors.foregroundMuted}
                    />
                    <Text style={styles.timeFieldLabel}>h</Text>
                  </View>
                  <Text style={styles.timeSeparator}>:</Text></>)}
                  <View style={styles.timeField}>
                    <AdaptiveTextInput editable={!isCreating}
                      style={styles.timeInput}
                      placeholder="00"
                      value={minute}
                      onChangeText={setMinute}
                      keyboardType="numeric"
                      maxLength={2}
                      placeholderTextColor={theme.colors.foregroundMuted}
                    />
                    <Text style={styles.timeFieldLabel}>min</Text>
                  </View>
                  <Text style={styles.timeHint}>(local time)</Text>
                </View>
              </View>
            ) : null}

            {frequencyPreset === "custom" ? (
              <View style={styles.field}>
                <Text style={styles.label}>Cron Expression</Text>
                <AdaptiveTextInput editable={!isCreating}
                  style={styles.input}
                  placeholder="0 9 * * *"
                  value={cronExpression}
                  onChangeText={setCronExpression}
                  placeholderTextColor={theme.colors.foregroundMuted}
                  testID="schedule-create-cron-expression-input"
                />
                <Text style={styles.helperText}>
                  Standard cron (minute hour day month weekday)
                </Text>
              </View>
            ) : null}

            <View style={styles.field}>
              <View style={styles.labelRow}>
                <Text style={styles.label}>Time zone</Text>
                <Tooltip enabledOnDesktop enabledOnMobile delayDuration={0}>
                  <TooltipTrigger>
                    <HelpCircle size={14} color={theme.colors.foregroundMuted} />
                  </TooltipTrigger>
                  <TooltipContent side="top" align="center">
                    <Text style={styles.tooltipText}>
                      Cron expressions are stored in UTC.{"\n"}
                      Your local time is automatically{"\n"}
                      converted to UTC for scheduling.
                    </Text>
                  </TooltipContent>
                </Tooltip>
              </View>
              <Text style={styles.timezoneValue}>{timezone}</Text>
            </View>


          </>
        ) : (
          <>
            <View style={styles.field}>
              <Text style={styles.label}>Interval (ms)</Text>
              <AdaptiveTextInput editable={!isCreating}
                style={styles.input}
                placeholder="3600000"
                value={everyMs}
                onChangeText={setEveryMs}
                keyboardType="numeric"
                placeholderTextColor={theme.colors.foregroundMuted}
                testID="schedule-create-interval-input"
              />
              <Text style={styles.helperText}>
                3600000 = 1 hour, 60000 = 1 minute
              </Text>
            </View>
          </>
        )}

        <View style={styles.field}>
          <Text style={styles.label}>Target Agent *</Text>
          {isProvidersLoading ? (
            <Text style={styles.helperText}>Loading providers...</Text>
          ) : providerOptions.length === 0 ? (
            <Text style={styles.helperText}>No providers available</Text>
          ) : (
            <View style={styles.agentList}>
              {providerOptions.map((provider) => {
                const isSelected = selectedProviderId === provider.id;
                return (
                  <Pressable
                    key={provider.id}
                    testID="schedule-create-provider-card"
                    data-selected={isSelected}
                    style={[
                      styles.agentCard,
                      isSelected && styles.agentCardActive,
                      !provider.enabled && styles.agentCardDisabled,
                    ]}
                    onPress={() => provider.enabled && setSelectedProviderId(provider.id)}
                    disabled={!provider.enabled}
                  >
                    <Text
                      style={[styles.agentName, isSelected && styles.agentNameActive]}
                      numberOfLines={1}
                    >
                      {provider.label}
                    </Text>
                    <Text style={styles.agentDesc} numberOfLines={1}>
                      {provider.status} · {provider.enabled ? "enabled" : "disabled"}
                      {provider.description ? ` · ${provider.description}` : ""}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>

        <SchedulePreview serverId={serverId} cwd={cwd} provider={selectedProviderId}
          timezone={timezone} expression={utcCron} everyMs={cadenceType === "every" ? everyMs : undefined}
          maxRuns={maxRuns} expiresAt={expiresAt} />
        <View style={styles.actions}>
          <Button variant="ghost" disabled={isCreating} onPress={handleClose}>
            Cancel
          </Button>
          <Button
            onPress={handleSubmit}
            loading={isCreating}
            testID="schedule-create-submit-button"
          >
            {isCreating ? "Creating..." : "Create Schedule"}
          </Button>
        </View>
      </ScrollView>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  scroll: {
    flex: 1,
  },
  content: {
    gap: theme.spacing[4],
    paddingBottom: theme.spacing[6],
  },
  field: {
    gap: theme.spacing[2],
  },
  label: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  labelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  input: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    color: theme.colors.foreground,
    borderWidth: 1,
    borderColor: theme.colors.border,
    fontSize: theme.fontSize.base,
  },
  textArea: {
    minHeight: 80,
    textAlignVertical: "top",
  },
  timeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  timeInput: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[3],
    color: theme.colors.foreground,
    borderWidth: 1,
    borderColor: theme.colors.border,
    fontSize: theme.fontSize.base,
    width: 56,
    textAlign: "center",
  },
  timeField: {
    alignItems: "center",
    gap: theme.spacing[1],
  },
  timeFieldLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.xs,
  },
  timeSeparator: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.medium,
  },
  timeHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  timezoneValue: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  tooltipText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.xs,
    lineHeight: 18,
  },
  helperText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  agentList: {
    gap: theme.spacing[2],
  },
  agentCard: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  agentCardActive: {
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.surface3,
  },
  agentCardDisabled: {
    opacity: 0.5,
  },
  agentName: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  agentNameActive: {
    color: theme.colors.accent,
  },
  agentDesc: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[3],
    marginTop: theme.spacing[2],
  },
  errorBanner: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
    padding: theme.spacing[4],
    borderWidth: 1,
    borderColor: theme.colors.palette.red[500],
  },
  errorText: {
    color: theme.colors.palette.red[500],
    fontSize: theme.fontSize.sm,
  },
}));
