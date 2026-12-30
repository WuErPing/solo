import { useMemo, useRef, useState, type ReactNode } from "react";
import { View, Text } from "react-native";
import { useUnistyles } from "react-native-unistyles";
import { useReaderFullscreen } from "./reader-focus";
import { ReaderSurface } from "./reader-surface";
import { ReaderFrame } from "./reader-frame";
import { DocumentTools } from "./document-tools";
import { parseViewport, type ReaderCommand } from "./reading-state";
import { readPosition, saveReading, useReadingStorage } from "./reading-storage";
import { useStableEvent } from "@/hooks/use-stable-event";
import type { PageEvent } from "./page-document";
import { styles } from "./preview-ui";

function useDocumentLayout(active: boolean) {
  const {full, toggle} = useReaderFullscreen(active);
  const [rotated, setRotated] = useState(false);
  return {
    full, rotated: full && rotated,
    toggle: () => { setRotated(false); toggle(); },
    rotate: () => { setRotated(!(full && rotated)); if (!full) toggle(); },
  };
}

interface TextProps {
  active: boolean;
  readingKey: string;
  blocks: string[];
  children: (input: { zoom: number; blocks: string[]; offset: number; scroll: (y: number) => void }) => ReactNode;
}

export function TextReader(props: TextProps) {
  const ready = useReadingStorage();
  return ready ? <TextDocument key={props.readingKey} {...props} /> : null;
}

function TextDocument({ active, readingKey, blocks, children }: TextProps) {
  const layout = useDocumentLayout(active);
  const [saved] = useState(() => readPosition(readingKey));
  const [zoom, setZoom] = useState(typeof saved?.zoom === "number" ? saved.zoom : 1);
  const [filter, setFilter] = useState("");
  const [offset, setOffset] = useState(saved?.y ?? 0);
  const search = (text: string) => {
    setOffset(text.trim() ? 0 : readPosition(readingKey)?.y ?? 0);
    setFilter(text);
  };
  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle ? blocks.filter(b => b.toLowerCase().includes(needle)) : blocks;
  }, [filter, blocks]);
  const scroll = (y: number) => {
    if (!active || filter) return;
    saveReading(readingKey, { x: 0, y, zoom, nested: [] });
  };
  const adjust = (value: number) => {
    setZoom(value);
    saveReading(readingKey, { x: 0, y: readPosition(readingKey)?.y ?? 0, zoom: value, nested: [] });
  };
  return <ReaderSurface full={layout.full} landscape={layout.rotated}>
    <View style={styles.page}>
      <DocumentTools {...layout} zoom={zoom} adjust={adjust} search={search} matches={shown.length} />
      {children({ zoom, blocks: shown, offset, scroll })}
    </View>
  </ReaderSurface>;
}

export function GraphicReader({ source, readingKey, active }: { source: string; readingKey: string; active: boolean }) {
  const layout = useDocumentLayout(active);
  const ready = useReadingStorage();
  const commands = useRef<((action: ReaderCommand) => void) | null>(null);
  const { theme } = useUnistyles();
  const [zoom, setZoom] = useState(1);
  const receive = useStableEvent((event: PageEvent) => {
    if (event.type !== "viewport") return;
    const viewport = parseViewport(event.text);
    if (viewport) setZoom(viewport.scale);
  });
  // An image data URL cannot inject markup or execute SVG scripts in the observer.
  const html = useMemo(() => {
    if (source.length > 2_000_000) return null;
    const data = encodeURIComponent(source);
    return '<style>body{margin:0;background:' + theme.colors.surface0 +
      '}img{width:100%;display:block}</style><img alt="SVG drawing" src="data:image/svg+xml,' + data + '">';
  }, [source, theme.colors.surface0]);
  return <ReaderSurface full={layout.full} landscape={layout.rotated}>
    <View style={styles.page} testID="svg-preview">
      <DocumentTools {...layout} zoom={zoom} adjust={value => commands.current?.({kind:"scale",value})} />
      {!html ? <Text style={styles.message}>Drawing exceeds the preview limit.</Text> :
        ready && active ? <ReaderFrame key={readingKey} readingKey={readingKey} html={html} scripts={false}
          commands={commands} onEvent={receive} scale={1} /> : null}
    </View>
  </ReaderSurface>;
}
