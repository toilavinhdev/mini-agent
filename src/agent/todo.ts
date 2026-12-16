// Todo list trong phiên làm việc: tool `todo_write` cập nhật danh sách và trạng thái.
import { z } from "zod";
import type { ToolDef } from "../tools/types.js";

export type TodoStatus = "pending" | "in_progress" | "completed";

export interface TodoItem {
  content: string;
  status: TodoStatus;
}

/** Kho todo trong bộ nhớ của một phiên; tool và CLI cùng đọc/ghi qua instance này. */
export class TodoStore {
  private items: TodoItem[] = [];

  /** Thay toàn bộ danh sách todo bằng bản mới. */
  update(items: TodoItem[]): void {
    this.items = items.map((item) => ({ ...item }));
  }

  /** Trả bản sao danh sách todo hiện tại. */
  list(): TodoItem[] {
    return this.items.map((item) => ({ ...item }));
  }

  /** Render todo dạng markdown checkbox để trả cho model/CLI. */
  render(): string {
    if (this.items.length === 0) {
      return "(no todos)";
    }
    return this.items
      .map((item) => {
        const marker =
          item.status === "completed" ? "x" : item.status === "in_progress" ? "~" : " ";
        return `- [${marker}] ${item.content}`;
      })
      .join("\n");
  }
}

const todoItemSchema = z
  .object({
    content: z.string().min(1),
    status: z.enum(["pending", "in_progress", "completed"]),
  })
  .strict();

const todoWriteSchema = z
  .object({
    todos: z.array(todoItemSchema),
  })
  .strict();

/**
 * Tạo tool `todo_write`. Tool chỉ sửa metadata kế hoạch trong phiên (không đụng
 * filesystem/mạng) nên xếp actionClass "read" để dùng được cả trong plan mode.
 */
export function createTodoTool(store: TodoStore): ToolDef<z.infer<typeof todoWriteSchema>> {
  return {
    name: "todo_write",
    description:
      "Replace the session todo list. Each item has content and status: pending|in_progress|completed.",
    actionClass: "read",
    inputSchema: todoWriteSchema,
    /** Mô tả ngắn cho prompt permission/UI. */
    describe(input) {
      return `Update todo list (${input.todos.length} items)`;
    },
    /** Cập nhật store và trả lại danh sách dạng markdown để model thấy trạng thái mới. */
    execute(input) {
      store.update(input.todos);
      return { content: store.render(), meta: { count: input.todos.length } };
    },
  };
}
