import { DiffbotClient } from "@diffbot/typescript";
import { describe, expect, it } from "vitest";
import {
  DiffbotKnowledgeGraphTool,
  type DiffbotKnowledgeGraphToolFields,
} from "../../src/tools/knowledge-graph.js";
import { createMockFetch, jsonResponse, type MockHandler } from "../helpers/mock-fetch.js";

function toolWith(handler: MockHandler): DiffbotKnowledgeGraphTool {
  return new DiffbotKnowledgeGraphTool({
    client: new DiffbotClient({ token: "test-token", fetch: createMockFetch(handler) }),
  });
}

describe("DiffbotKnowledgeGraphTool", () => {
  it("identifies itself as a Diffbot tool", () => {
    const tool = toolWith(() => jsonResponse({}));
    expect(DiffbotKnowledgeGraphTool.lc_name()).toBe("DiffbotKnowledgeGraphTool");
    expect(tool.name).toBe("diffbot_knowledge_graph");
    expect(tool.description.length).toBeGreaterThan(0);
    expect(tool.lc_namespace).toEqual(["langchain", "tools", "diffbot"]);
  });

  it("returns the raw response body", async () => {
    const body = { hits: 42, data: [{ score: 1.0, entity: { id: "E1", name: "Acme" } }] };
    const tool = toolWith(() => jsonResponse(body));

    const out = await tool.invoke({ query: "type:Organization", size: 1 });
    expect(out).toEqual(body);
    expect(out.hits).toBe(42);
  });

  it("sends query, size, from and filter on the wire", async () => {
    const tool = toolWith((req) => {
      expect(req.url).toBe("https://kg.diffbot.com/kg/v3/dql");
      expect(req.json?.query).toBe("type:Organization");
      expect(req.json?.size).toBe(5);
      expect(req.json?.from).toBe(20);
      expect(req.json?.filter).toBe("nbEmployees>100");
      return jsonResponse({ data: [] });
    });

    await tool.invoke({
      query: "type:Organization",
      size: 5,
      from: 20,
      filter: "nbEmployees>100",
    });
  });

  it("defaults to size 10 and omits from and filter", async () => {
    const tool = toolWith((req) => {
      expect(req.json?.size).toBe(10);
      expect(req.json?.from).toBeUndefined();
      expect(req.json?.filter).toBeUndefined();
      return jsonResponse({ data: [] });
    });

    await tool.invoke({ query: "type:Organization" });
  });
});

describe("DiffbotKnowledgeGraphTool limits", () => {
  it.each([{ size: 0 }, { size: 101 }, { from: -1 }])(
    "rejects %j without sending anything",
    async (input) => {
      let calls = 0;
      const tool = toolWith(() => {
        calls += 1;
        return jsonResponse({ data: [] });
      });
      await expect(tool.invoke({ query: "q", ...input })).rejects.toThrow(/schema/);
      expect(calls).toBe(0);
    },
  );

  it.each([{ size: 1 }, { size: 100 }, { from: 0 }])("accepts %j", async (input) => {
    const tool = toolWith(() => jsonResponse({ data: [] }));
    await expect(tool.invoke({ query: "q", ...input })).resolves.toEqual({ data: [] });
  });

  const hit = (id: string) => ({
    score: 1,
    entity: { id, name: id, blob: "x".repeat(400) },
    entity_ctx: {},
  });

  function capped(fields: Partial<DiffbotKnowledgeGraphToolFields>, data: unknown[]) {
    return new DiffbotKnowledgeGraphTool({
      ...fields,
      client: new DiffbotClient({
        token: "test-token",
        fetch: createMockFetch(() => jsonResponse({ hits: 3, data })),
      }),
    });
  }

  it("projects entities to `fields`, keeping the score", async () => {
    const out = await capped({ fields: ["name"] }, [hit("E1"), { id: "E2", name: "flat" }]).invoke({
      query: "q",
    });
    expect(out.data).toEqual([{ score: 1, entity: { name: "E1" } }, { entity: { name: "flat" } }]);
  });

  it("drops whole hits past maxOutputChars", async () => {
    const out = await capped({ maxOutputChars: 1_000 }, [hit("E1"), hit("E2"), hit("E3")]).invoke({
      query: "q",
    });
    expect(out).toEqual({ hits: 3, data: [hit("E1"), hit("E2")], truncated: true });
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(1_000);
  });

  it("caps at 100000 characters by default", async () => {
    const data = Array.from({ length: 300 }, (_, i) => hit(`E${i}`));
    const out = await capped({}, data).invoke({ query: "q" });
    expect(out.truncated).toBe(true);
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(100_000);
  });

  it("rejects a nonsensical cap", () => {
    expect(() => capped({ maxOutputChars: 0 }, [])).toThrow(/maxOutputChars/);
  });
});
