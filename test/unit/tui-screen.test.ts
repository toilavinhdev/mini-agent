import { describe, expect, it } from "vitest";
import {
  MIN_TUI_HEIGHT,
  MIN_TUI_WIDTH,
  buildScreen,
  fitLine,
  formatHeader,
  visibleWidth,
  wrapLine,
  type TuiScreenState,
} from "../../src/ui/tui/screen.js";

/** Tạo state màn hình 80x24 mặc định cho test layout. */
function makeState(overrides: Partial<TuiScreenState> = {}): TuiScreenState {
  return {
    width: 80,
    height: 24,
    header: {
      model: "deepseek-chat",
      workspace: "/repo",
      git: { branch: "master", dirty: true },
      planMode: false,
      costUsd: 0.0123,
      contextTokens: 1200,
      maxContextTokens: 100000,
    },
    outputLines: ["hello"],
    status: { phase: "idle", text: "" },
    input: { value: "", cursor: 0 },
    color: false,
    ...overrides,
  };
}

describe("TUI screen helpers", () => {
  it("fits and wraps lines by visible width", () => {
    expect(visibleWidth("\x1b[36mabc\x1b[0m")).toBe(3);
    expect(fitLine("hello", 8)).toBe("hello   ");
    expect(fitLine("hello world", 8)).toBe("hello w…");
    expect(wrapLine("abcdef", 4)).toEqual(["abcd", "ef"]);
    expect(wrapLine("a\n\nb", 4)).toEqual(["a", "", "b"]);
  });

  it("wraps and fits ANSI-styled lines without counting escape codes", () => {
    const wrapped = wrapLine("\x1b[1mabcdef\x1b[0m", 4);
    expect(wrapped).toHaveLength(2);
    expect(visibleWidth(wrapped[0] ?? "")).toBe(4);
    expect(visibleWidth(wrapped[1] ?? "")).toBe(2);
    // eslint-disable-next-line no-control-regex
    expect((wrapped[0] ?? "").replace(/\x1b\[[0-9;]*m/g, "")).toBe("abcd");
    // eslint-disable-next-line no-control-regex
    expect((wrapped[1] ?? "").replace(/\x1b\[[0-9;]*m/g, "")).toBe("ef");

    const fitted = fitLine("\x1b[1mhello world\x1b[0m", 8);
    expect(visibleWidth(fitted)).toBe(8);
    // eslint-disable-next-line no-control-regex
    expect(fitted.replace(/\x1b\[[0-9;]*m/g, "")).toBe("hello w…");
  });

  it("formats header with model, git, plan, cost and context", () => {
    const header = formatHeader(makeState().header);
    expect(header).toContain("model=deepseek-chat");
    expect(header).toContain("git=master*");
    expect(header).toContain("plan=OFF");
    expect(header).toContain("cost=$0.0123");
    expect(header).toContain("ctx=1200/100000");
  });
});

describe("buildScreen", () => {
  it("builds a full 80x24 frame with header, viewport, status and input", () => {
    const state = makeState({
      outputLines: [
        "hello",
        "a long line that will be wrapped across the width of the screen for testing",
      ],
      input: { value: "xin chào", cursor: 8 },
      status: { phase: "model", text: "model step 2" },
    });
    const screen = buildScreen(state);
    expect(screen.lines).toHaveLength(24);
    for (const line of screen.lines) {
      expect(visibleWidth(line)).toBe(80);
    }
    expect(screen.lines[0]).toContain("mini-agent");
    expect(screen.lines[1]).toContain("─");
    expect(screen.lines[22]).toContain("model step 2");
    expect(screen.lines[23]).toContain("> xin chào");
    expect(screen.cursor).toEqual({ row: 23, col: 10 });
  });

  it("reserves space for approval panel with preview and hint", () => {
    const state = makeState({
      approval: {
        summary: "Edit src/app.ts",
        preview: "--- a/src/app.ts\n+++ b/src/app.ts\n-old\n+new",
      },
    });
    const screen = buildScreen(state);
    const text = screen.lines.join("\n");
    expect(text).toContain("Permission required: Edit src/app.ts");
    expect(text).toContain("-old");
    expect(text).toContain("+new");
    expect(text).toContain("[y] allow");
    expect(screen.lines).toHaveLength(24);
    for (const line of screen.lines) {
      expect(visibleWidth(line)).toBe(80);
    }
  });

  it("scrolls viewport and reports maxScrollOffset", () => {
    const outputLines = Array.from({ length: 40 }, (_, index) => `line-${index}`);
    const bottom = buildScreen(makeState({ outputLines, scrollOffset: 0 }));
    expect(bottom.maxScrollOffset).toBeGreaterThan(0);
    expect(bottom.lines.join("\n")).toContain("line-39");

    const scrolled = buildScreen(makeState({ outputLines, scrollOffset: 5 }));
    expect(scrolled.lines.join("\n")).not.toContain("line-39");
    expect(scrolled.lines[22]).toContain("scroll ↑5");
  });

  it("linearly adapts to resize down to minimum, and reports too small terminal", () => {
    const resized = buildScreen(makeState({ width: 60, height: 12 }));
    expect(resized.lines).toHaveLength(12);
    for (const line of resized.lines) {
      expect(visibleWidth(line)).toBe(60);
    }

    const tooSmall = buildScreen(makeState({ width: 30, height: 8 }));
    expect(tooSmall.lines).toHaveLength(8);
    expect(tooSmall.lines[0]).toContain(`min ${MIN_TUI_WIDTH}x${MIN_TUI_HEIGHT}`);
  });

  it("windows long input horizontally around the cursor", () => {
    const input = { value: "x".repeat(100), cursor: 100 };
    const screen = buildScreen(makeState({ input }));
    expect(screen.lines[23]).toContain(">");
    expect(screen.cursor.col).toBeLessThan(80);
    expect(screen.cursor.row).toBe(23);
  });

  it("supports ANSI colors without changing layout width", () => {
    const colored = buildScreen(makeState({ color: true }));
    expect(colored.lines[0]).toContain("\x1b[36m");
    for (const line of colored.lines) {
      expect(visibleWidth(line)).toBe(80);
    }
  });

  it("shows slash-command suggestions above the input with selection marker", () => {
    const screen = buildScreen(
      makeState({
        height: 16,
        suggestions: {
          items: [
            { name: "help", description: "Show this help" },
            { name: "plan", description: "Toggle plan mode" },
            { name: "cost", description: "Show cost" },
          ],
          selectedIndex: 1,
        },
      }),
    );
    const text = screen.lines.join("\n");
    expect(text).toContain("  /help");
    expect(text).toContain("> /plan");
    expect(text).toContain("Toggle plan mode");
    expect(text).toContain("  /cost");
    expect(screen.lines).toHaveLength(16);
    for (const line of screen.lines) {
      expect(visibleWidth(line)).toBe(80);
    }
  });

  it("windows tall suggestion lists around the selected item and caps height", () => {
    const items = Array.from({ length: 12 }, (_, index) => ({
      name: `cmd${index}`,
      description: `desc ${index}`,
    }));
    const screen = buildScreen(
      makeState({
        height: 12,
        suggestions: { items, selectedIndex: 10 },
      }),
    );
    const text = screen.lines.join("\n");
    expect(text).toContain("> /cmd10");
    expect(text).not.toContain("  /cmd0 ");
    expect(screen.lines).toHaveLength(12);
  });
});
