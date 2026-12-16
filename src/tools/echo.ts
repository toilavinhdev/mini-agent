import { z } from "zod";
import type { ToolDef } from "./types.js";

const echoInputSchema = z
  .object({
    text: z.string(),
  })
  .strict();

export const echoTool: ToolDef<z.infer<typeof echoInputSchema>> = {
  name: "echo",
  description: "Return the provided text unchanged. Used for testing.",
  actionClass: "read",
  inputSchema: echoInputSchema,
  execute(input) {
    return { content: input.text };
  },
};
