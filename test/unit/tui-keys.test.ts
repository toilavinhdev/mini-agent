import { describe, expect, it } from "vitest";
import {
  commitInput,
  createInputState,
  reduceKey,
  type InputState,
} from "../../src/ui/tui/keys.js";

/** Áp một keypress vào state và trả về state + action. */
function press(state: InputState, str: string | undefined, key = {}) {
  return reduceKey(state, str, key);
}

describe("TUI key reducer", () => {
  it("edits text with UTF-8 and cursor movement", () => {
    let state = createInputState();
    state = press(state, "x").state;
    state = press(state, "i").state;
    state = press(state, "n").state;
    expect(state.value).toBe("xin");
    expect(state.cursor).toBe(3);

    state = press(state, undefined, { name: "left" }).state;
    expect(state.cursor).toBe(2);
    state = press(state, "!").state;
    expect(state.value).toBe("xi!n");
    expect(state.cursor).toBe(3);

    // Ký tự tiếng Việt (UTF-8) được chèn đúng theo code point.
    state = press(state, "à").state;
    expect(state.value).toBe("xi!àn");

    state = press(state, undefined, { name: "backspace" }).state;
    expect(state.value).toBe("xi!n");
    // Sau backspace con trỏ đứng trước 'n'; Delete xóa ký tự tại con trỏ.
    state = press(state, undefined, { name: "delete" }).state;
    expect(state.value).toBe("xi!");
    expect(press(state, undefined, { name: "right" }).state.cursor).toBe(3);
    expect(press(state, undefined, { name: "left" }).state.cursor).toBe(2);
  });

  it("navigates history and restores draft", () => {
    let state = createInputState(["first", "second"]);
    state = press(state, undefined, { name: "up" }).state;
    expect(state.value).toBe("second");
    state = press(state, undefined, { name: "up" }).state;
    expect(state.value).toBe("first");
    state = press(state, undefined, { name: "down" }).state;
    expect(state.value).toBe("second");
    state = press(state, undefined, { name: "down" }).state;
    expect(state.value).toBe("");

    // Đang gõ draft thì Up lưu draft, Down cuối khôi phục draft.
    state = { ...state, value: "my draft", cursor: 8 };
    state = press(state, undefined, { name: "up" }).state;
    expect(state.value).toBe("second");
    state = press(state, undefined, { name: "down" }).state;
    expect(state.value).toBe("my draft");
  });

  it("maps control keys to actions", () => {
    const state = createInputState(["one", "two"]);
    expect(press(state, undefined, { name: "return" }).action.type).toBe("submit");
    expect(press(state, undefined, { name: "enter" }).action.type).toBe("submit");
    expect(press(state, "\x03", { name: "c", ctrl: true }).action.type).toBe("interrupt");
    expect(press(state, "\x04", { name: "d", ctrl: true }).action.type).toBe("exit");
    expect(press(state, "\x0c", { name: "l", ctrl: true }).action.type).toBe("redraw");
    expect(press(state, undefined, { name: "pageup" }).action.type).toBe("scroll_up");
    expect(press(state, undefined, { name: "pagedown" }).action.type).toBe("scroll_down");
    expect(press(state, undefined, { name: "home" }).action.type).toBe("scroll_top");
    expect(press(state, undefined, { name: "end" }).action.type).toBe("scroll_bottom");
    expect(press(state, undefined, { name: "escape" }).action.type).toBe("none");
  });

  it("ignores control characters in printable input", () => {
    const state = press(createInputState(), "\x1b").state;
    expect(state.value).toBe("");
    const state2 = press(createInputState(), "\x03", { name: "c", ctrl: true }).state;
    expect(state2.value).toBe("");
  });

  it("commits non-empty input to history without duplicates", () => {
    let state = createInputState();
    state = press(state, "a").state;
    state = press(state, "b").state;
    let committed = commitInput(state);
    expect(committed.value).toBe("");
    expect(committed.history).toEqual(["ab"]);
    expect(committed.historyIndex).toBe(1);

    committed = { ...committed, value: "ab" };
    committed = commitInput(committed);
    expect(committed.history).toEqual(["ab"]);

    const empty = commitInput({ ...createInputState(["ab"]), value: "   " });
    expect(empty.history).toEqual(["ab"]);
  });
});
