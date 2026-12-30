import {
  View,
  type ViewInstance,
  Pressable,
  Text,
  ActivityIndicator,
  Alert,
  Image,
  StyleSheet as RNStyleSheet,
} from "react-native";
import { useState, useEffect, useRef, useCallback, useMemo, memo, type ReactElement } from "react";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useIsCompactFormFactor , FOOTER_HEIGHT, MAX_CONTENT_WIDTH } from "@/constants/layout";
import { useShallow } from "zustand/shallow";
import {
  ArrowUp,
  Square,
  Pencil,
  CircleDot,
  GitPullRequest,
  Code,
  Paperclip,
} from "lucide-react-native";
import Animated from "react-native-reanimated";
import { useQuery } from "@tanstack/react-query";
import { generateMessageId } from "@/types/stream";
import {
  AgentStatusBar,
  DraftAgentStatusBar,
  type DraftAgentStatusBarProps,
} from "./agent-status-bar";
import { useImageAttachmentPicker } from "@/hooks/use-image-attachment-picker";
import type { PickedImageAttachmentInput } from "@/hooks/image-attachment-picker";
import { useSessionStore } from "@/stores/session-store";
import {
  MessageInput,
  type MessagePayload,
  type ImageAttachment,
  type MessageInputRef,
  type AttachmentMenuItem,
} from "./message-input";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import type { DraftCommandConfig } from "@/hooks/use-agent-commands-query";
import { createSendAgentMessage } from "@/contexts/agent-operations";
import { focusWithRetries } from "@/utils/web-focus";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Shortcut } from "@/components/ui/shortcut";
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import { Autocomplete } from "@/components/ui/autocomplete";
import { useAgentAutocomplete } from "@/hooks/use-agent-autocomplete";
import { availabilityLabel } from "@/runtime/host-recovery";
import {
  useHostRuntimeClient,
  useHostAvailability,
  getHostRuntimeStore,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import {
  deleteAttachments,
  persistAttachmentFromBlob,
  persistAttachmentFromFileUri,
} from "@/attachments/service";
import { resolveStatusControlMode } from "@/components/composer.status-controls";
import { markScrollInvestigationRender } from "@/utils/scroll-jank";
import { useKeyboardShiftStyle } from "@/hooks/use-keyboard-shift-style";
import { useKeyboardActionHandler } from "@/hooks/use-keyboard-action-handler";
import type { KeyboardActionDefinition } from "@/keyboard/keyboard-action-dispatcher";
import type { MessageInputKeyboardActionKind } from "@/keyboard/actions";
import { submitAgentInput } from "@/components/agent-input-submit";
import { useAppSettings } from "@/hooks/use-settings";
import { isWeb, isNative } from "@/constants/platform";
import type { GitHubSearchItem } from "@server/shared/messages";
import type { AttachmentMetadata, ComposerAttachment } from "@/attachments/types";
import { useAttachmentPreviewUrl } from "@/attachments/use-attachment-preview-url";
import { Combobox, ComboboxItem, type ComboboxOption } from "@/components/ui/combobox";
import { checkReceipt, deliverMessage, isDelivering, pauseQueuedMessages } from "@/contexts/agent-outbox";
import { AttachmentPill } from "@/components/attachment-pill";
import { AttachmentLightbox } from "@/components/attachment-lightbox";
import { openExternalUrl } from "@/utils/open-external-url";

import type { QueuedMessage } from "@/stores/session-store";

type AttachmentListUpdater =
  | ComposerAttachment[]
  | ((prev: ComposerAttachment[]) => ComposerAttachment[]);

function noop() {}

function resolveComposerButtonIconSize(): number {
  return isWeb ? ICON_SIZE.md : ICON_SIZE.lg;
}

function resolveIsComposerLocked(
  submitBehavior: "clear" | "preserve-and-lock",
  isSubmitLoading: boolean,
): boolean {
  return submitBehavior === "preserve-and-lock" && isSubmitLoading;
}

function resolveKeyboardPriority(isMessageInputFocused: boolean): number {
  return isMessageInputFocused ? 200 : 100;
}

function resolveIsDesktopWebBreakpoint(isMobile: boolean): boolean {
  return isWeb && !isMobile;
}

function resolveMessagePlaceholder(isDesktopWebBreakpoint: boolean): string {
  return isDesktopWebBreakpoint ? DESKTOP_MESSAGE_PLACEHOLDER : MOBILE_MESSAGE_PLACEHOLDER;
}

async function pickAndPersistImages(
  pickImages: () => Promise<PickedImageAttachmentInput[] | null>,
): Promise<ImageAttachment[]> {
  const result = await pickImages();
  if (!result?.length) return [];
  return await Promise.all(
    result.map(async (pickedImage) => {
      if (pickedImage.source.kind === "blob") {
        return await persistAttachmentFromBlob({
          blob: pickedImage.source.blob,
          mimeType: pickedImage.mimeType || "image/jpeg",
          fileName: pickedImage.fileName ?? null,
        });
      }
      return await persistAttachmentFromFileUri({
        uri: pickedImage.source.uri,
        mimeType: pickedImage.mimeType || "image/jpeg",
        fileName: pickedImage.fileName ?? null,
      });
    }),
  );
}

function removeAttachmentAtIndex(prev: ComposerAttachment[], index: number): ComposerAttachment[] {
  const removed = prev[index];
  if (removed?.kind === "image") {
    void deleteAttachments([removed.metadata]);
  }
  return prev.filter((_, i) => i !== index);
}

function buildCancelButtonStyle(isConnected: boolean, isCancellingAgent: boolean): object[] {
  const disabled =
    !isConnected || isCancellingAgent ? (styles.buttonDisabled as object) : undefined;
  return [styles.cancelButton as object, disabled].filter((value): value is object =>
    Boolean(value),
  );
}

function runningLabel(age: number) {
  if (age >= 60) return `Running · No activity for ${Math.floor(age / 60)} min`;
  if (age >= 10) return `Running · Last activity ${age}s ago`;
  return "Online · Running";
}

function AgentError({ message }: { message?: string | null }) {
  return (
    <View style={styles.progressRow}>
      <Text numberOfLines={3} style={[styles.progressText, styles.progressError]}>
        {message || "Agent stopped with an error"}
      </Text>
      {message ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Show full error"
          hitSlop={6}
          onPress={() => isWeb ? window.alert(message) : Alert.alert("Agent error", message)}
        >
          <Text style={styles.errorDetails}>Details</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function AgentProgress({ serverId, agentId, connected, stopping, showStop, onStop, hidden }: {
  hidden: boolean;
  serverId: string;
  agentId: string;
  connected: boolean;
  stopping: boolean;
  showStop: boolean;
  onStop: () => void;
}) {
  const status = useSessionStore((state) => state.sessions[serverId]?.agents.get(agentId)?.status);
  const pending = useSessionStore((state) => state.sessions[serverId]?.agents.get(agentId)?.pendingPermissions?.length);
  const lastError = useSessionStore((state) => state.sessions[serverId]?.agents.get(agentId)?.lastError);
  const availability = useHostAvailability(serverId);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (hidden || !connected || status !== "running") return;
    const timer = setInterval(() => setNow(Date.now()), 10000);
    return () => clearInterval(timer);
  }, [connected, status, hidden]);
  if (hidden) return null;
  const store = useSessionStore.getState();
  const agent = store.sessions[serverId]?.agents.get(agentId);
  const last = store.agentLastActivity?.get(agentId) ?? agent?.lastActivityAt;
  const age = last ? Math.max(0, Math.floor((now - last.getTime()) / 1000)) : 0;
  let label = "Online · Ready";
  if (!connected) label = availabilityLabel[availability];
  else if (stopping) label = "Stopping…";
  else if (pending) label = "Waiting for approval";
  else if (status === "error") return <AgentError message={lastError} />;
  else if (status === "closed") label = "Session closed · Send to resume";
  else if (status === "initializing") label = "Starting agent…";
  else if (status === "running") label = runningLabel(age);
  return (
    <View style={styles.progressRow}>
      <Text numberOfLines={1} style={styles.progressText} accessibilityLabel={label}>{label}</Text>
      {availability === "offline" && (
        <Pressable accessibilityRole="button" onPress={() => void getHostRuntimeStore().retryConnection(serverId)} hitSlop={6}>
          <Text style={styles.stopLabel}>Retry</Text>
        </Pressable>
      )}
      {connected && status === "running" && showStop && !stopping ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Stop current turn" hitSlop={6} onPress={onStop}>
          <Text style={styles.stopLabel}>Stop</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function buildAgentStateSelector(serverId: string, agentId: string) {
  return (state: ReturnType<typeof useSessionStore.getState>) => {
    const agent = state.sessions[serverId]?.agents?.get(agentId) ?? null;
    return {
      status: agent?.status ?? null,
    };
  };
}

interface BuildGithubSearchQueryOptionsArgs {
  serverId: string;
  cwd: string;
  githubSearchQueryTrimmed: string;
  isGithubPickerOpen: boolean;
  isConnected: boolean;
  client: ReturnType<typeof useHostRuntimeClient>;
}

function buildGithubSearchQueryOptions(args: BuildGithubSearchQueryOptionsArgs) {
  const { serverId, cwd, githubSearchQueryTrimmed, isGithubPickerOpen, isConnected, client } = args;
  const hasClient = Boolean(client);
  const cwdIsSet = cwd.trim().length > 0;
  const enabled = isGithubPickerOpen && isConnected && hasClient && cwdIsSet;
  return {
    queryKey: ["composer-github-search", serverId, cwd, githubSearchQueryTrimmed],
    queryFn: async () => {
      if (!client) throw new Error("Host is not connected");
      return client.searchGitHub({ cwd, query: githubSearchQueryTrimmed, limit: 20 });
    },
    enabled,
    staleTime: 30_000,
  };
}

interface RenderLeftContentArgs {
  statusControls: DraftAgentStatusBarProps | undefined;
  agentId: string;
  serverId: string;
  focusInput: () => void;
}

function renderLeftContent(args: RenderLeftContentArgs): ReactElement {
  const { statusControls, agentId, serverId, focusInput } = args;
  if (resolveStatusControlMode(statusControls) === "draft" && statusControls) {
    return <DraftAgentStatusBar {...statusControls} />;
  }
  return <AgentStatusBar agentId={agentId} serverId={serverId} onDropdownClose={focusInput} />;
}

function findGithubItemByOption(
  items: readonly GitHubSearchItem[],
  optionId: string,
): GitHubSearchItem | undefined {
  return items.find((candidate) => `${candidate.kind}:${candidate.number}` === optionId);
}

function isAttachmentSelectedForGithubItem(
  attachments: readonly ComposerAttachment[],
  item: GitHubSearchItem,
): boolean {
  return attachments.some(
    (attachment) =>
      attachment.kind !== "image" &&
      attachment.item.kind === item.kind &&
      attachment.item.number === item.number,
  );
}

function buildGithubAttachment(item: GitHubSearchItem): ComposerAttachment {
  return item.kind === "pr" ? { kind: "github_pr", item } : { kind: "github_issue", item };
}

function toggleGithubAttachment(
  current: ComposerAttachment[],
  item: GitHubSearchItem,
): ComposerAttachment[] {
  const matches = (attachment: ComposerAttachment) =>
    attachment.kind !== "image" &&
    attachment.item.kind === item.kind &&
    attachment.item.number === item.number;
  if (current.some(matches)) {
    return current.filter((attachment) => !matches(attachment));
  }
  return [...current, buildGithubAttachment(item)];
}

interface RenderAttachmentPreviewListArgs {
  selectedAttachments: ComposerAttachment[];
  isComposerLocked: boolean;
  handleOpenAttachment: (attachment: ComposerAttachment) => void;
  handleRemoveAttachment: (index: number) => void;
}

function renderAttachmentPreviewList(args: RenderAttachmentPreviewListArgs): ReactElement | null {
  const { selectedAttachments, isComposerLocked, handleOpenAttachment, handleRemoveAttachment } =
    args;
  if (selectedAttachments.length === 0) return null;
  return (
    <View style={styles.attachmentPreviewContainer} testID="composer-attachment-pills">
      {selectedAttachments.map((attachment, index) =>
        renderComposerAttachmentPill({
          attachment,
          index,
          disabled: isComposerLocked,
          onOpen: handleOpenAttachment,
          onRemove: handleRemoveAttachment,
        }),
      )}
    </View>
  );
}

interface RenderQueueListArgs {
  queuedMessages: readonly QueuedMessage[];
  handleEditQueuedMessage: (id: string) => void;
  handleSendQueuedNow: (id: string) => Promise<void>;
}

function renderQueueList(args: RenderQueueListArgs): ReactElement | null {
  const { queuedMessages, handleEditQueuedMessage, handleSendQueuedNow } = args;
  if (queuedMessages.length === 0) return null;
  return (
    <View style={styles.queueContainer}>
      {queuedMessages.map((item) => (
        <QueuedMessageRow
          key={item.id}
          item={item}
          onEdit={handleEditQueuedMessage}
          onSendNow={handleSendQueuedNow}
        />
      ))}
    </View>
  );
}

function renderAutocompletePopover(
  autocomplete: ReturnType<typeof useAgentAutocomplete>,
): ReactElement | null {
  if (!autocomplete.isVisible) return null;
  return (
    <View style={styles.autocompletePopover} pointerEvents="box-none">
      <Autocomplete
        options={autocomplete.options}
        selectedIndex={autocomplete.selectedIndex}
        isLoading={autocomplete.isLoading}
        errorMessage={autocomplete.errorMessage}
        loadingText={autocomplete.loadingText}
        emptyText={autocomplete.emptyText}
        onSelect={autocomplete.onSelectOption}
      />
    </View>
  );
}

interface RenderComposerAttachmentPillArgs {
  attachment: ComposerAttachment;
  index: number;
  disabled: boolean;
  onOpen: (attachment: ComposerAttachment) => void;
  onRemove: (index: number) => void;
}

function renderComposerAttachmentPill(args: RenderComposerAttachmentPillArgs): ReactElement {
  const { attachment, index, disabled, onOpen, onRemove } = args;
  if (attachment.kind === "image") {
    return (
      <ImageAttachmentPill
        key={attachment.metadata.id}
        attachment={attachment}
        index={index}
        disabled={disabled}
        onOpen={onOpen}
        onRemove={onRemove}
      />
    );
  }
  return (
    <GithubAttachmentPill
      key={`${attachment.item.kind}:${attachment.item.number}`}
      attachment={attachment}
      index={index}
      disabled={disabled}
      onOpen={onOpen}
      onRemove={onRemove}
    />
  );
}

function openComposerAttachment(
  attachment: ComposerAttachment,
  setLightboxMetadata: (metadata: AttachmentMetadata) => void,
): void {
  if (attachment.kind === "image") {
    setLightboxMetadata(attachment.metadata);
    return;
  }
  void openExternalUrl(attachment.item.url);
}

interface CancelRunningAgentArgs {
  isAgentRunning: boolean;
  isCancellingAgent: boolean;
  isConnected: boolean;
  client: ReturnType<typeof useHostRuntimeClient>;
  agentIdRef: { current: string };
  setIsCancellingAgent: (value: boolean) => void;
  setSendError: (value: string | null) => void;
  serverId: string;
  messageInputRef: { current: MessageInputRef | null };
}

function cancelRunningAgent(args: CancelRunningAgentArgs): void {
  const {
    isAgentRunning,
    isCancellingAgent,
    isConnected,
    client,
    agentIdRef,
    setIsCancellingAgent,
    messageInputRef,
  } = args;
  if (!isAgentRunning || isCancellingAgent) return;
  if (!isConnected || !client) return;
  setIsCancellingAgent(true);
  const agentId = agentIdRef.current;
  args.setSendError(null);
  // Stopping a turn must not start the next queued prompt.
  pauseQueuedMessages(args.serverId, agentId, true);
  void client.cancelAgent(agentId).catch((error) => {
    if (agentIdRef.current !== agentId) return;
    setIsCancellingAgent(false);
    args.setSendError(error instanceof Error ? error.message : "Could not stop the agent");
  });
  messageInputRef.current?.focus();
}

function focusMessageInputWithPlatformStrategy(messageInputRef: {
  current: MessageInputRef | null;
}): void {
  if (isNative) {
    messageInputRef.current?.focus();
    return;
  }
  focusWithRetries({
    focus: () => messageInputRef.current?.focus(),
    isFocused: () => {
      const el = messageInputRef.current?.getNativeElement?.() ?? null;
      const active = typeof document !== "undefined" ? document.activeElement : null;
      return Boolean(el) && active === el;
    },
  });
}

interface DispatchComposerKeyboardActionArgs {
  action: KeyboardActionDefinition;
  isPaneFocused: boolean;
  messageInputRef: { current: MessageInputRef | null };
  isAgentRunning: boolean;
  isCancellingAgent: boolean;
  isConnected: boolean;
  handleCancelAgent: () => void;
  focusMessageInputForKeyboardAction: () => void;
}

function dispatchComposerKeyboardAction(args: DispatchComposerKeyboardActionArgs): boolean {
  const {
    action,
    isPaneFocused,
    messageInputRef,
    isAgentRunning,
    isCancellingAgent,
    isConnected,
    handleCancelAgent,
    focusMessageInputForKeyboardAction,
  } = args;
  if (!isPaneFocused) return false;

  if (action.id === "agent.interrupt") {
    if (!isAgentRunning || isCancellingAgent || !isConnected) return false;
    handleCancelAgent();
    return true;
  }

  if (action.id === "message-input.focus") {
    focusMessageInputForKeyboardAction();
    return true;
  }

  const passthroughAction = resolveMessageInputPassthroughAction(action.id);
  if (!passthroughAction) return false;
  const result = messageInputRef.current?.runKeyboardAction(passthroughAction);
  if (passthroughAction === "send") {
    return result ?? false;
  }
  return true;
}

function resolveMessageInputPassthroughAction(
  actionId: string,
): MessageInputKeyboardActionKind | null {
  switch (actionId) {
    case "message-input.send":
      return "send";
    default:
      return null;
  }
}

interface QueuedMessageRowProps {
  item: QueuedMessage;
  onEdit: (id: string) => void;
  onSendNow: (id: string) => void;
}

const queueLabels = { stopping: "Waiting for stop…", sending: "Sending…", failed: "Not sent", unknown: "Unconfirmed", paused: "Paused" };

function QueuedMessageRow({ item, onEdit, onSendNow }: QueuedMessageRowProps) {
  const handleEdit = useCallback(() => {
    onEdit(item.id);
  }, [onEdit, item.id]);
  const handleSendNow = useCallback(() => {
    onSendNow(item.id);
  }, [onSendNow, item.id]);
  return (
    <View style={styles.queueItem}>
      <Text style={styles.queueText} numberOfLines={2} ellipsizeMode="tail">
        {item.status ? queueLabels[item.status] : "Queued"} · {item.text || "Attachment"}
      </Text>
      {!isDelivering(item) && <View style={styles.queueActions}>
        {item.status !== "unknown" ? <Pressable accessibilityLabel="Edit queued message" onPress={handleEdit} style={styles.queueActionButton}>
          <ThemedPencil size={ICON_SIZE.sm} uniProps={iconForegroundMapping} />
        </Pressable> : (
          <Pressable accessibilityLabel="Remove after checking conversation" onPress={handleEdit} style={styles.queueTextAction}>
            <Text style={styles.queueActionLabel}>Remove</Text>
          </Pressable>
        )}
        {item.status === "unknown" ? (
          <Pressable onPress={handleSendNow} style={styles.queueTextAction}>
            <Text style={styles.queueActionLabel}>Check</Text>
          </Pressable>
        ) : (
          <Pressable accessibilityLabel="Send queued message" onPress={handleSendNow} style={QUEUE_SEND_BUTTON_STYLE}>
            <ArrowUp size={ICON_SIZE.sm} color="white" />
          </Pressable>
        )}
      </View>}
    </View>
  );
}

function ImageAttachmentThumbnail({ image }: { image: ImageAttachment }) {
  const uri = useAttachmentPreviewUrl(image);
  const source = useMemo(() => ({ uri: uri ?? "" }), [uri]);
  if (!uri) {
    return <View style={styles.imageThumbnailPlaceholder} />;
  }
  return <Image source={source} style={styles.imageThumbnail} />;
}

interface ImageAttachmentPillProps {
  attachment: Extract<ComposerAttachment, { kind: "image" }>;
  index: number;
  disabled: boolean;
  onOpen: (attachment: ComposerAttachment) => void;
  onRemove: (index: number) => void;
}

function ImageAttachmentPill({
  attachment,
  index,
  disabled,
  onOpen,
  onRemove,
}: ImageAttachmentPillProps) {
  const handleOpen = useCallback(() => {
    onOpen(attachment);
  }, [onOpen, attachment]);
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [onRemove, index]);
  return (
    <AttachmentPill
      testID="composer-image-attachment-pill"
      onOpen={handleOpen}
      onRemove={handleRemove}
      openAccessibilityLabel="Open image attachment"
      removeAccessibilityLabel="Remove image attachment"
      disabled={disabled}
    >
      <ImageAttachmentThumbnail image={attachment.metadata} />
    </AttachmentPill>
  );
}

interface GithubAttachmentPillProps {
  attachment: Exclude<ComposerAttachment, { kind: "image" }>;
  index: number;
  disabled: boolean;
  onOpen: (attachment: ComposerAttachment) => void;
  onRemove: (index: number) => void;
}

function GithubAttachmentPill({
  attachment,
  index,
  disabled,
  onOpen,
  onRemove,
}: GithubAttachmentPillProps) {
  const item = attachment.item;
  const kindLabel = item.kind === "pr" ? "PR" : "issue";
  const handleOpen = useCallback(() => {
    onOpen(attachment);
  }, [onOpen, attachment]);
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [onRemove, index]);
  return (
    <AttachmentPill
      testID="composer-github-attachment-pill"
      onOpen={handleOpen}
      onRemove={handleRemove}
      openAccessibilityLabel={`Open ${kindLabel} #${item.number}`}
      removeAccessibilityLabel={`Remove ${kindLabel} #${item.number}`}
      disabled={disabled}
    >
      <View style={styles.githubPillBody}>
        <View style={styles.githubPillIcon}>
          {item.kind === "pr" ? (
            <ThemedGitPullRequest size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
          ) : (
            <ThemedCircleDot size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
          )}
        </View>
        <Text style={styles.githubPillText} numberOfLines={1}>
          #{item.number} {item.title}
        </Text>
      </View>
    </AttachmentPill>
  );
}

interface GithubPickerOptionProps {
  label: string;
  testID: string;
  active: boolean;
  selected: boolean;
  item: GitHubSearchItem;
  onToggle: (item: GitHubSearchItem) => void;
}

function GithubPickerOption({
  label,
  testID,
  active,
  selected,
  item,
  onToggle,
}: GithubPickerOptionProps) {
  const handlePress = useCallback(() => {
    onToggle(item);
  }, [onToggle, item]);
  const leadingSlot = useMemo(
    () =>
      item.kind === "pr" ? (
        <ThemedGitPullRequest size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
      ) : (
        <ThemedCircleDot size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
      ),
    [item.kind],
  );
  return (
    <ComboboxItem
      testID={testID}
      label={label}
      selected={selected}
      active={active}
      onPress={handlePress}
      leadingSlot={leadingSlot}
    />
  );
}

interface ComposerProps {
  agentId: string;
  serverId: string;
  isPaneFocused: boolean;
  onSubmitMessage?: (payload: MessagePayload) => Promise<void>;
  /** When true, the submit button is enabled even without text or images (e.g. external attachment selected). */
  hasExternalContent?: boolean;
  /** When true, the composer can submit even with no text or attachments. */
  allowEmptySubmit?: boolean;
  /** Optional accessibility label for the primary submit button. */
  submitButtonAccessibilityLabel?: string;
  submitIcon?: "arrow" | "return";
  /** Externally controlled loading state. When true, disables the submit button. */
  isSubmitLoading?: boolean;
  submitBehavior?: "clear" | "preserve-and-lock";
  /** When true, blurs the input immediately when submitting. */
  blurOnSubmit?: boolean;
  value: string;
  onChangeText: (text: string) => void;
  attachments: ComposerAttachment[];
  onChangeAttachments: (updater: AttachmentListUpdater) => void;
  cwd: string;
  clearDraft: (lifecycle: "sent" | "abandoned") => void;
  /** When true, auto-focuses the text input on web. */
  autoFocus?: boolean;
  /** Callback to expose the addImages function to parent components */
  onAddImages?: (addImages: (images: ImageAttachment[]) => void) => void;
  /** Callback to expose a focus function to parent components (desktop only). */
  onFocusInput?: (focus: () => void) => void;
  /** Optional draft context for listing commands before an agent exists. */
  commandDraftConfig?: DraftCommandConfig;
  /** Called when a message is about to be sent (any path: keyboard, queued). */
  onMessageSent?: () => void;
  onComposerHeightChange?: (height: number) => void;
  onAttentionInputFocus?: () => void;
  onAttentionPromptSend?: () => void;
  /** Controlled status controls rendered in input area (draft flows). */
  statusControls?: DraftAgentStatusBarProps;
  /** Extra styles merged onto the message input wrapper (e.g. elevated background). */
  inputWrapperStyle?: import("react-native").ViewStyle;
}

const EMPTY_ARRAY: readonly QueuedMessage[] = [];
const DESKTOP_MESSAGE_PLACEHOLDER = "Message the agent, tag @files, or use /commands and /skills";
const MOBILE_MESSAGE_PLACEHOLDER = "Message, @files, /commands";
const StableMessageInput = memo(MessageInput);

interface ComposerCancelButtonProps {
  buttonIconSize: number;
  cancelButtonStyle: (object | undefined)[];
  handleCancelAgent: () => void;
  isConnected: boolean;
  isCancellingAgent: boolean;
  agentInterruptKeys: ReturnType<typeof useShortcutKeys>;
}

function ComposerCancelButton({
  buttonIconSize,
  cancelButtonStyle,
  handleCancelAgent,
  isConnected,
  isCancellingAgent,
  agentInterruptKeys,
}: ComposerCancelButtonProps) {
  const accessibilityLabel = isCancellingAgent ? "Canceling agent" : "Stop agent";
  const icon = isCancellingAgent ? (
    <ActivityIndicator size="small" color="white" />
  ) : (
    <Square size={buttonIconSize} color="white" fill="white" />
  );
  const shortcutNode = agentInterruptKeys ? (
    <Shortcut chord={agentInterruptKeys} style={styles.tooltipShortcut} />
  ) : null;
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        onPress={handleCancelAgent}
        disabled={!isConnected || isCancellingAgent}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="button"
        style={cancelButtonStyle}
      >
        {icon}
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <View style={styles.tooltipRow}>
          <Text style={styles.tooltipText}>Interrupt</Text>
          {shortcutNode}
        </View>
      </TooltipContent>
    </Tooltip>
  );
}

interface ComposerCancelButtonSlotProps extends ComposerCancelButtonProps {
  isAgentRunning: boolean;
  hasSendableContent: boolean;
  isProcessing: boolean;
}

function ComposerCancelButtonSlot({
  isAgentRunning,
  hasSendableContent,
  isProcessing,
  ...rest
}: ComposerCancelButtonSlotProps) {
  if (!isAgentRunning || hasSendableContent || isProcessing) return null;
  return <ComposerCancelButton {...rest} />;
}

export function Composer({
  agentId,
  serverId,
  isPaneFocused,
  onSubmitMessage,
  hasExternalContent = false,
  allowEmptySubmit = false,
  submitButtonAccessibilityLabel,
  submitIcon = "arrow",
  isSubmitLoading = false,
  submitBehavior = "clear",
  blurOnSubmit = false,
  value,
  onChangeText,
  attachments,
  onChangeAttachments,
  cwd,
  clearDraft,
  autoFocus = false,
  onAddImages,
  onFocusInput,
  commandDraftConfig,
  onMessageSent,
  onComposerHeightChange,
  onAttentionInputFocus,
  onAttentionPromptSend,
  statusControls,
  inputWrapperStyle,
}: ComposerProps) {
  markScrollInvestigationRender(`Composer:${serverId}:${agentId}`);
  const buttonIconSize = resolveComposerButtonIconSize();
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const agentInterruptKeys = useShortcutKeys("agent-interrupt");

  const { settings: appSettings } = useAppSettings();

  const agentState = useSessionStore(useShallow(buildAgentStateSelector(serverId, agentId)));

  const queuedMessagesRaw = useSessionStore((state) =>
    state.sessions[serverId]?.queuedMessages?.get(agentId),
  );
  const queuedMessages = queuedMessagesRaw ?? EMPTY_ARRAY;

  const setQueuedMessages = useSessionStore((state) => state.setQueuedMessages);
  const setAgentStreamTail = useSessionStore((state) => state.setAgentStreamTail);
  const setAgentStreamHead = useSessionStore((state) => state.setAgentStreamHead);

  const isMobile = useIsCompactFormFactor();
  const isDesktopWebBreakpoint = resolveIsDesktopWebBreakpoint(isMobile);
  const messagePlaceholder = resolveMessagePlaceholder(isDesktopWebBreakpoint);
  const userInput = value;
  const setUserInput = onChangeText;
  const selectedAttachments = attachments;
  const setSelectedAttachments = onChangeAttachments;
  const [cursorIndex, setCursorIndex] = useState(0);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isCancellingAgent, setIsCancellingAgent] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [isMessageInputFocused, setIsMessageInputFocused] = useState(false);
  const [isGithubPickerOpen, setIsGithubPickerOpen] = useState(false);
  const [githubSearchQuery, setGithubSearchQuery] = useState("");
  const [lightboxMetadata, setLightboxMetadata] = useState<AttachmentMetadata | null>(null);
  const attachButtonRef = useRef<ViewInstance | null>(null);
  const messageInputRef = useRef<MessageInputRef>(null);
  const isComposerLocked = resolveIsComposerLocked(submitBehavior, isSubmitLoading);
  const [keyboardHandlerId] = useState(
    () => `message-input:${serverId}:${agentId}:${Math.random().toString(36).slice(2)}`,
  );

  const autocomplete = useAgentAutocomplete({
    userInput,
    cursorIndex,
    setUserInput,
    serverId,
    agentId,
    draftConfig: commandDraftConfig,
    onAutocompleteApplied: () => {
      messageInputRef.current?.focus();
    },
  });
  const autocompleteOnKeyPressRef = useRef(autocomplete.onKeyPress);
  useEffect(() => {
    autocompleteOnKeyPressRef.current = autocomplete.onKeyPress;
  });

  // Clear send error when user edits the input
  const [prevUserInputForError, setPrevUserInputForError] = useState(userInput);
  if (prevUserInputForError !== userInput) {
    setPrevUserInputForError(userInput);
    if (sendError) {
      setSendError(null);
    }
  }

  const [prevInputLength, setPrevInputLength] = useState(userInput.length);
  if (prevInputLength !== userInput.length) {
    setPrevInputLength(userInput.length);
    setCursorIndex((current) => Math.min(current, userInput.length));
  }

  const { pickImages } = useImageAttachmentPicker();
  const agentIdRef = useRef(agentId);
  const onSubmitMessageRef = useRef(onSubmitMessage);

  // Expose addImages function to parent for drag-and-drop support
  const addImages = useCallback(
    (images: ImageAttachment[]) => {
      setSelectedAttachments((prev) => [
        ...prev,
        ...images.map((metadata) => ({ kind: "image" as const, metadata })),
      ]);
    },
    [setSelectedAttachments],
  );

  useEffect(() => {
    onAddImages?.(addImages);
  }, [addImages, onAddImages]);

  const focusInput = useCallback(() => {
    if (isNative) return;
    focusWithRetries({
      focus: () => messageInputRef.current?.focus(),
      isFocused: () => {
        const el = messageInputRef.current?.getNativeElement?.() ?? null;
        return el != null && document.activeElement === el;
      },
    });
  }, []);

  useEffect(() => {
    onFocusInput?.(focusInput);
  }, [focusInput, onFocusInput]);

  const submitMessage = useCallback(
    async (text: string, submitAttachments: ComposerAttachment[], id = generateMessageId(), interrupt = false) => {
      onMessageSent?.();
      if (onSubmitMessageRef.current) {
        await onSubmitMessageRef.current({ text, attachments: submitAttachments, cwd });
        return;
      }
      const session = () => useSessionStore.getState().sessions[serverId];
      const send = createSendAgentMessage({
        client,
        serverId,
        setAgentStreamHead,
        setAgentStreamTail,
        getCurrentHead: (target) => session()?.agentStreamHead.get(target),
        getAgent: (target) => {
          const agent = session()?.agents.get(target);
          return agent ? { status: agent.status, persistence: agent.persistence ?? null } : undefined;
        },
      });
      await deliverMessage(serverId, agentId, { id, text, attachments: submitAttachments }, send,
        interrupt && client ? client : undefined);
      onAttentionPromptSend?.();
    },
    [agentId, client, cwd, onAttentionPromptSend, onMessageSent, serverId, setAgentStreamHead, setAgentStreamTail],
  );

  useEffect(() => {
    agentIdRef.current = agentId;
  }, [agentId]);

  useEffect(() => {
    onSubmitMessageRef.current = onSubmitMessage;
  }, [onSubmitMessage]);

  const isAgentRunning = agentState.status === "running";

  const updateQueue = useCallback(
    (updater: (current: QueuedMessage[]) => QueuedMessage[]) => {
      setQueuedMessages(serverId, (prev: Map<string, QueuedMessage[]>) => {
        const next = new Map(prev);
        next.set(agentId, updater(prev.get(agentId) ?? []));
        return next;
      });
    },
    [agentId, serverId, setQueuedMessages],
  );

  const queueMessage = useCallback(
    (queuedMessage: string, queuedAttachments: ComposerAttachment[]) => {
      const trimmedMessage = queuedMessage.trim();
      if (!trimmedMessage && queuedAttachments.length === 0) return;

      const newItem = {
        id: generateMessageId(),
        text: trimmedMessage,
        attachments: queuedAttachments,
      };

      setQueuedMessages(serverId, (prev: Map<string, QueuedMessage[]>) => {
        const next = new Map(prev);
        next.set(agentId, [...(prev.get(agentId) ?? []), newItem]);
        return next;
      });

      setUserInput("");
      setSelectedAttachments([]);
    },
    [agentId, serverId, setQueuedMessages, setSelectedAttachments, setUserInput],
  );

  const sendMessageWithContent = useCallback(
    async (
      outgoingMessage: string,
      outgoingAttachments: ComposerAttachment[],
      forceSend?: boolean,
    ) => {
      await submitAgentInput({
        message: outgoingMessage,
        attachments: outgoingAttachments,
        hasExternalContent,
        allowEmptySubmit,
        forceSend,
        submitBehavior,
        isAgentRunning,
        canSubmit: !queuedMessages.some(isDelivering),
        keepInOutbox: !onSubmitMessageRef.current,
        queueMessage: ({ message: queuedText, attachments: queuedAttachments }) => {
          queueMessage(queuedText, queuedAttachments);
        },
        submitMessage: async ({ message: submitText, attachments: submitAttachments }) => {
          await submitMessage(submitText, submitAttachments, undefined, forceSend);
        },
        clearDraft,
        setUserInput,
        setAttachments: (nextAttachments) => {
          setSelectedAttachments(nextAttachments);
        },
        setSendError,
        setIsProcessing,
        onSubmitError: (error) => {
          console.error("[AgentInput] Failed to send message:", error);
        },
      });
    },
    [
      allowEmptySubmit,
      queuedMessages,
      clearDraft,
      hasExternalContent,
      isAgentRunning,
      queueMessage,
      setSelectedAttachments,
      setUserInput,
      submitBehavior,
      submitMessage,
    ],
  );

  const handleSubmit = useCallback(
    (payload: MessagePayload) => {
      if (blurOnSubmit) {
        messageInputRef.current?.blur();
      }
      void sendMessageWithContent(payload.text, payload.attachments, payload.forceSend);
    },
    [blurOnSubmit, sendMessageWithContent],
  );

  const handlePickImage = useCallback(async () => {
    const newImages = await pickAndPersistImages(pickImages);
    if (newImages.length === 0) return;
    addImages(newImages);
  }, [addImages, pickImages]);

  const handleRemoveAttachment = useCallback(
    (index: number) => {
      setSelectedAttachments((prev) => removeAttachmentAtIndex(prev, index));
    },
    [setSelectedAttachments],
  );

  const handleOpenAttachment = useCallback((attachment: ComposerAttachment) => {
    openComposerAttachment(attachment, setLightboxMetadata);
  }, []);

  useEffect(() => {
    if (!isAgentRunning || !isConnected) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- derived state: clear cancelling flag once agent stops or connection drops
      setIsCancellingAgent(false);
    }
  }, [isAgentRunning, isConnected]);

  useEffect(() => {
    if (!isCancellingAgent) return;
    const timeout = setTimeout(() => {
      setIsCancellingAgent(false);
      setSendError("Stop not confirmed. Check agent status before trying again.");
    }, 16000);
    return () => clearTimeout(timeout);
  }, [isCancellingAgent]);

  const handleCancelAgent = useCallback(() => {
    cancelRunningAgent({
      isAgentRunning,
      isCancellingAgent,
      isConnected,
      client,
      agentIdRef,
      setIsCancellingAgent,
      setSendError,
      serverId,
      messageInputRef,
    });
  }, [client, isAgentRunning, isCancellingAgent, isConnected, serverId]);

  const focusMessageInputForKeyboardAction = useCallback(() => {
    focusMessageInputWithPlatformStrategy(messageInputRef);
  }, []);

  const handleKeyboardAction = useCallback(
    (action: KeyboardActionDefinition): boolean =>
      dispatchComposerKeyboardAction({
        action,
        isPaneFocused,
        messageInputRef,
        isAgentRunning,
        isCancellingAgent,
        isConnected,
        handleCancelAgent,
        focusMessageInputForKeyboardAction,
      }),
    [
      focusMessageInputForKeyboardAction,
      handleCancelAgent,
      isAgentRunning,
      isCancellingAgent,
      isConnected,
      isPaneFocused,
    ],
  );

  useKeyboardActionHandler({
    handlerId: keyboardHandlerId,
    actions: [
      "agent.interrupt",
      "message-input.focus",
      "message-input.send",
    ],
    enabled: isPaneFocused,
    priority: resolveKeyboardPriority(isMessageInputFocused),
    isActive: () => isPaneFocused,
    handle: handleKeyboardAction,
  });

  const { style: keyboardAnimatedStyle } = useKeyboardShiftStyle({
    mode: "translate",
  });

  const handleEditQueuedMessage = useCallback(
    (id: string) => {
      const item = queuedMessages.find((q) => q.id === id);
      if (!item || isDelivering(item)) return;
      if (item.status === "unknown") {
        void import("@/utils/confirm-dialog").then(async ({ confirmDialog }) => {
          if (await confirmDialog({
            title: "Remove unconfirmed message?",
            message: "Check the conversation first. Removing the local copy cannot stop a task already accepted.",
            confirmLabel: "Remove",
            destructive: true,
          })) updateQueue(current => current.filter(m => m.id !== id));
        });
        return;
      }
      if (userInput || selectedAttachments.length) {
        setSendError("Save or clear your draft before editing a queued message.");
        return;
      }
      updateQueue((current) => current.filter((q) => q.id !== id));
      setUserInput(item.text);
      setSelectedAttachments(item.attachments);
    },
    [queuedMessages, selectedAttachments, setSelectedAttachments, setUserInput, updateQueue, userInput],
  );

  const handleSendQueuedNow = useCallback(
    async (id: string) => {
      const item = queuedMessages.find((q) => q.id === id);
      if (!item || isDelivering(item)) return;
      setSendError(null);
      try {
        if (item.status === "unknown") {
          if (!client) throw new Error("Reconnect to check delivery.");
          const accepted = await checkReceipt(serverId, client, agentId, id);
          if (!accepted) setSendError("No receipt found. Check the conversation before retrying.");
          return;
        }
        if (isAgentRunning) throw new Error("Wait for the current turn or stop it first.");
        await submitMessage(item.text, item.attachments, item.id);
      } catch (error) {
        setSendError(error instanceof Error ? error.message : "Failed to send message");
      }
    },
    [agentId, client, isAgentRunning, queuedMessages, serverId, submitMessage],
  );

  const handleQueue = useCallback(
    (payload: MessagePayload) => {
      queueMessage(payload.text, payload.attachments);
    },
    [queueMessage],
  );

  const hasSendableContent = userInput.trim().length > 0 || selectedAttachments.length > 0;

  // Handle keyboard navigation for command autocomplete.
  const handleCommandKeyPress = useCallback(
    (event: { key: string; preventDefault: () => void }) => {
      return autocompleteOnKeyPressRef.current(event);
    },
    [],
  );

  const cancelButtonStyle = useMemo(
    () => buildCancelButtonStyle(isConnected, isCancellingAgent),
    [isConnected, isCancellingAgent],
  );

  const cancelButton = useMemo(
    () => (
      <ComposerCancelButtonSlot
        isAgentRunning={isAgentRunning}
        hasSendableContent={hasSendableContent}
        isProcessing={isProcessing}
        buttonIconSize={buttonIconSize}
        cancelButtonStyle={cancelButtonStyle}
        handleCancelAgent={handleCancelAgent}
        isConnected={isConnected}
        isCancellingAgent={isCancellingAgent}
        agentInterruptKeys={agentInterruptKeys}
      />
    ),
    [
      agentInterruptKeys,
      buttonIconSize,
      cancelButtonStyle,
      handleCancelAgent,
      hasSendableContent,
      isAgentRunning,
      isCancellingAgent,
      isConnected,
      isProcessing,
    ],
  );

  const rightContent = useMemo(() => cancelButton, [cancelButton]);

  const githubSearchQueryTrimmed = githubSearchQuery.trim();
  const githubSearchResultsQuery = useQuery(
    buildGithubSearchQueryOptions({
      serverId,
      cwd,
      githubSearchQueryTrimmed,
      isGithubPickerOpen,
      isConnected,
      client,
    }),
  );

  const githubSearchItemsRaw = githubSearchResultsQuery.data?.items;
  const githubSearchItems = useMemo(() => githubSearchItemsRaw ?? [], [githubSearchItemsRaw]);
  const githubSearchOptions: ComboboxOption[] = useMemo(
    () =>
      githubSearchItems.map((item) => ({
        id: `${item.kind}:${item.number}`,
        label: `#${item.number} ${item.title}`,
        description: githubSearchQueryTrimmed,
      })),
    [githubSearchItems, githubSearchQueryTrimmed],
  );

  const attachmentMenuItems = useMemo<AttachmentMenuItem[]>(
    () => [
      {
        id: "image",
        label: "Add image",
        icon: <ThemedPaperclip size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
        onSelect: () => {
          void handlePickImage();
        },
      },
      {
        id: "github",
        label: "Add issue or PR",
        icon: <ThemedCode size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
        onSelect: () => {
          setIsGithubPickerOpen(true);
        },
      },
    ],
    [handlePickImage],
  );

  const handleToggleGithubItem = useCallback(
    (item: GitHubSearchItem) => {
      setSelectedAttachments((current) => toggleGithubAttachment(current, item));
      setIsGithubPickerOpen(false);
      setGithubSearchQuery("");
    },
    [setSelectedAttachments, setGithubSearchQuery, setIsGithubPickerOpen],
  );

  const leftContent = useMemo(
    // eslint-disable-next-line react-hooks/refs -- render helper receiving props, not reading refs
    () => renderLeftContent({ statusControls, agentId, serverId, focusInput }),
    [agentId, focusInput, serverId, statusControls],
  );

  const handleAttachButtonRef = useCallback((node: ViewInstance | null) => {
    attachButtonRef.current = node;
  }, []);

  const handleSelectionChange = useCallback((selection: { start: number; end: number }) => {
    setCursorIndex(selection.start);
  }, []);

  const handleFocusChange = useCallback(
    (focused: boolean) => {
      setIsMessageInputFocused(focused);
      if (focused) {
        onAttentionInputFocus?.();
      }
    },
    [onAttentionInputFocus],
  );

  const handleLightboxClose = useCallback(() => {
    setLightboxMetadata(null);
  }, []);

  const handleGithubPickerOpenChange = useCallback(
    (open: boolean) => {
      setIsGithubPickerOpen(open);
      if (!open) {
        setGithubSearchQuery("");
      }
    },
    [setGithubSearchQuery],
  );

  const renderGithubPickerOption = useCallback(
    ({ option, active }: { option: ComboboxOption; selected: boolean; active: boolean }) => {
      const item = findGithubItemByOption(githubSearchItems, option.id);
      if (!item) {
        return <View key={option.id} />;
      }
      const selected = isAttachmentSelectedForGithubItem(selectedAttachments, item);
      return (
        <GithubPickerOption
          key={option.id}
          testID={`composer-github-option-${option.id}`}
          label={option.label}
          selected={selected}
          active={active}
          item={item}
          onToggle={handleToggleGithubItem}
        />
      );
    },
    [githubSearchItems, selectedAttachments, handleToggleGithubItem],
  );

  const composerContainerStyle = useMemo(
    () => [staticStyles.container, keyboardAnimatedStyle],
    [keyboardAnimatedStyle],
  );
  const inputAreaContainerStyle = useMemo(
    () => [styles.inputAreaContainer, isComposerLocked && styles.inputAreaLocked],
    [isComposerLocked],
  );

  const attachmentPreviewList = useMemo(
    () =>
      renderAttachmentPreviewList({
        selectedAttachments,
        isComposerLocked,
        handleOpenAttachment,
        handleRemoveAttachment,
      }),
    [handleOpenAttachment, handleRemoveAttachment, isComposerLocked, selectedAttachments],
  );

  const queueList = useMemo(
    // eslint-disable-next-line react-hooks/refs -- render helper receiving props, not reading refs
    () => renderQueueList({ queuedMessages, handleEditQueuedMessage, handleSendQueuedNow }),
    [handleEditQueuedMessage, handleSendQueuedNow, queuedMessages],
  );

  const autocompletePopover = useMemo(
    () => renderAutocompletePopover(autocomplete),
    [autocomplete],
  );

  const isSubmitBusy = isProcessing || isSubmitLoading;
  const messageInputAutoFocus = autoFocus && isDesktopWebBreakpoint;
  const submitLoadingPressHandler = isAgentRunning ? handleCancelAgent : undefined;
  const sendErrorNode = useMemo(
    () => (sendError ? <Text style={styles.sendErrorText}>{sendError}</Text> : null),
    [sendError],
  );
  const githubEmptyText = githubSearchResultsQuery.isFetching
    ? "Searching..."
    : "No results found.";

  return (
    <Animated.View style={composerContainerStyle}>
      <AttachmentLightbox metadata={lightboxMetadata} onClose={handleLightboxClose} />
      {/* Input area */}
      <View style={inputAreaContainerStyle}>
        <View style={styles.inputAreaContent}>
          {isPaneFocused ? (
            <AgentProgress hidden={Boolean(onSubmitMessage)} serverId={serverId} agentId={agentId} connected={isConnected}
              stopping={isCancellingAgent} showStop={hasSendableContent || isProcessing} onStop={handleCancelAgent} />
          ) : null}
          {queueList}
          {sendErrorNode}

          <View style={styles.messageInputContainer}>
            {autocompletePopover}
            {attachmentPreviewList}

            {/* MessageInput handles everything: text, attachments, all buttons */}
            <StableMessageInput
              ref={messageInputRef}
              value={userInput}
              onChangeText={setUserInput}
              onSubmit={handleSubmit}
              hasExternalContent={hasExternalContent}
              allowEmptySubmit={allowEmptySubmit}
              submitButtonAccessibilityLabel={submitButtonAccessibilityLabel}
              submitIcon={submitIcon}
              isSubmitDisabled={isSubmitBusy}
              isSubmitLoading={isSubmitBusy}
              attachments={selectedAttachments}
              cwd={cwd}
              attachmentMenuItems={attachmentMenuItems}
              onAttachButtonRef={handleAttachButtonRef}
              onAddImages={addImages}
              client={client}
              placeholder={messagePlaceholder}
              autoFocus={messageInputAutoFocus}
              autoFocusKey={`${serverId}:${agentId}`}
              disabled={isSubmitLoading}
              isPaneFocused={isPaneFocused}
              leftContent={leftContent}
              rightContent={rightContent}
              isAgentRunning={isAgentRunning}
              defaultSendBehavior={appSettings.sendBehavior}
              onQueue={handleQueue}
              onSubmitLoadingPress={submitLoadingPressHandler}
              onKeyPress={handleCommandKeyPress}
              onSelectionChange={handleSelectionChange}
              onFocusChange={handleFocusChange}
              onHeightChange={onComposerHeightChange}
              inputWrapperStyle={inputWrapperStyle}
            />
            <Combobox
              options={githubSearchOptions}
              value=""
              onSelect={noop}
              keepOpenOnSelect
              searchable
              searchPlaceholder="Search issues and PRs..."
              title="Attach issue or PR"
              open={isGithubPickerOpen}
              onOpenChange={handleGithubPickerOpenChange}
              onSearchQueryChange={setGithubSearchQuery}
              desktopPlacement="top-start"
              anchorRef={attachButtonRef}
              emptyText={githubEmptyText}
              renderOption={renderGithubPickerOption}
            />
          </View>
        </View>
      </View>
    </Animated.View>
  );
}

// Static styles for the Animated.View container — must NOT use Unistyles styles:
// on web they carry metadata that Reanimated's style validator rejects.
const staticStyles = RNStyleSheet.create({
  container: {
    flexDirection: "column",
    position: "relative",
  },
});

const styles = StyleSheet.create((theme: Theme) => ({
  borderSeparator: {
    height: theme.borderWidth[1],
    backgroundColor: theme.colors.border,
  },
  inputAreaContainer: {
    position: "relative",
    minHeight: FOOTER_HEIGHT,
    marginHorizontal: "auto",
    alignItems: "center",
    width: "100%",
    overflow: "visible",
    padding: theme.spacing[4],
  },
  inputAreaLocked: {
    opacity: 0.6,
  },
  inputAreaContent: {
    width: "100%",
    maxWidth: MAX_CONTENT_WIDTH,
    gap: theme.spacing[3],
  },
  messageInputContainer: {
    position: "relative",
    width: "100%",
    gap: theme.spacing[3],
  },
  autocompletePopover: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: "100%",
    marginBottom: theme.spacing[3],
    zIndex: 30,
  },
  cancelButton: {
    width: 28,
    height: 28,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.palette.red[600],
    alignItems: "center",
    justifyContent: "center",
    marginLeft: theme.spacing[1],
  },
  attachmentPreviewContainer: {
    flexDirection: "row",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  imageThumbnail: {
    width: 48,
    height: 48,
  },
  imageThumbnailPlaceholder: {
    width: 48,
    height: 48,
    backgroundColor: theme.colors.surface2,
  },
  githubPillBody: {
    minHeight: 48,
    maxWidth: 260,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
  },
  githubPillIcon: {
    width: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  githubPillText: {
    minWidth: 0,
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  tooltipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  tooltipText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.popoverForeground,
  },
  tooltipShortcut: {
    backgroundColor: theme.colors.surface3,
    borderColor: theme.colors.borderAccent,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  progressRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 26,
    paddingHorizontal: theme.spacing[2],
  },
  progressError: { color: theme.colors.destructive, paddingVertical: theme.spacing[1] },
  errorDetails: { color: theme.colors.accent, marginLeft: theme.spacing[2], fontSize: theme.fontSize.sm },
  progressText: { flex: 1, color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  stopLabel: { color: theme.colors.destructive, fontSize: theme.fontSize.sm, fontWeight: "600" },
  queueContainer: {
    flexDirection: "column",
    gap: theme.spacing[2],
  },
  queueItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    gap: theme.spacing[2],
  },
  queueText: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  queueActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  queueTextAction: { minHeight: 40, justifyContent: "center", paddingHorizontal: theme.spacing[1] },
  queueActionLabel: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  queueActionButton: {
    width: 32,
    height: 32,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
  },
  queueSendButton: {
    backgroundColor: theme.colors.accent,
  },
  sendErrorText: {
    color: theme.colors.palette.red[500],
    fontSize: theme.fontSize.sm,
  },
})) as unknown as Record<string, object>;

const QUEUE_SEND_BUTTON_STYLE = [styles.queueActionButton, styles.queueSendButton];

const ThemedPencil = withUnistyles(Pencil);
const ThemedGitPullRequest = withUnistyles(GitPullRequest);
const ThemedCircleDot = withUnistyles(CircleDot);
const ThemedPaperclip = withUnistyles(Paperclip);
const ThemedCode = withUnistyles(Code);

const iconForegroundMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const iconForegroundMutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
