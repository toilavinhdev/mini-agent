import type { Message } from "../model/types.js";

export class ConversationContext {
  private messages: Message[] = [];

  append(message: Message): void {
    this.messages.push(message);
  }

  snapshot(): Message[] {
    return [...this.messages];
  }

  clear(): void {
    this.messages = [];
  }

  get length(): number {
    return this.messages.length;
  }
}
