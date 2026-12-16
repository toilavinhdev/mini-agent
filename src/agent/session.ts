// Lưu/đọc/tách nhánh phiên làm việc dạng JSONL: dòng đầu là metadata, sau đó là message.
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Message } from "../model/types.js";

export interface SessionMeta {
  version: 1;
  id: string;
  createdAt: string;
  updatedAt: string;
  cwd: string;
  model: string;
  title?: string;
  parentId?: string;
}

export interface Session {
  meta: SessionMeta;
  messages: Message[];
  filePath: string;
}

export interface SessionSummary {
  id: string;
  updatedAt: string;
  title?: string;
  model: string;
}

export interface CreateSessionOptions {
  cwd: string;
  model: string;
  title?: string;
  parentId?: string;
  messages?: Message[];
}

/** Sinh id phiên ngắn, sắp xếp được theo thời gian và gần như không trùng. */
function generateSessionId(): string {
  return `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
}

/** Tạo title ngắn từ nội dung user đầu tiên nếu người dùng không truyền. */
function deriveTitle(messages: Message[]): string | undefined {
  const firstUser = messages.find((message) => message.role === "user");
  if (!firstUser || firstUser.role !== "user") {
    return undefined;
  }
  const text = firstUser.content.replace(/\s+/g, " ").trim();
  return text.length > 60 ? `${text.slice(0, 60)}...` : text;
}

/**
 * Quản lý thư mục phiên JSONL. Mỗi phiên là một file `<id>.jsonl`;
 * lưu toàn bộ file (meta + messages) để đơn giản và dễ tách nhánh.
 */
export class SessionStore {
  readonly directory: string;

  /** Nhận thư mục lưu phiên; thư mục được tạo khi lưu file đầu tiên. */
  constructor(directory: string) {
    this.directory = directory;
  }

  /** Đường dẫn file của một phiên theo id. */
  filePath(id: string): string {
    return join(this.directory, `${id}.jsonl`);
  }

  /** Tạo phiên mới trong bộ nhớ (chưa ghi đĩ cho tới khi gọi `save`). */
  createSession(options: CreateSessionOptions): Session {
    const now = new Date().toISOString();
    const messages = options.messages ?? [];
    const title = options.title ?? deriveTitle(messages);
    const meta: SessionMeta = {
      version: 1,
      id: generateSessionId(),
      createdAt: now,
      updatedAt: now,
      cwd: options.cwd,
      model: options.model,
      ...(title ? { title } : {}),
      ...(options.parentId ? { parentId: options.parentId } : {}),
    };
    return { meta, messages: [...messages], filePath: this.filePath(meta.id) };
  }

  /** Ghi phiên ra JSONL: dòng meta (cập nhật updatedAt) rồi từng message. */
  async save(session: Session): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    session.meta.updatedAt = new Date().toISOString();
    session.filePath = this.filePath(session.meta.id);
    const lines = [
      JSON.stringify({ type: "meta", ...session.meta }),
      ...session.messages.map((message) => JSON.stringify({ type: "message", message })),
    ];
    await writeFile(session.filePath, `${lines.join("\n")}\n`, "utf8");
  }

  /** Đọc phiên theo id; ném lỗi nếu file không tồn tại hoặc meta hỏng. */
  async load(id: string): Promise<Session> {
    const filePath = this.filePath(id);
    const raw = await readFile(filePath, "utf8");
    let meta: SessionMeta | undefined;
    const messages: Message[] = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) {
        continue;
      }
      const entry = JSON.parse(line) as {
        type?: string;
        message?: Message;
        [key: string]: unknown;
      };
      if (entry.type === "meta") {
        const { type: _type, ...rest } = entry;
        meta = rest as unknown as SessionMeta;
      } else if (entry.type === "message" && entry.message) {
        messages.push(entry.message);
      }
    }
    if (!meta) {
      throw new Error(`Invalid session file (missing meta): ${filePath}`);
    }
    return { meta, messages, filePath };
  }

  /** Liệt kê các phiên trong thư mục, mới cập nhật trước. */
  async list(): Promise<SessionSummary[]> {
    let names: string[];
    try {
      names = await readdir(this.directory);
    } catch {
      return [];
    }
    const summaries: SessionSummary[] = [];
    for (const name of names) {
      if (!name.endsWith(".jsonl")) {
        continue;
      }
      const id = name.slice(0, -".jsonl".length);
      try {
        const session = await this.load(id);
        summaries.push({
          id: session.meta.id,
          updatedAt: session.meta.updatedAt,
          model: session.meta.model,
          ...(session.meta.title ? { title: session.meta.title } : {}),
        });
      } catch {
        // Bỏ qua file hỏng để danh sách phiên vẫn dùng được.
      }
    }
    summaries.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    return summaries;
  }

  /**
   * Tách nhánh phiên: nếu truyền id thì copy từ phiên đã lưu (tới `fromMessage`),
   * nếu truyền Session thì copy từ trạng thái hiện tại. Nhánh mới lưu độc lập.
   */
  async branch(
    source: string | Session,
    options: { fromMessage?: number; title?: string } = {},
  ): Promise<Session> {
    const original = typeof source === "string" ? await this.load(source) : source;
    const messages =
      options.fromMessage === undefined
        ? [...original.messages]
        : original.messages.slice(0, options.fromMessage);
    const branched = this.createSession({
      cwd: original.meta.cwd,
      model: original.meta.model,
      parentId: original.meta.id,
      messages,
      ...(options.title ? { title: options.title } : {}),
    });
    await this.save(branched);
    return branched;
  }
}
