import { z } from "zod";
import type { ToolDef, ToolSpec } from "./types.js";

/** Kho tool theo tên; đăng ký trùng tên sẽ báo lỗi để tránh ghi đè ngẫm. */
export class ToolRegistry {
  private readonly tools = new Map<string, ToolDef>();

  /** Đăng ký một tool; ném lỗi nếu tên đã tồn tại. */
  register(tool: ToolDef): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool already registered: ${tool.name}`);
    }
    this.tools.set(tool.name, tool);
  }

  /** Lấy tool theo tên, không có thì trả undefined. */
  get(name: string): ToolDef | undefined {
    return this.tools.get(name);
  }

  /** Kiểm tra tool đã được đăng ký chưa. */
  has(name: string): boolean {
    return this.tools.has(name);
  }

  /** Danh sách tên tool theo thứ tự đăng ký. */
  names(): string[] {
    return [...this.tools.keys()];
  }

  /** Sinh danh sách ToolSpec gửi cho model, chuyển zod schema sang JSON Schema. */
  specs(): ToolSpec[] {
    // zod 4 có sẵn z.toJSONSchema để chuyển inputSchema sang JSON Schema cho model.
    return [...this.tools.values()].map((tool) => ({
      name: tool.name,
      description: tool.description,
      actionClass: tool.actionClass,
      inputSchema: z.toJSONSchema(tool.inputSchema),
    }));
  }
}
