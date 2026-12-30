import type { TmuxAssistAction, TmuxAssistJob, TmuxAssistTarget } from "@server/generated/protocol-schemas";

const programs = new Map([
  ["codex", "Codex"], ["kimi", "Kimi"], ["kimi-cli", "Kimi"], ["pi", "Pi"],
  ["claude", "Claude"], ["opencode", "OpenCode"], ["qodercli", "Qoder CLI"],
]);

function location(source: TmuxAssistTarget, destination: TmuxAssistTarget | undefined, zh: boolean, named: boolean) {
  if (!destination) return zh ? "其他窗格" : "another pane";
  if (destination.sessionName !== source.sessionName) {
    return (zh ? "会话 " : "session ") + destination.sessionName;
  }
  if (destination.paneId !== source.paneId) {
    return zh ? "本会话的其他窗格" : "another pane in this session";
  }
  if (destination.panePid !== source.panePid) return zh ? "窗格进程已变化" : "pane process changed";
  return zh ? "当前会话" : named ? "current session" : "the current session";
}

function describeTarget(source: TmuxAssistTarget, target: TmuxAssistTarget | undefined, program: string | undefined, zh: boolean) {
  const where = location(source, target, zh, !!program);
  if (!program) return where;
  const name = programs.get(program.toLowerCase()) ?? program;
  return zh ? name + "（" + where + "）" : name + " (" + where + ")";
}

// Only the prepared step has a verified destination. Other steps may target
// different panes, and an omitted pane means the original pane.
export function previewTarget(job: TmuxAssistJob, source: TmuxAssistTarget, zh: boolean, index = job.index) {
  const action = job.actions?.[index];
  const pane = action?.pane || (index === job.index && job.destination?.paneId) || source.paneId;
  const verified = job.destination?.paneId === pane ? job.destination : undefined;
  const target = verified ?? (pane === source.paneId ? source : undefined);
  const label = describeTarget(source, target, verified && index === job.index ? job.program : undefined, zh);
  const details = target ? (zh
    ? `会话 ${target.sessionName} · 窗格 ${pane} · PID ${target.panePid}`
    : `Session ${target.sessionName} · Pane ${pane} · PID ${target.panePid}`)
    : (zh ? "窗格 " : "Pane ") + pane;
  return { label, details };
}

export function actionTitle(action: TmuxAssistAction, target: string, zh: boolean) {
  switch (action.kind) {
    case "send_text":
      if (action.onFailure) return zh ? "如果命令失败，发送消息给 " + target : "If the command fails, send a message to " + target;
      return zh ? "发送消息给 " + target : "Send a message to " + target;
    case "run_command": return zh ? "在 " + target + " 运行命令" : "Run command in " + target;
    case "send_key": return zh ? "向 " + target + " 发送按键" : "Send key to " + target;
    case "select_option": return zh ? "在 " + target + " 选择选项" : "Select option in " + target;
    case "wait": return zh ? "等待 " + target + " 输出以下内容" : "Wait for output from " + target;
    case "switch_pane": return zh ? "切换窗格到 " + target : "Switch pane to " + target;
    case "switch_window": return zh ? "切换窗口到 " + target : "Switch window to " + target;
    default: return action.kind.replaceAll("_", " ") + " · " + target;
  }
}
