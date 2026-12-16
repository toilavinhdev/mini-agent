import type { Message } from "../model/types.js";

/** Lưu lịch sử hội thoại trung lập; model không giữ trạng thái nên mọi ngữ cảnh nằm ở đây. */
export class ConversationContext {
  private messages: Message[] = [];

  /** Thêm một message vào cuối lịch sử. */
  append(message: Message): void {
    this.messages.push(message);
  }

  /** Trả bản sao nông của lịch sử để tránh bên ngoài mutate mảng gốc. */
  snapshot(): Message[] {
    return [...this.messages];
  }

  /** Thay toàn bộ lịch sử (dùng khi compact hoặc mở lại session). */
  replace(messages: Message[]): void {
    this.messages = [...messages];
  }

  /** Xóa toàn bộ lịch sử hội thoại (dùng khi reset phiên). */
  clear(): void {
    this.messages = [];
  }

  get length(): number {
    return this.messages.length;
  }
}
