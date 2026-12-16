import { z } from "zod";
import type { ToolDef } from "./types.js";

const echoInputSchema = z
  .object({
    text: z.string(),
  })
  .strict();

// Tool giả dùng trong test loop; thuộc nhóm read để luôn được phép.
export const echoTool: ToolDef<z.infer<typeof echoInputSchema>> = {
  name: "echo",
  description: "Return the provided text unchanged. Used for testing.",
  actionClass: "read",
  inputSchema: echoInputSchema,
  /** Trả lại đúng text nhận được. */
  execute(input) {
    return { content: input.text };
  },
};
