// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReaderFrame } from "./reader-frame";
import type { FrameProps } from "./page-document";

vi.mock("expo-crypto", () => ({ getRandomBytes: () => new Uint8Array(16) }));
vi.mock("react-native-unistyles", () => ({ useUnistyles: () => ({ theme: {colors:{}} }) }));
vi.mock("./reading-storage", () => ({ readPosition: () => undefined, saveReading: vi.fn() }));
vi.mock("./page-frame", () => ({
  PageFrame: ({ onFailure }: FrameProps) => <button onClick={onFailure}>Simulate crash</button>,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("recreates the renderer twice, then waits for an explicit retry", () => {
  vi.useFakeTimers();
  render(<ReaderFrame readingKey="test" html="<p>hello</p>" scripts={false} scale={1}
    commands={{current:null}} onEvent={vi.fn()} />);
  for (const delay of [400, 1200]) {
    fireEvent.click(screen.getByText("Simulate crash"));
    expect(screen.getByText("Restoring preview…")).toBeDefined();
    act(() => vi.advanceTimersByTime(delay));
  }
  fireEvent.click(screen.getByText("Simulate crash"));
  act(() => vi.advanceTimersByTime(60000));
  expect(screen.queryByText("Simulate crash")).toBeNull();
  fireEvent.click(screen.getByText("Retry preview"));
  expect(screen.getByText("Simulate crash")).toBeDefined();
});
