// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Keyboard } from "react-native";
import { SearchBar } from "./reader-controls";

vi.mock("@/constants/platform", () => ({isWeb: false}));
vi.mock("lucide-react-native", () => ({ArrowUp: null, ArrowDown: null, X: null}));
vi.mock("@/attachments/service", () => ({}));
vi.mock("./capture-preview", () => ({}));
vi.mock("react-native-unistyles", () => ({useUnistyles: () => ({theme:{colors:{}}})}));
vi.mock("./preview-ui", () => ({
  styles: {},
  Tool: ({label, onPress}: { label: string; onPress: () => void }) => <button onClick={onPress}>{label}</button>,
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("dismisses the native keyboard when stepping to a match below it", () => {
  const dismiss = vi.spyOn(Keyboard, "dismiss").mockImplementation(() => {});
  const send = vi.fn();
  render(<SearchBar commands={{current:send}} matches="1/3" close={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Search text"), {target:{value:"marker"}});
  expect(dismiss).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Next match"));
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({kind:"find",query:"marker",step:1});
});
