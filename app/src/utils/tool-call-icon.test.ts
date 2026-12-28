import { describe, expect, it, vi } from "vitest";

const iconMocks = vi.hoisted(() => ({
  Bot: () => null,
  Brain: () => null,
  Eye: () => null,
  MicVocal: () => null,
  Pencil: () => null,
  Search: () => null,
  Sparkles: () => null,
  SquareTerminal: () => null,
  Wrench: () => null,
}));

vi.mock("lucide-react-native", () => iconMocks);

import { resolveToolCallIcon } from "./tool-call-icon";

describe("tool-call-icon", () => {
  it.each(["codex_tool_call", "constructor"])("uses a fallback icon for unsupported %s", (type) => {
    expect(resolveToolCallIcon("custom", { type } as never)).toBe(iconMocks.Wrench);
    expect(resolveToolCallIcon("custom", { type: "plain_text", icon: type } as never)).toBe(iconMocks.Wrench);
  });

  it("uses robot icon for task sub-agent details", () => {
    const icon = resolveToolCallIcon("Task", {
      type: "sub_agent",
      subAgentType: "Explore",
      description: "Inspect repository",
      log: "[Read] README.md",
      actions: [{ index: 1, toolName: "Read", summary: "README.md" }],
    });

    expect(icon).toBe(iconMocks.Bot);
  });

  it("uses robot icon for task calls without canonical detail", () => {
    const icon = resolveToolCallIcon("Task", {
      type: "unknown",
      input: null,
      output: null,
    });

    expect(icon).toBe(iconMocks.Bot);
    expect(resolveToolCallIcon("Task")).toBe(iconMocks.Bot);
  });

  it("keeps thinking icon override for unknown detail", () => {
    const icon = resolveToolCallIcon("thinking", {
      type: "unknown",
      input: null,
      output: null,
    });

    expect(icon).toBe(iconMocks.Brain);
  });

  it("uses custom icon from plain_text detail", () => {
    const icon = resolveToolCallIcon("custom_tool", {
      type: "plain_text",
      label: "Background task completed",
      icon: "sparkles",
      text: "notification payload",
    });

    expect(icon).toBe(iconMocks.Sparkles);
  });

  it("does not special-case skill tool names", () => {
    const icon = resolveToolCallIcon("skill", {
      type: "plain_text",
      label: "Skill output",
    });

    expect(icon).toBe(iconMocks.Wrench);
  });
});
