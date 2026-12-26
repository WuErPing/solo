import type { HostRuntimeSnapshot } from "./host-runtime";

export type RecoveryPhase = "connecting" | "silent" | "reconnecting" | "offline";
export type HostAvailability = "online" | RecoveryPhase;

export const availabilityLabel: Record<HostAvailability, string> = {
  online: "Online",
  silent: "",
  connecting: "Connecting…",
  reconnecting: "Reconnecting…",
  offline: "Offline",
};

// Presentation only. Sending, scheduling and RPCs must use the actual socket state.
export function hostAvailability(snapshot: HostRuntimeSnapshot | null): HostAvailability {
  if (!snapshot) return "connecting";
  if (snapshot.connectionStatus === "online") return "online";
  if (snapshot.recoveryPhase) return snapshot.recoveryPhase;
  return snapshot.connectionStatus === "error" || snapshot.connectionStatus === "offline"
    ? "offline"
    : "connecting";
}

const QUIET_MS = 3_000;
const OFFLINE_MS = 15_000;
const MIN_FAILED_ROUNDS = 3;

// One instance per outage, shared across screens, routes and client generations.
export class HostRecovery {
  phase: RecoveryPhase;
  private failures = 0;
  private graceElapsed = false;
  private readonly quietTimer: ReturnType<typeof setTimeout>;
  private readonly offlineTimer: ReturnType<typeof setTimeout>;

  constructor(wasOnline: boolean, private readonly notify: (phase: RecoveryPhase) => void) {
    this.phase = wasOnline ? "silent" : "connecting";
    this.quietTimer = setTimeout(() => {
      this.phase = "reconnecting";
      notify(this.phase);
    }, QUIET_MS);
    this.offlineTimer = setTimeout(() => {
      this.graceElapsed = true;
      this.checkOffline();
    }, OFFLINE_MS);
  }

  failedRound() {
    this.failures++;
    this.checkOffline();
  }

  private checkOffline() {
    if (this.graceElapsed && this.failures >= MIN_FAILED_ROUNDS && this.phase !== "offline") {
      this.phase = "offline";
      this.notify(this.phase);
    }
  }

  dispose() {
    clearTimeout(this.quietTimer);
    clearTimeout(this.offlineTimer);
  }
}
