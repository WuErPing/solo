import { useScreenRequest } from "@/hooks/use-screen-request";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  type TextInputInstance,
  View,
  type PressableStateCallbackType,
} from "react-native";
import { ArrowRight, Folder, X } from "lucide-react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useQuery } from "@tanstack/react-query";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { shortenPath } from "@/utils/shorten-path";
import { toErrorMessage } from "@/utils/error-messages";
import { useRecommendedProjectPaths } from "@/stores/session-store-hooks";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useOpenProject } from "@/hooks/use-open-project";
import { buildWorkingDirectorySuggestions } from "@/utils/working-directory-suggestions";
import { isNative } from "@/constants/platform";
import { useActiveServerId } from "@/hooks/use-active-server-id";
import { Button } from "@/components/ui/button";

interface PathRowProps {
  path: string;
  active: boolean;
  isTyped: boolean;
  onSelect: (path: string) => void;
}

function PathRow({ path, active, isTyped, onSelect }: PathRowProps) {
  const { theme } = useUnistyles();
  const handlePress = useCallback(() => {
    void onSelect(path);
  }, [onSelect, path]);
  const pressableStyle = useCallback(
    ({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.row,
      (Boolean(hovered) || pressed || active) && {
        backgroundColor: theme.colors.surface1,
      },
    ],
    [active, theme.colors.surface1],
  );
  const rowTextStyle = useMemo(
    () => [styles.rowText, { color: theme.colors.foreground }],
    [theme.colors.foreground],
  );
  const hintTextStyle = useMemo(
    () => [styles.rowHint, { color: theme.colors.foregroundMuted }],
    [theme.colors.foregroundMuted],
  );
  return (
    <Pressable style={pressableStyle} onPress={handlePress}>
      <View style={styles.rowContent}>
        <View style={styles.iconSlot}>
          {isTyped ? (
            <ArrowRight size={16} strokeWidth={2.2} color={theme.colors.foregroundMuted} />
          ) : (
            <Folder size={16} strokeWidth={2.2} color={theme.colors.foregroundMuted} />
          )}
        </View>
        <Text style={rowTextStyle} numberOfLines={1}>
          {isTyped ? path : shortenPath(path)}
        </Text>
        {isTyped ? <Text style={hintTextStyle}>Use this path</Text> : null}
      </View>
    </Pressable>
  );
}

export function ProjectPickerModal() {
  const { theme } = useUnistyles();
  const activeServerId = useActiveServerId();
  const serverId = useKeyboardShortcutsStore((s) => s.projectPickerServerId) ?? activeServerId;

  const open = useKeyboardShortcutsStore((s) => s.projectPickerOpen);
  const setOpen = useKeyboardShortcutsStore((s) => s.setProjectPickerOpen);

  const client = useHostRuntimeClient(serverId ?? "");
  const isConnected = useHostRuntimeIsConnected(serverId ?? "");
  const recommendedPaths = useRecommendedProjectPaths(serverId);

  const inputRef = useRef<TextInputInstance>(null);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const openProject = useOpenProject(serverId);
  const { begin, cancel } = useScreenRequest(open, serverId);
  const [search, setSearch] = useState("");
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => setSearch(query), 160);
    return () => clearTimeout(timer);
  }, [open, query]);

  const directorySuggestionsQuery = useQuery({
    queryKey: ["project-picker-directory-suggestions", serverId, search],
    queryFn: async () => {
      if (!client) return [];
      const result = await client.getDirectorySuggestions({
        query: search,
        includeDirectories: true,
        includeFiles: false,
        limit: 30,
      });
      return (
        result.entries?.flatMap((entry) => (entry.kind === "directory" ? [entry.path] : [])) ?? []
      );
    },
    enabled: Boolean(client) && isConnected && open && !!search.trim() && query === search,
    staleTime: 15_000,
    retry: false,
  });

  const options = useMemo(
    () =>
      buildWorkingDirectorySuggestions({
        recommendedPaths,
        serverPaths: query === search ? directorySuggestionsQuery.data ?? [] : [],
        query,
      }),
    [query, search, directorySuggestionsQuery.data, recommendedPaths],
  );

  const trimmedQuery = query.trim();

  const handleClose = useCallback(() => {
    cancel();
    setOpen(false);
  }, [cancel, setOpen]);

  const handleSelectPath = useCallback(
    async (path: string) => {
      const trimmed = path.trim();
      if (!trimmed || !client || !serverId) return;

      const request = begin();
      if (!request) return;
      setIsSubmitting(true);
      setErrorMessage(null);
      try {
        const didOpenProject = await openProject(trimmed, request.signal);
        if (request.signal.aborted) return;
        if (didOpenProject) {
          setOpen(false);
        } else {
          setErrorMessage(`Couldn't open ${trimmed}. Check the path and try again.`);
        }
      } catch (error) {
        if (!request.signal.aborted) setErrorMessage(toErrorMessage(error));
      } finally {
        request.finish();
        if (!request.signal.aborted) setIsSubmitting(false);
      }
    },
    [begin, client, openProject, serverId, setOpen],
  );

  const handleSubmitCustom = useCallback(() => {
    if (!trimmedQuery) return;
    void handleSelectPath(trimmedQuery);
  }, [handleSelectPath, trimmedQuery]);

  const handleChangeQuery = useCallback((text: string) => {
    setQuery(text);
    setActiveIndex(0);
    setErrorMessage(null);
  }, []);

  // Reset state when opening/closing
  useEffect(() => {
    if (open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- initialization: reset form state when modal opens
      setQuery("");
      setSearch("");
      setIsSubmitting(false);
      setActiveIndex(0);
      setErrorMessage(null);
      const id = setTimeout(() => inputRef.current?.focus(), 0);
      return () => clearTimeout(id);
    }
  }, [open, serverId]);

  // Clamp active index
  useEffect(() => {
    if (!open) return;
    if (activeIndex >= options.length) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- bounds clamp after options list changes
      setActiveIndex(options.length > 0 ? options.length - 1 : 0);
    }
  }, [activeIndex, options.length, open]);

  // Keyboard navigation
  useEffect(() => {
    if (!open || isNative) return;

    function handler(event: KeyboardEvent) {
      const key = event.key;
      if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Enter" && key !== "Escape") return;

      if (key === "Escape") {
        event.preventDefault();
        handleClose();
        return;
      }

      if (key === "Enter") {
        event.preventDefault();
        if (options.length > 0 && activeIndex < options.length) {
          void handleSelectPath(options[activeIndex]!);
        } else if (trimmedQuery) {
          handleSubmitCustom();
        }
        return;
      }

      if (key === "ArrowDown" || key === "ArrowUp") {
        if (options.length === 0) return;
        event.preventDefault();
        setActiveIndex((current) => {
          const delta = key === "ArrowDown" ? 1 : -1;
          const next = current + delta;
          if (next < 0) return options.length - 1;
          if (next >= options.length) return 0;
          return next;
        });
      }
    }

    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [activeIndex, handleSelectPath, handleSubmitCustom, open, options, trimmedQuery, handleClose]);

  const panelStyle = useMemo(
    () => [
      styles.panel,
      {
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
      },
    ],
    [theme.colors.border, theme.colors.surface0],
  );
  const headerStyle = useMemo(
    () => [styles.header, { borderBottomColor: theme.colors.border }],
    [theme.colors.border],
  );
  const inputStyle = useMemo(
    () => [styles.input, { color: theme.colors.foreground }],
    [theme.colors.foreground],
  );
  const emptyTextStyle = useMemo(
    () => [styles.emptyText, { color: theme.colors.foregroundMuted }],
    [theme.colors.foregroundMuted],
  );
  const footerStyle = useMemo(
    () => [styles.footer, { borderTopColor: theme.colors.border }],
    [theme.colors.border],
  );
  const errorTextStyle = useMemo(
    () => [styles.errorText, { color: theme.colors.destructive }],
    [theme.colors.destructive],
  );

  if (!serverId) return null;

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={handleClose}>
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <Pressable style={styles.backdrop} onPress={handleClose} />

        <View style={panelStyle}>
          <View style={headerStyle}>
            <TextInput
              ref={inputRef}
              value={query}
              onChangeText={handleChangeQuery}
              onSubmitEditing={handleSubmitCustom}
              returnKeyType="go"
              placeholder="~/code/project or /absolute/path"
              placeholderTextColor={theme.colors.foregroundMuted}
              style={inputStyle}
              testID="project-picker-input"
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              editable={!isSubmitting}
            />
            <Pressable
              onPress={handleClose}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Close"
              testID="project-picker-close"
              style={styles.closeButton}
            >
              <X size={18} strokeWidth={2.2} color={theme.colors.foregroundMuted} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.results}
            contentContainerStyle={styles.resultsContent}
            keyboardShouldPersistTaps="always"
            showsVerticalScrollIndicator={false}
          >
            {options.length === 0 ? <Text style={emptyTextStyle}>Enter a path on this host. ~ opens its home directory.</Text> : null}
            {options.map((path, index) => (
              <PathRow
                key={path}
                path={path}
                active={index === activeIndex}
                isTyped={index === 0 && path === trimmedQuery}
                onSelect={handleSelectPath}
              />
            ))}
          </ScrollView>

          {errorMessage ? (
            <Text style={errorTextStyle} testID="project-picker-error">
              {errorMessage}
            </Text>
          ) : null}

          <View style={footerStyle}>
            <Button
              variant="default"
              size="lg"
              style={styles.submitButton}
              loading={isSubmitting}
              disabled={!trimmedQuery}
              onPress={handleSubmitCustom}
              testID="project-picker-submit"
            >
              Open project
            </Button>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create((theme) => ({
  overlay: {
    flex: 1,
    justifyContent: "flex-start",
    alignItems: "center",
    paddingTop: theme.spacing[12],
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
  },
  panel: {
    width: 640,
    maxWidth: "92%",
    maxHeight: "80%",
    borderWidth: 1,
    borderRadius: theme.borderRadius.lg,
    overflow: "hidden",
    ...theme.shadow.lg,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    borderBottomWidth: 1,
  },
  input: {
    flex: 1,
    fontSize: theme.fontSize.lg,
    paddingVertical: theme.spacing[1],
    outlineStyle: "none",
  } as object,
  closeButton: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  results: {
    flexGrow: 0,
    // The footer must stay inside the panel: let the list give up height instead
    // of being pushed out by `maxHeight` + `overflow: hidden`.
    flexShrink: 1,
  },
  resultsContent: {
    paddingVertical: theme.spacing[2],
  },
  row: {
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
  },
  rowContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  iconSlot: {
    width: 16,
    height: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  rowText: {
    fontSize: theme.fontSize.base,
    fontWeight: "400",
    lineHeight: 20,
    flexShrink: 1,
  },
  rowHint: {
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  emptyText: {
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[4],
    fontSize: theme.fontSize.base,
  },
  errorText: {
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[3],
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  footer: {
    borderTopWidth: 1,
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[3],
    paddingBottom: theme.spacing[4],
  },
  submitButton: {
    width: "100%",
  },
}));
