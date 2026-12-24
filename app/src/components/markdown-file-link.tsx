import React from "react";
import { Text, type StyleProp, type TextStyle } from "react-native";
import type { ASTNode } from "react-native-markdown-display";
import { getIsElectron, isWeb } from "@/constants/platform";
import { resolveMarkdownFilePath } from "@/utils/markdown-file-path";
import { openExternalUrl } from "@/utils/open-external-url";

type LabelNode = { content: string; children: LabelNode[] };

function plainLabel(nodes: LabelNode[]): string {
  return nodes.map((node) => node.content || plainLabel(node.children)).join("");
}

interface MarkdownFileLinkProps {
  node: Pick<ASTNode, "attributes"> & { children: LabelNode[] };
  filePath: string;
  workspaceRoot: string;
  onOpenFile?: (path: string) => void;
  style?: StyleProp<TextStyle>;
  textColor: string;
  children: React.ReactNode;
}

export function MarkdownFileLink({
  node,
  filePath,
  workspaceRoot,
  onOpenFile,
  style,
  textColor,
  children,
}: MarkdownFileLinkProps) {
  const href = typeof node.attributes.href === "string" ? node.attributes.href : "";
  const url = href.startsWith("//") ? "https:" + href : href;
  const external = /^(?:https?:|mailto:|tel:)/i.test(url);
  if (external && isWeb && !getIsElectron()) {
    // React Native Web renders Text with href as an inline anchor.
    const webLink = { href: url, hrefAttrs: { target: "_blank", rel: "noopener noreferrer" } };
    return (
      <Text {...webLink} style={style}>
        {children}
      </Text>
    );
  }

  const path = external ? null : resolveMarkdownFilePath(filePath, href, workspaceRoot);
  if (!external && (!path || !onOpenFile)) {
    // The pre-rendered children already carry the link color and underline.
    return <Text style={{ color: textColor }}>{plainLabel(node.children)}</Text>;
  }
  const activate = () => {
    if (path) onOpenFile?.(path);
    else void openExternalUrl(url);
  };
  // Inline Text with a link role renders as a span on web.
  const keyboard = isWeb && {
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key === "Enter" && !event.repeat) {
        event.preventDefault();
        event.stopPropagation();
        activate();
      }
    },
  };
  return (
    <Text accessibilityRole="link" style={style} onPress={activate} {...keyboard}>
      {children}
    </Text>
  );
}
