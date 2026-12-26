import type { AgentCommandEntry, TmuxAgent, TmuxAgentOrPane } from "@/hooks/use-tmux-agents";
import { shortenPath } from "@/utils/shorten-path";

export const tabLabels = { agents: "Agents", "other-panes": "Other Panes", history: "History" };
export type DashboardTab = keyof typeof tabLabels;
export type DashboardItem = TmuxAgentOrPane | AgentCommandEntry;
export type DashboardFilter = { query: string; name: string; folder: string };
export const emptyFilter: DashboardFilter = { query: "", name: "", folder: "" };

export function isAgent(item: DashboardItem): item is TmuxAgent {
  return "paneId" in item && "agentName" in item;
}

export function itemName(item: DashboardItem) {
  return "agentName" in item ? item.agentName : item.currentCmd;
}

export function itemKey(item: DashboardItem): string {
  return "paneId" in item
    ? JSON.stringify([item.serverId, item.sessionName, item.paneId, item.panePid])
    : JSON.stringify([item.serverId, item.launchCmd]);
}

function matchesQuery(item: DashboardItem, query: string) {
  if (!query) return true;
  const fields = [itemName(item), item.serverLabel];
  if (!("paneId" in item)) {
    fields.push(item.launchCmd);
  } else {
    fields.push(
      item.workingDir,
      shortenPath(item.workingDir),
      item.sessionName,
      item.windowName,
      item.paneId,
      String(item.panePid),
      item.currentCmd,
      item.title ?? "",
    );
    if (isAgent(item)) fields.push(item.status ?? "", item.activity ?? "");
  }
  return fields.some((field) => field?.toLowerCase().includes(query));
}

function orderedCounts(counts: Map<string, number>) {
  return Array.from(counts, ([name, count]) => ({ name, count })).sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name),
  );
}

// Each group counts what selecting that option would show under the other filters.
export function filterDashboard(items: DashboardItem[], filter: DashboardFilter) {
  const query = filter.query.trim().toLowerCase();
  const names = new Map<string, number>();
  const folders = new Map<string, number>();
  const rows: DashboardItem[] = [];
  let allNames = 0;
  let allFolders = 0;
  for (const item of items) {
    if (!matchesQuery(item, query)) continue;
    const name = itemName(item);
    const folder = "workingDir" in item ? item.workingDir : "";
    const matchesFolder = !filter.folder || folder === filter.folder;
    const matchesName = !filter.name || name === filter.name;
    if (matchesFolder) {
      allNames++;
      if (name) names.set(name, (names.get(name) ?? 0) + 1);
    }
    if (matchesName) {
      allFolders++;
      if (folder) folders.set(folder, (folders.get(folder) ?? 0) + 1);
    }
    if (matchesName && matchesFolder) rows.push(item);
  }
  if (filter.name && !names.has(filter.name)) names.set(filter.name, 0);
  return {
    rows,
    names: [{ name: "", count: allNames }, ...orderedCounts(names)],
    folders: [
      { id: "", label: `All folders (${allFolders})` },
      ...orderedCounts(folders).map(({ name, count }) => ({
        id: name,
        label: `${shortenPath(name)} (${count})`,
        kind: "directory" as const,
      })),
    ],
    filtered: Boolean(filter.name || filter.folder || query),
  };
}
