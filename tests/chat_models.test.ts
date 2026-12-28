import { describe, expect, it } from "vitest";
import { DiffbotClient } from "@diffbot/typescript";
import { AIMessageChunk, HumanMessage, SystemMessage, ToolMessage } from "@langchain/core/messages";
import { ChatDiffbot } from "../src/chat_models.js";
import { createMockFetch, sseResponse, type MockHandler } from "./helpers/mock-fetch.js";

const ASK_URL = "https://llm.diffbot.com/rag/v1/chat/completions";

const SSE_BODY =
  'data: {"choices": [{"delta": {"content": "Hello"}}]}\n' +
  'data: {"choices": [{"delta": {"content": ", "}}]}\n' +
  'data: {"choices": [{"delta": {"content": "world"}}]}\n' +
  "data: [DONE]\n";

function makeClient(handler: MockHandler): DiffbotClient {
  return new DiffbotClient({ token: "test-token", fetch: createMockFetch(handler) });
}

describe("ChatDiffbot identity", () => {
  it("reports its LangChain type and namespace", () => {
    const llm = new ChatDiffbot({ client: makeClient(() => sseResponse(SSE_BODY)) });
    expect(ChatDiffbot.lc_name()).toBe("ChatDiffbot");
    expect(llm.lc_namespace).toEqual(["langchain", "chat_models", "diffbot"]);
    expect(llm._llmType()).toBe("diffbot");
  });
});

describe("ChatDiffbot.stream", () => {
  it("yields chunks that join to the full streamed answer", async () => {
    const db = makeClient((req) => {
      expect(req.url).toBe(ASK_URL);
      expect(req.method).toBe("POST");
      return sseResponse(SSE_BODY);
    });
    const llm = new ChatDiffbot({ client: db });

    const parts: string[] = [];
    for await (const chunk of await llm.stream([new HumanMessage("hi")])) {
      if (chunk instanceof AIMessageChunk && typeof chunk.content === "string") {
        parts.push(chunk.content);
      }
    }
    expect(parts.join("")).toBe("Hello, world");
  });
});

describe("ChatDiffbot.invoke", () => {
  it("aggregates the stream into a single AIMessage", async () => {
    const db = makeClient(() => sseResponse(SSE_BODY));
    const llm = new ChatDiffbot({ client: db });

    const result = await llm.invoke([new HumanMessage("hi")]);

    expect(result.content).toBe("Hello, world");
  });
});

describe("ChatDiffbot message role mapping", () => {
  it("maps SystemMessage -> system and HumanMessage -> user on the wire", async () => {
    let body: string | undefined;
    const db = makeClient((req) => {
      body = req.body;
      return sseResponse(SSE_BODY);
    });
    const llm = new ChatDiffbot({ client: db });

    await llm.invoke([new SystemMessage("you are a bot"), new HumanMessage("hi")]);

    const payload = JSON.parse(body ?? "{}") as {
      messages: Array<{ role: string; content: string }>;
    };
    const roles = payload.messages.map((m) => m.role);
    expect(roles).toEqual(["system", "user"]);
    expect(payload.messages[0]!.content).toBe("you are a bot");
    expect(payload.messages[1]!.content).toBe("hi");
  });

  it("sends roles the endpoint does not know (tool, ...) as user turns", async () => {
    let body: string | undefined;
    const db = makeClient((req) => {
      body = req.body;
      return sseResponse(SSE_BODY);
    });
    const llm = new ChatDiffbot({ client: db });

    await llm.invoke([
      new HumanMessage("hi"),
      new ToolMessage({ content: "tool output", tool_call_id: "call-1" }),
    ]);

    const payload = JSON.parse(body ?? "{}") as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(payload.messages.map((m) => m.role)).toEqual(["user", "user"]);
    expect(payload.messages[1]!.content).toBe("tool output");
  });
});

describe("ChatDiffbot failure handling", () => {
  it.each([
    ["an empty stream", "data: [DONE]\n"],
    ["an error-only stream", 'data: {"error": {"message": "boom"}}\n'],
  ])("throws on %s", async (_label, body) => {
    const llm = new ChatDiffbot({ client: makeClient(() => sseResponse(body)) });
    await expect(llm.invoke("hi")).rejects.toThrow(/empty answer/);
    await expect(async () => {
      for await (const chunk of await llm.stream("hi")) void chunk;
    }).rejects.toThrow(/empty answer/);
  });

  it("sends text content blocks as plain text", async () => {
    let body: string | undefined;
    const db = makeClient((req) => {
      body = req.body;
      return sseResponse(SSE_BODY);
    });
    await new ChatDiffbot({ client: db }).invoke([
      new HumanMessage({ content: [{ type: "text", text: "hi" }] }),
    ]);
    expect(JSON.parse(body ?? "{}").messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it.each(["image_url", "audio", "file"])("rejects a %s block without a request", async (type) => {
    let calls = 0;
    const db = makeClient(() => {
      calls += 1;
      return sseResponse(SSE_BODY);
    });
    await expect(
      new ChatDiffbot({ client: db }).invoke([new HumanMessage({ content: [{ type }] })]),
    ).rejects.toThrow(/only accepts text/);
    expect(calls).toBe(0);
  });

  it("stops between chunks once the signal is aborted", async () => {
    const controller = new AbortController();
    const llm = new ChatDiffbot({ client: makeClient(() => sseResponse(SSE_BODY)) });
    const seen: unknown[] = [];
    await expect(async () => {
      for await (const chunk of await llm.stream("hi", { signal: controller.signal })) {
        seen.push(chunk.content);
        controller.abort();
      }
    }).rejects.toThrow();
    expect(seen).toHaveLength(1);
  });
});
