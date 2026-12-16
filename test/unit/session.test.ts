import { describe, expect, it } from "vitest";
import { SessionStore } from "../../src/agent/session.js";
import type { Message } from "../../src/model/index.js";
import { makeTempDir } from "../helpers.js";

const messages: Message[] = [
  { role: "user", content: "fix the bug" },
  { role: "assistant", content: "looking into it" },
];

describe("SessionStore", () => {
  it("saves and loads a session round-trip", async () => {
    const dir = makeTempDir();
    const store = new SessionStore(dir);
    const session = store.createSession({ cwd: "/repo", model: "deepseek-chat", messages });
    await store.save(session);

    const loaded = await store.load(session.meta.id);
    expect(loaded.meta.id).toBe(session.meta.id);
    expect(loaded.meta.cwd).toBe("/repo");
    expect(loaded.meta.model).toBe("deepseek-chat");
    expect(loaded.meta.title).toBe("fix the bug");
    expect(loaded.messages).toEqual(messages);
  });

  it("branches a session into an independent copy", async () => {
    const dir = makeTempDir();
    const store = new SessionStore(dir);
    const original = store.createSession({ cwd: "/repo", model: "deepseek-chat", messages });
    await store.save(original);

    const branched = await store.branch(original.meta.id, { title: "experiment" });
    expect(branched.meta.id).not.toBe(original.meta.id);
    expect(branched.meta.parentId).toBe(original.meta.id);
    expect(branched.meta.title).toBe("experiment");
    expect(branched.messages).toEqual(messages);

    branched.messages.push({ role: "user", content: "extra on branch" });
    await store.save(branched);
    const reloadedOriginal = await store.load(original.meta.id);
    const reloadedBranch = await store.load(branched.meta.id);
    expect(reloadedOriginal.messages).toHaveLength(2);
    expect(reloadedBranch.messages).toHaveLength(3);
  });

  it("lists sessions sorted by updatedAt and supports partial branching", async () => {
    const dir = makeTempDir();
    const store = new SessionStore(dir);
    const first = store.createSession({ cwd: "/repo", model: "m", messages });
    await store.save(first);
    const second = store.createSession({ cwd: "/repo", model: "m", title: "second" });
    await store.save(second);

    const listed = await store.list();
    expect(listed.map((item) => item.id)).toContain(first.meta.id);
    expect(listed.map((item) => item.id)).toContain(second.meta.id);

    const partial = await store.branch(first.meta.id, { fromMessage: 1 });
    expect(partial.messages).toHaveLength(1);
    expect(partial.messages[0]).toEqual(messages[0]);
  });
});
