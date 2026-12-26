import { useHostLabel } from "@/runtime/host-runtime";
import { useCallback, useMemo, useState, useEffect } from "react";
import { View, Text, ScrollView, Pressable } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { router } from "expo-router";
import { ChevronDown, ChevronRight } from "lucide-react-native";
import { goBackOrReplace } from "@/utils/home-navigation";
import { BackHeader } from "@/components/headers/back-header";
import { Button } from "@/components/ui/button";
import { AdaptiveTextInput } from "@/components/adaptive-modal-sheet";
import { useCreateLoop } from "@/hooks/use-create-loop";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { buildHostLoopDetailRoute, buildHostLoopsRoute } from "@/utils/host-routes";
import type { AgentProvider } from "@server/server/agent/agent-sdk-types";

import { WorkspaceChoices } from "@/components/automation-context";

// Expo remounts the navigation stack on form-factor changes. Keep unsaved text
// in memory only and never cache permission grants.
const drafts = new Map<string, {
  name: string; prompt: string; cwd: string; verifyCheck: string; maxIterations: string;
  model: string; systemPrompt: string; selectedProvider: string | null;
}>();

export function LoopCreateScreen({ serverId }: { serverId: string }) {
  return <LoopEditor key={serverId} serverId={serverId} />;
}

function LoopEditor({serverId}: {serverId: string}) {
  const hostLabel = useHostLabel(serverId);
  const [saved] = useState(() => drafts.get(serverId) ?? {
    name: "", prompt: "", cwd: "", verifyCheck: "", maxIterations: "10",
    selectedProvider: null, model: "", systemPrompt: "",
  });
  const { theme } = useUnistyles();
  const { createLoop, isCreating } = useCreateLoop({ serverId });
  const { entries: providers, isLoading: isProvidersLoading } = useProvidersSnapshot(serverId, {
    enabled: true,
  });

  const [name, setName] = useState(saved.name);
  const [prompt, setPrompt] = useState(saved.prompt);
  const [cwd, setCwd] = useState(saved.cwd);
  const [verifyCheck, setVerifyCheck] = useState(saved.verifyCheck);
  const [maxIterations, setMaxIterations] = useState(saved.maxIterations);
  const [isAgentOpen, setIsAgentOpen] = useState(false);
  const [selectedProvider, setSelectedProvider] = useState<string | null>(saved.selectedProvider);
  const [chosenMode, setSelectedMode] = useState<string | null>(null);
  const [model, setModel] = useState(saved.model);
  const [systemPrompt, setSystemPrompt] = useState(saved.systemPrompt);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    drafts.set(serverId, { name, prompt, cwd, verifyCheck, maxIterations, model, systemPrompt, selectedProvider });
  }, [serverId, name, prompt, cwd, verifyCheck, maxIterations, model, systemPrompt, selectedProvider]);

  const providerOptions = useMemo(() => {
    return (providers ?? []).map((provider) => ({
      id: provider.provider,
      label: provider.label || provider.provider,
      description: provider.description || "",
      status: provider.status,
      enabled: provider.enabled,
    }));
  }, [providers]);

  const selectedProviderEntry = useMemo(
    () => (providers ?? []).find((p) => p.provider === selectedProvider) ?? null,
    [providers, selectedProvider],
  );
  const modeOptions = useMemo(
    () => selectedProviderEntry?.modes ?? [],
    [selectedProviderEntry],
  );

  // The daemon picks the broadest mode when omitted. Send an explicit,
  // limited mode where available and require a choice for wider access.
  const selectedMode = useMemo(() => modeOptions.find((mode) => mode.id === chosenMode)?.id ??
    ["default", "auto"].find((id) => modeOptions.some((mode) => mode.id === id)) ?? null, [modeOptions, chosenMode]);
  const modeLabel = modeOptions.find((mode) => mode.id === selectedMode)?.label;
  const [allowDefault, setAllowDefault] = useState(false);

  const agentTemplate = useMemo(() => {
    if (!selectedProvider) {
      return null;
    }
    return {
      provider: selectedProvider as AgentProvider,
      cwd: cwd.trim() || "/",
      model: model.trim() || undefined,
      systemPrompt: systemPrompt.trim() || undefined,
      modeId: selectedMode ?? undefined,
    };
  }, [selectedProvider, cwd, model, systemPrompt, selectedMode]);

  const handleSubmit = useCallback(async () => {
    setError(null);
    if (!prompt.trim()) {
      setError("Prompt is required");
      return;
    }
    if (!cwd.trim()) {
      setError("Working directory is required");
      return;
    }

    const iterations = parseInt(maxIterations.trim(), 10);
    if (!/^\d+$/.test(maxIterations.trim()) || !Number.isSafeInteger(iterations) || iterations <= 0) {
      setError("Max iterations must be a positive number");
      return;
    }

    if (selectedProvider && !selectedProviderEntry?.enabled) {
      setError("Choose an enabled provider");
      return;
    }
    if (modeOptions.length && !selectedMode) {
      setError("Choose a permission mode in Agent Template");
      return;
    }
    if (!selectedMode && !allowDefault) {
      setError("Choose a permission mode or confirm unattended access");
      return;
    }
    if (isAgentOpen && !selectedProvider) {
      setError("Please select an agent provider");
      return;
    }

    try {
      const loop = await createLoop({
        prompt: prompt.trim(),
        cwd: cwd.trim(),
        name: name.trim() || null,
        verifyChecks: verifyCheck.trim() ? [verifyCheck.trim()] : undefined,
        maxIterations: iterations,
        agentTemplate,
      });
      drafts.delete(serverId);
      router.replace(buildHostLoopDetailRoute(serverId, loop.templateID || loop.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to create loop");
    }
  }, [
    prompt,
    cwd,
    name,
    verifyCheck,
    maxIterations,
    isAgentOpen,
    allowDefault, selectedProviderEntry, selectedMode, modeOptions.length,
    selectedProvider,
    agentTemplate,
    createLoop,
    serverId,
  ]);

  return (
    <View style={styles.container}>
      <BackHeader title="New Loop" onBack={() => goBackOrReplace(buildHostLoopsRoute(serverId))} />
      <ScrollView keyboardShouldPersistTaps="handled" style={styles.scroll} contentContainerStyle={styles.content}>

        <View style={styles.field}>
          <Text style={styles.label}>Name</Text>
          <AdaptiveTextInput
            style={styles.input}
            placeholder="e.g. Fix CI"
            value={name}
            onChangeText={setName}
            placeholderTextColor={theme.colors.foregroundMuted}
          />
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>Prompt *</Text>
          <AdaptiveTextInput
            style={[styles.input, styles.textArea]}
            placeholder="e.g. Fix all test failures until CI passes"
            value={prompt}
            onChangeText={setPrompt}
            multiline
            numberOfLines={3}
            placeholderTextColor={theme.colors.foregroundMuted}
          />
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>Working Directory *</Text>
          <AdaptiveTextInput
            style={styles.input}
            placeholder="e.g. /Users/me/project"
            value={cwd}
            onChangeText={setCwd}
            placeholderTextColor={theme.colors.foregroundMuted}
          />
          <WorkspaceChoices serverId={serverId} onChoose={setCwd} />
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>Verify Check</Text>
          <AdaptiveTextInput
            style={styles.input}
            placeholder="e.g. go test ./..."
            value={verifyCheck}
            onChangeText={setVerifyCheck}
            placeholderTextColor={theme.colors.foregroundMuted}
          />
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>Max Iterations</Text>
          <AdaptiveTextInput
            style={styles.input}
            placeholder="10"
            value={maxIterations}
            onChangeText={setMaxIterations}
            keyboardType="numeric"
            placeholderTextColor={theme.colors.foregroundMuted}
          />
        </View>

        <View style={styles.section}>
          <Pressable
            style={styles.sectionHeader}
            onPress={() => setIsAgentOpen((prev) => !prev)}
          >
            <Text style={styles.sectionTitle}>Agent Template</Text>
            {isAgentOpen ? (
              <ChevronDown size={20} color={theme.colors.foregroundMuted} />
            ) : (
              <ChevronRight size={20} color={theme.colors.foregroundMuted} />
            )}
          </Pressable>
          {isAgentOpen ? (
            <View style={styles.sectionContent}>
              <Text style={styles.helperText}>
                Configure the agent that runs this loop. Without a selected
                provider, the default agent is used. Selections are preserved
                when this section is collapsed.
              </Text>

              <View style={styles.field}>
                <Text style={styles.label}>Provider *</Text>
                {isProvidersLoading ? (
                  <Text style={styles.helperText}>Loading providers...</Text>
                ) : providerOptions.length === 0 ? (
                  <Text style={styles.helperText}>No providers available</Text>
                ) : (
                  <View style={styles.providerList}>
                    {providerOptions.map((provider) => {
                      const isSelected = selectedProvider === provider.id;
                      return (
                        <Pressable
                          key={provider.id}
                          testID={`loop-provider-${provider.id}`}
                          style={[
                            styles.providerCard,
                            isSelected && styles.providerCardActive,
                            !provider.enabled && styles.providerCardDisabled,
                          ]}
                          onPress={() => {
                            setSelectedProvider(provider.id);
                            setSelectedMode(null);
                            setAllowDefault(false);
                          }}
                          disabled={!provider.enabled}
                        >
                          <Text
                            style={[
                              styles.providerName,
                              isSelected && styles.providerNameActive,
                            ]}
                            numberOfLines={1}
                          >
                            {provider.label}
                          </Text>
                          <Text style={styles.providerDesc} numberOfLines={1}>
                            {provider.status} · {provider.enabled ? "enabled" : "disabled"}
                            {provider.description ? ` · ${provider.description}` : ""}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                )}
              </View>

              {modeOptions.length > 0 ? (
                <View style={styles.field}>
                  <Text style={styles.label}>Permission Mode</Text>
                  <Text style={styles.helperText}>
                    Requests that require approval may pause an unattended run.
                    Full access may allow changes and commands without prompting.
                  </Text>
                  <View style={styles.providerList}>
                    {modeOptions.map((mode) => {
                      const isSelected = selectedMode === mode.id;
                      return (
                        <Pressable
                          key={mode.id}
                          style={[
                            styles.providerCard,
                            isSelected && styles.providerCardActive,
                          ]}
                          onPress={() => setSelectedMode(mode.id)}
                        >
                          <Text
                            style={[
                              styles.providerName,
                              isSelected && styles.providerNameActive,
                            ]}
                            numberOfLines={1}
                          >
                            {mode.label}
                          </Text>
                          {mode.description ? (
                            <Text style={styles.providerDesc} numberOfLines={1}>
                              {mode.description}
                            </Text>
                          ) : null}
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              <View style={styles.field}>
                <Text style={styles.label}>Model</Text>
                <AdaptiveTextInput
                  style={styles.input}
                  placeholder="e.g. claude-3-opus (optional)"
                  value={model}
                  onChangeText={setModel}
                  placeholderTextColor={theme.colors.foregroundMuted}
                />
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>System Prompt</Text>
                <AdaptiveTextInput
                  style={[styles.input, styles.textArea]}
                  placeholder="Optional instructions for the agent"
                  value={systemPrompt}
                  onChangeText={setSystemPrompt}
                  multiline
                  numberOfLines={3}
                  placeholderTextColor={theme.colors.foregroundMuted}
                />
              </View>
            </View>
          ) : null}
        </View>

        <View style={styles.section}>
          <Text style={styles.label}>Run summary</Text>
          <Text style={styles.helperText}>{hostLabel} · {cwd.trim() || "Choose a directory"}</Text>
          <Text style={styles.helperText}>
            {selectedProviderEntry?.label ?? selectedProvider ?? "Host default agent"} · {modeLabel ?? (modeOptions.length ? "Choose permissions" : "Unattended access")}
          </Text>
          <Text style={styles.helperText}>Up to {maxIterations || "—"} iterations · {verifyCheck.trim() || "No verification command"}</Text>
          {!modeOptions.length && (
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: allowDefault }}
              onPress={() => setAllowDefault(!allowDefault)} style={styles.providerCard}
              testID="loop-allow-default">
              <Text style={styles.providerName}>{allowDefault ? "☑" : "☐"} Allow the host to choose its most autonomous mode for this loop</Text>
            </Pressable>
          )}
          {error ? <Text accessibilityRole="alert" style={styles.errorText}>{error}</Text> : null}
        </View>
        <Button variant="ghost" disabled={isCreating} onPress={() => {
          drafts.delete(serverId);
          router.replace(buildHostLoopsRoute(serverId));
        }}>Discard and return to loops</Button>
        <Button onPress={handleSubmit} disabled={isCreating}>
          Create Loop
        </Button>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  scroll: {
    flex: 1,
  },
  content: {
    padding: theme.spacing[4],
    gap: theme.spacing[4],
  },
  field: {
    gap: theme.spacing[2],
  },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: "500",
  },
  input: {
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    padding: theme.spacing[3],
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  textArea: {
    minHeight: 80,
    textAlignVertical: "top",
  },
  errorBanner: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
    padding: theme.spacing[4],
  },
  errorText: {
    color: theme.colors.palette.red[500],
    fontSize: theme.fontSize.sm,
  },
  section: {
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: theme.spacing[4],
  },
  sectionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: "600",
  },
  sectionContent: {
    padding: theme.spacing[4],
    paddingTop: 0,
    gap: theme.spacing[4],
  },
  helperText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  providerList: {
    gap: theme.spacing[2],
  },
  providerCard: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
    padding: theme.spacing[3],
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  providerCardActive: {
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.surface3,
  },
  providerCardDisabled: {
    opacity: 0.5,
  },
  providerName: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: "500",
  },
  providerNameActive: {
    color: theme.colors.accent,
  },
  providerDesc: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
  },
}));
