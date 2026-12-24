/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarkdownFileLink } from "./markdown-file-link";
import { openExternalUrl } from "@/utils/open-external-url";

const platform = vi.hoisted(() => ({ isWeb: true, getIsElectron: () => false }));
vi.mock("@/constants/platform", () => platform);
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));

function renderLink(href: string) {
  const onOpenFile = vi.fn();
  render(
    <MarkdownFileLink
      node={{ attributes: { href }, children: [{ content: "说明", children: [] }] }}
      textColor="#111"
      filePath="docs/index.md"
      workspaceRoot="/repo"
      onOpenFile={onOpenFile}
    >
      说明
    </MarkdownFileLink>,
  );
  return onOpenFile;
}

describe("MarkdownFileLink", () => {
  afterEach(() => {
    cleanup();
    platform.isWeb = true;
    vi.clearAllMocks();
  });

  it("opens a decoded document path in the workspace", () => {
    const open = renderLink("../notes/%E6%8C%87%E5%8D%97%20A.md#intro");
    fireEvent.click(screen.getByRole("link", { name: "说明" }));
    expect(open).toHaveBeenCalledWith("notes/指南 A.md");
    expect(openExternalUrl).not.toHaveBeenCalled();
  });

  it("activates a focused workspace link with Enter", () => {
    const open = renderLink("./guide.md");
    const link = screen.getByRole("link", { name: "说明" });
    fireEvent.keyDown(link, { key: "Enter" });
    expect(open).toHaveBeenCalledExactlyOnceWith("docs/guide.md");
  });

  it("preserves the external URL as a web link", () => {
    renderLink("https://example.org/doc?q=1#heading");
    const link = screen.getByRole("link", { name: "说明" });
    expect(link.getAttribute("href")).toBe("https://example.org/doc?q=1#heading");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("opens external URLs once through the native opener", () => {
    platform.isWeb = false;
    const open = renderLink("https://example.org/docs");
    fireEvent.click(screen.getByRole("link", { name: "说明" }));
    expect(openExternalUrl).toHaveBeenCalledExactlyOnceWith("https://example.org/docs");
    expect(open).not.toHaveBeenCalled();
  });

  it.each(["../../outside.md", "/repo/../outside.md", "%2E%2E/%2E%2E/outside.md"])(
    "does not open paths outside the workspace: %s",
    (href) => {
      const open = renderLink(href);
      fireEvent.click(screen.getByText("说明"));
      expect(open).not.toHaveBeenCalled();
      expect(openExternalUrl).not.toHaveBeenCalled();
    },
  );
});
