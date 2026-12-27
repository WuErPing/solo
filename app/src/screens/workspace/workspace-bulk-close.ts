import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";

export interface BulkClosableTabGroups {
  agentTabs: { tabId: string; agentId: string }[];
  terminalTabs: { tabId: string; terminalId: string }[];
  otherTabs: { tabId: string }[];
}

interface CloseWorkspaceTabWithCleanupInput {
  tabId: string;
  target?: WorkspaceTabDescriptor["target"];
}

interface CloseBulkWorkspaceTabsInput {
  archive: (agentId: string) => Promise<void>;
  closeTerminal: (terminalId: string) => Promise<unknown>;
  groups: BulkClosableTabGroups;
  closeTab: (tabId: string, action: () => Promise<void>) => Promise<void>;
  closeWorkspaceTabWithCleanup: (input: CloseWorkspaceTabWithCleanupInput) => void;
  logLabel: string;
  warn?: (message: string, payload: object) => void;
}

export function classifyBulkClosableTabs(tabs: WorkspaceTabDescriptor[]): BulkClosableTabGroups {
  const groups: BulkClosableTabGroups = {
    agentTabs: [],
    terminalTabs: [],
    otherTabs: [],
  };

  for (const tab of tabs) {
    if (tab.target.kind === "agent") {
      groups.agentTabs.push({ tabId: tab.tabId, agentId: tab.target.agentId });
      continue;
    }
    if (tab.target.kind === "terminal") {
      groups.terminalTabs.push({ tabId: tab.tabId, terminalId: tab.target.terminalId });
      continue;
    }
    groups.otherTabs.push({ tabId: tab.tabId });
  }

  return groups;
}

export function buildBulkCloseConfirmationMessage(input: BulkClosableTabGroups): string {
  const { agentTabs, terminalTabs, otherTabs } = input;
  if (agentTabs.length > 0 && terminalTabs.length > 0 && otherTabs.length > 0) {
    return `This will archive ${agentTabs.length} agent(s), close ${terminalTabs.length} terminal(s), and close ${otherTabs.length} tab(s). Any running process in a closed terminal will be stopped immediately.`;
  }
  if (agentTabs.length > 0 && terminalTabs.length > 0) {
    return `This will archive ${agentTabs.length} agent(s) and close ${terminalTabs.length} terminal(s). Any running process in a closed terminal will be stopped immediately.`;
  }
  if (terminalTabs.length > 0 && otherTabs.length > 0) {
    return `This will close ${terminalTabs.length} terminal(s) and close ${otherTabs.length} tab(s). Any running process in a closed terminal will be stopped immediately.`;
  }
  if (agentTabs.length > 0 && otherTabs.length > 0) {
    return `This will archive ${agentTabs.length} agent(s) and close ${otherTabs.length} tab(s).`;
  }
  if (terminalTabs.length > 0) {
    return `This will close ${terminalTabs.length} terminal(s). Any running process in a closed terminal will be stopped immediately.`;
  }
  if (otherTabs.length > 0) {
    return `This will close ${otherTabs.length} tab(s).`;
  }
  return `This will archive ${agentTabs.length} agent(s).`;
}

export async function closeBulkWorkspaceTabs(input: CloseBulkWorkspaceTabsInput): Promise<void> {
  const { groups, archive, closeTerminal, closeTab, closeWorkspaceTabWithCleanup } = input;
  // Older hosts permanently delete agents in closeItems. Use the archive
  // endpoint explicitly and commit only confirmed closes, including on LAN.
  const failed: string[] = [];
  const close = (tabId: string, target?: WorkspaceTabDescriptor["target"]) =>
    closeTab(tabId, async () => {
      try {
        if (target?.kind === "agent") await archive(target.agentId);
        if (target?.kind === "terminal") await closeTerminal(target.terminalId);
        closeWorkspaceTabWithCleanup({ tabId, target });
      } catch {
        failed.push(tabId);
      }
    });
  const jobs = [
    ...groups.otherTabs.map(({ tabId }) => () => close(tabId)),
    ...groups.agentTabs.map(({ tabId, agentId }) => () => close(tabId, { kind: "agent", agentId })),
    ...groups.terminalTabs.map(({ tabId, terminalId }) => () => close(tabId, { kind: "terminal", terminalId })),
  ];
  // Bound the number of simultaneous host requests for a large pane.
  async function worker() {
    for (let job = jobs.shift(); job; job = jobs.shift()) await job();
  }
  await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, worker));
  if (failed.length) {
    input.warn?.(`Could not confirm closing ${failed.length} tab(s). Check the host and retry.`, {
      scope: input.logLabel, failed,
    });
  }
}
