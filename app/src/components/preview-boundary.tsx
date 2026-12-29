import React from "react";
import { Text } from "react-native";

interface Props {
  source: string;
  children: React.ReactNode;
}

// A broken figure must not unmount the reader or adjacent paragraphs.
export class PreviewBoundary extends React.Component<Props, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidUpdate(prev: Props) {
    if (this.state.failed && prev.source !== this.props.source) this.setState({ failed: false });
  }
  render() {
    return this.state.failed ? <FigureSource source={this.props.source} /> : this.props.children;
  }
}

export function FigureSource({ source }: { source: string }) {
  return <Text selectable numberOfLines={8}>{source.length > 2048 ? source.slice(0, 2048) + "…" : source}</Text>;
}
