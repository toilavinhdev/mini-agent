// Xử lý phím thuần cho input TUI: soạn text, history, điều hướng cuộn và các phím tắt.

export interface TuiKey {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  sequence?: string;
}

export interface InputState {
  value: string;
  /** Vị trí con trỏ theo code point. */
  cursor: number;
  history: string[];
  /** history.length = chưa duyệt history (đang gõ draft). */
  historyIndex: number;
  draft: string;
}

export type KeyAction =
  | { type: "submit" }
  | { type: "interrupt" }
  | { type: "exit" }
  | { type: "redraw" }
  | { type: "scroll_up" }
  | { type: "scroll_down" }
  | { type: "scroll_top" }
  | { type: "scroll_bottom" }
  | { type: "none" };

export interface KeyResult {
  state: InputState;
  action: KeyAction;
}

/** Tạo input state rỗng với history cho trước. */
export function createInputState(history: string[] = []): InputState {
  return {
    value: "",
    cursor: 0,
    history: [...history],
    historyIndex: history.length,
    draft: "",
  };
}

/** Lưu input hiện tại vào history (nếu khác rỗng) và reset input rỗng. */
export function commitInput(state: InputState): InputState {
  const value = state.value;
  const history =
    value.trim().length > 0 && state.history.at(-1) !== value
      ? [...state.history, value]
      : [...state.history];
  return createInputState(history);
}

/** Chèn text tại vị trí con trỏ (theo code point để không tách ký tự UTF-8). */
function insertText(state: InputState, text: string): InputState {
  const chars = Array.from(state.value);
  const inserted = Array.from(text);
  const cursor = Math.max(0, Math.min(state.cursor, chars.length));
  chars.splice(cursor, 0, ...inserted);
  return { ...state, value: chars.join(""), cursor: cursor + inserted.length };
}

/** Xóa ký tự trước con trỏ (Backspace). */
function backspace(state: InputState): InputState {
  if (state.cursor <= 0) {
    return state;
  }
  const chars = Array.from(state.value);
  chars.splice(state.cursor - 1, 1);
  return { ...state, value: chars.join(""), cursor: state.cursor - 1 };
}

/** Xóa ký tự tại vị trí con trỏ (Delete). */
function deleteAtCursor(state: InputState): InputState {
  const chars = Array.from(state.value);
  if (state.cursor >= chars.length) {
    return state;
  }
  chars.splice(state.cursor, 1);
  return { ...state, value: chars.join("") };
}

/** Duyệt history theo hướng lên; lần đầu lưu draft hiện tại. */
function historyUp(state: InputState): InputState {
  if (state.history.length === 0) {
    return state;
  }
  let index = state.historyIndex;
  let draft = state.draft;
  if (index >= state.history.length) {
    draft = state.value;
    index = state.history.length - 1;
  } else if (index > 0) {
    index -= 1;
  } else {
    return state;
  }
  const value = state.history[index] ?? "";
  return { ...state, value, cursor: Array.from(value).length, historyIndex: index, draft };
}

/** Duyệt history theo hướng xuống; hết history thì khôi phục draft. */
function historyDown(state: InputState): InputState {
  if (state.historyIndex >= state.history.length) {
    return state;
  }
  const index = state.historyIndex + 1;
  if (index >= state.history.length) {
    return {
      ...state,
      value: state.draft,
      cursor: Array.from(state.draft).length,
      historyIndex: state.history.length,
    };
  }
  const value = state.history[index] ?? "";
  return { ...state, value, cursor: Array.from(value).length, historyIndex: index };
}

/** Kiểm tra text có phải ký tự in được (không phải control char). */
function isPrintable(text: string | undefined): text is string {
  if (!text || text.length === 0) {
    return false;
  }
  return Array.from(text).every((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code >= 0x20 && code !== 0x7f;
  });
}

/**
 * Giảm phím thành action + input state mới:
 * - Ctrl+C interrupt, Ctrl+D exit, Ctrl+L redraw.
 * - PgUp/PgDn/Home/End cuộn viewport.
 * - Enter submit; Backspace/Delete/Left/Right sửa input; Up/Down history.
 */
export function reduceKey(state: InputState, str: string | undefined, key: TuiKey = {}): KeyResult {
  if (key.ctrl && key.name === "c") {
    return { state, action: { type: "interrupt" } };
  }
  if (key.ctrl && key.name === "d") {
    return { state, action: { type: "exit" } };
  }
  if (key.ctrl && key.name === "l") {
    return { state, action: { type: "redraw" } };
  }

  switch (key.name) {
    case "pageup":
      return { state, action: { type: "scroll_up" } };
    case "pagedown":
      return { state, action: { type: "scroll_down" } };
    case "home":
      return { state, action: { type: "scroll_top" } };
    case "end":
      return { state, action: { type: "scroll_bottom" } };
    case "up":
      return { state: historyUp(state), action: { type: "none" } };
    case "down":
      return { state: historyDown(state), action: { type: "none" } };
    case "return":
    case "enter":
      return { state, action: { type: "submit" } };
    case "escape":
      return { state, action: { type: "none" } };
    case "backspace":
      return { state: backspace(state), action: { type: "none" } };
    case "delete":
      return { state: deleteAtCursor(state), action: { type: "none" } };
    case "left":
      return {
        state: { ...state, cursor: Math.max(0, state.cursor - 1) },
        action: { type: "none" },
      };
    case "right": {
      const max = Array.from(state.value).length;
      return {
        state: { ...state, cursor: Math.min(max, state.cursor + 1) },
        action: { type: "none" },
      };
    }
    default:
      break;
  }

  if (!key.ctrl && !key.meta && isPrintable(str)) {
    return { state: insertText(state, str), action: { type: "none" } };
  }
  return { state, action: { type: "none" } };
}
