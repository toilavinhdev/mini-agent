// Định nghĩa lệnh mở rộng của UI (TUI dùng chung command registry với CLI wiring).
export interface UiCommand {
  name: string;
  description: string;
  run(args: string): Promise<void> | void;
}
