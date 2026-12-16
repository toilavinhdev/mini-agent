import type { ZodType } from "zod";
import type { ActionClass } from "../config/schema.js";
import type { Logger } from "../logging/index.js";

export type ToolCall = {
  id: string;
  name: string;
  arguments: unknown;
};

export type ToolResult = {
  toolCallId: string;
  status: "ok" | "error" | "denied" | "cancelled";
  content: string;
  truncated?: boolean;
  meta?: Record<string, unknown>;
};

export type ToolSpec = {
  name: string;
  description: string;
  inputSchema: unknown;
  actionClass: ActionClass;
};

export type ToolCtx = {
  workspaceRoot: string;
  signal?: AbortSignal;
  logger: Logger;
};

export type ToolOutput = {
  content: string;
  meta?: Record<string, unknown>;
};

export interface ToolDef<I = unknown> {
  name: string;
  description: string;
  actionClass: ActionClass;
  inputSchema: ZodType<I>;
  describe?(input: I): string;
  preview?(input: I, ctx: ToolCtx): Promise<string> | string;
  execute(input: I, ctx: ToolCtx): Promise<ToolOutput> | ToolOutput;
}
