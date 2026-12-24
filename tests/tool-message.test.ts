/*
  On @langchain/core 1.0.0-1.2.0 an array of objects returned by a tool was
  passed on as message content blocks, so Claude received nothing. CI runs this
  at the peer floor as well as at the locked version.
*/

import { describe, expect, it } from "vitest";
import { DiffbotClient } from "@diffbot/typescript";
import { ToolMessage } from "@langchain/core/messages";
import { DiffbotDQLProbeTool } from "../src/tools/dql-probe.js";
import { DiffbotWebSearchTool } from "../src/tools/web-search.js";
import { createMockFetch, jsonResponse } from "./helpers/mock-fetch.js";

const client = new DiffbotClient({
  token: "test-token",
  fetch: createMockFetch((req) =>
    req.url.endsWith("/web_search")
      ? jsonResponse({ search_results: [{ title: "Result title" }] })
      : jsonResponse({ hits: 4321 }),
  ),
});

describe("tool results reach the model as text", () => {
  it.each([
    [new DiffbotWebSearchTool({ client }), { text: "q" }, "Result title"],
    [new DiffbotDQLProbeTool({ client }), { queries: ["type:Person"] }, "4321"],
  ])("$name", async (tool, args, expected) => {
    const message: unknown = await (tool as DiffbotWebSearchTool).invoke({
      name: tool.name,
      args: args as { text: string },
      id: "call-1",
      type: "tool_call",
    });
    expect(message).toBeInstanceOf(ToolMessage);
    const { content } = message as ToolMessage;
    expect(typeof content).toBe("string");
    expect(content).toContain(expected);
  });
});
