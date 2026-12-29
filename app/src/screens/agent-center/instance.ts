import type { AgentInstance } from "@server/server/agent/center";
import type { PaneTarget } from "@/stores/tmux-recovery-store";

export type Row = AgentInstance & { host: string; serverId: string; generation: number };
export type Filters = { host: string; provider: string; status: string; query: string };

export const rowKey = (row: Row) => JSON.stringify([row.serverId, row.id]);

export function paneTarget(row: Row): PaneTarget | undefined {
  const { sessionName, paneId, panePid, serverId } = row;
  if (!sessionName || !paneId || !panePid || !Number.isSafeInteger(panePid) || panePid < 1) return;
  return { sessionName, paneId, panePid, serverId };
}

// The daemon assigns access. Metadata such as a PID or native ID is not a command target.
export function access(row: Row) {
  if (row.access === "managed" && row.agentId?.trim()) return "managed";
  if (
    row.access === "terminal" &&
    row.source === "tmux" &&
    row.id.trim() &&
    row.pid &&
    Number.isSafeInteger(row.pid) &&
    row.pid > 0 &&
    paneTarget(row)
  )
    return "terminal";
  if (row.access === "resume" && row.id.trim()) return "resume";
  return "observe";
}

export function sameTerminal(row: Row, fresh: AgentInstance | undefined) {
  return (
    !!fresh &&
    fresh.id === row.id &&
    fresh.access === "terminal" &&
    fresh.source === "tmux" &&
    fresh.provider === row.provider &&
    fresh.pid === row.pid &&
    fresh.paneId === row.paneId &&
    fresh.panePid === row.panePid &&
    fresh.sessionName === row.sessionName
  );
}

const priority = [
  "waiting",
  "stalled",
  "failed",
  "quota",
  "busy",
  "running",
  "idle",
  "unknown",
  "exited",
];
function rank(status: string) {
  const n = priority.indexOf(status);
  return n < 0 ? priority.length : n;
}

export function filterRows(rows: Row[], filters: Filters) {
  const { host, provider, status, query } = filters;
  const text = query.trim().toLowerCase();
  return rows
    .filter((r) => {
      if (host && host !== r.serverId) return false;
      if (provider && provider !== r.provider) return false;
      if (status && status !== r.status) return false;
      if (!text) return true;
      return [
        r.title,
        r.host,
        r.provider,
        r.cwd,
        r.model,
        r.nativeId,
        r.agentId,
        r.pid,
        r.panePid,
        r.sessionName,
        r.paneId,
        r.detail,
        r.status,
        r.source,
        r.id,
        r.access,
      ].some((v) => v != null && String(v).toLowerCase().includes(text));
    })
    .sort(
      (a, b) =>
        rank(a.status) - rank(b.status) ||
        a.host.localeCompare(b.host) ||
        a.provider.localeCompare(b.provider) ||
        rowKey(a).localeCompare(rowKey(b)),
    );
}

export function uptime(row: Row, now: number) {
  if (row.status === "exited" || !row.startedAt) return;
  const minutes = Math.floor((now - Date.parse(row.startedAt)) / 60000);
  if (!Number.isFinite(minutes) || minutes < 0) return;
  if (minutes < 1) return "<1m";
  if (minutes < 60) return minutes + "m";
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? hours + "h " + (minutes % 60) + "m"
    : Math.floor(hours / 24) + "d " + (hours % 24) + "h";
}
