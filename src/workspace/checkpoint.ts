// Checkpoint theo turn cho các file agent ghi/sửa để hỗ trợ rollback (không đụng lệnh shell).
// Đặt ở workspace để cả loop và executor dùng chung mà không tạo phụ thuộc vòng.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

interface FileSnapshot {
  existed: boolean;
  content?: Buffer;
}

export interface RollbackResult {
  restored: string[];
}

/**
 * Lưu trạng thái gốc của file trước lần đầu bị agent sửa trong một turn.
 * Rollback khôi phục file cũ hoặc xóa file mới tạo; không hoàn tác tác động của bash.
 */
export class CheckpointManager {
  private current = new Map<string, FileSnapshot>();
  private last = new Map<string, FileSnapshot>();

  /** Bắt đầu turn mới: checkpoint của turn trước trở thành `last` để rollback. */
  beginTurn(): void {
    if (this.current.size > 0) {
      this.last = this.current;
    }
    this.current = new Map();
  }

  /** Lưu snapshot đầu tiên của file trong turn hiện tại (các lần sửa sau bỏ qua). */
  capture(absolutePath: string): void {
    if (this.current.has(absolutePath)) {
      return;
    }
    if (existsSync(absolutePath)) {
      try {
        this.current.set(absolutePath, {
          existed: true,
          content: readFileSync(absolutePath),
        });
      } catch {
        // Không đọc được file (ví dụ là thư mục): bỏ qua capture, tool sẽ báo lỗi.
      }
    } else {
      this.current.set(absolutePath, { existed: false });
    }
  }

  /** Có checkpoint để rollback không (turn hiện tại vừa xong hoặc turn trước). */
  hasRollback(): boolean {
    return this.current.size > 0 || this.last.size > 0;
  }

  /** Khôi phục file về trạng thái trước turn gần nhất; trả danh sách path đã xử lý. */
  rollbackLast(): RollbackResult {
    // Turn vừa chạy xong chưa bị beginTurn kế tiếp đẩy sang `last`, nên ưu tiên `current`.
    const target = this.current.size > 0 ? this.current : this.last;
    const restored: string[] = [];
    for (const [absolutePath, snapshot] of target) {
      if (snapshot.existed && snapshot.content) {
        writeFileSync(absolutePath, snapshot.content);
      } else if (!snapshot.existed) {
        rmSync(absolutePath, { force: true });
      }
      restored.push(absolutePath);
    }
    if (target === this.current) {
      this.current = new Map();
    } else {
      this.last = new Map();
    }
    return { restored };
  }
}
