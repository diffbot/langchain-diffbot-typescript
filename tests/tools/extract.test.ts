import { DiffbotClient } from "@diffbot/typescript";
import { describe, expect, it } from "vitest";
import { EXTRACT_APIS } from "../../src/base.js";
import { DiffbotExtractTool, type DiffbotExtractToolFields } from "../../src/tools/extract.js";
import { createMockFetch, jsonResponse, type MockHandler } from "../helpers/mock-fetch.js";

function toolWith(handler: MockHandler): DiffbotExtractTool {
  return new DiffbotExtractTool({
    client: new DiffbotClient({ token: "test-token", fetch: createMockFetch(handler) }),
  });
}

describe("DiffbotExtractTool", () => {
  it("identifies itself as a Diffbot tool", () => {
    const tool = toolWith(() => jsonResponse({}));
    expect(DiffbotExtractTool.lc_name()).toBe("DiffbotExtractTool");
    expect(tool.name).toBe("diffbot_extract");
    expect(tool.description.length).toBeGreaterThan(0);
    expect(tool.lc_namespace).toEqual(["langchain", "tools", "diffbot"]);
  });

  it("shapes the response from objects[0]", async () => {
    const tool = toolWith(() =>
      jsonResponse({
        objects: [
          {
            text: "Hello world",
            title: "Example",
            type: "article",
            pageUrl: "https://example.com",
            resolvedPageUrl: "https://example.com/",
          },
        ],
      }),
    );

    const out = await tool.invoke({ url: "https://example.com" });
    expect(out).toEqual({
      content: "Hello world",
      title: "Example",
      type: "article",
      pageUrl: "https://example.com",
      resolvedPageUrl: "https://example.com/",
    });
  });

  it("falls back to the top-level markdown shape", async () => {
    const tool = toolWith(() =>
      jsonResponse({
        markdown: "# Heading\n\nBody.",
        title: "Top-level title",
        url: "https://example.com/top",
        type: "article",
      }),
    );

    const out = await tool.invoke({ url: "https://example.com" });
    expect(out).toEqual({
      content: "# Heading\n\nBody.",
      title: "Top-level title",
      pageUrl: "https://example.com/top",
      resolvedPageUrl: undefined,
      type: "article",
    });
  });

  it("sends the url and the markdown LLM mode by default", async () => {
    const tool = toolWith((req) => {
      expect(req.method).toBe("GET");
      expect(req.url).toBe("https://api.diffbot.com/v3/analyze");
      expect(req.params.get("url")).toBe("https://example.com");
      expect(req.params.get("token")).toBe("test-token");
      expect(req.params.get("timeout")).toBe("30000");
      expect(req.params.get("mode")).toBe("llm");
      return jsonResponse({ objects: [{ text: "Body." }] });
    });

    const out = await tool.invoke({ url: "https://example.com" });
    expect(out).toMatchObject({ content: "Body." });
  });

  it("routes `api` to the endpoint path and drops llm mode for other formats", async () => {
    const tool = toolWith((req) => {
      expect(req.url).toBe("https://api.diffbot.com/v3/article");
      expect(req.params.get("mode")).toBeNull();
      return jsonResponse({ objects: [{ text: "Body." }] });
    });

    await tool.invoke({ url: "https://example.com", api: "article", fmt: "text" });
  });

  it("returns a structured error on extraction failure instead of throwing", async () => {
    /*
      An extraction failure is a 200 response carrying an `errorCode` body. The
      SDK turns that into ExtractionError; the tool turns it back into data so
      the agent can react.
    */
    const tool = toolWith(() => jsonResponse({ errorCode: 500, error: "could not fetch" }));

    const out = await tool.invoke({ url: "https://example.com" });
    expect(out).toMatchObject({ errorCode: 500 });
    expect((out as { error: string }).error).toContain("could not fetch");
  });

  it("propagates an auth error", async () => {
    const tool = toolWith(() => jsonResponse({ message: "bad token" }, 401));
    await expect(tool.invoke({ url: "https://example.com" })).rejects.toThrow(/401/);
  });

  it("threads constructor extractOptions through to the wire", async () => {
    const tool = new DiffbotExtractTool({
      client: new DiffbotClient({
        token: "test-token",
        fetch: createMockFetch((req) => {
          expect(req.params.get("timeout")).toBe("5000");
          expect(req.params.get("fields")).toBe("title,text");
          expect(req.params.get("paging")).toBe("false");
          /* Defaults for api / fmt are unchanged. */
          expect(req.url).toBe("https://api.diffbot.com/v3/analyze");
          expect(req.params.get("mode")).toBe("llm");
          return jsonResponse({ objects: [{ text: "Body." }] });
        }),
      }),
      extractOptions: { timeout: 5000, fields: ["title", "text"], paging: false },
    });

    await expect(tool.invoke({ url: "https://example.com" })).resolves.toMatchObject({
      content: "Body.",
    });
  });
});

describe("DiffbotExtractTool input checks", () => {
  function counting(fields: Partial<DiffbotExtractToolFields> = {}) {
    const requests: Array<{ url: string; params: URLSearchParams }> = [];
    const tool = new DiffbotExtractTool({
      ...fields,
      client: new DiffbotClient({
        token: "test-token",
        fetch: createMockFetch((req) => {
          requests.push(req);
          return jsonResponse({ objects: [{ text: "Body." }] });
        }),
      }),
    });
    return { tool, requests };
  }

  it.each([
    "../v4/account",
    "%2e%2e/v4/account",
    "..\\v4\\account",
    "crawl?name=job1&delete=1&x=",
    "crawl",
    "bulk",
    "",
    "analyze#",
  ])("rejects api %j without sending anything", async (api) => {
    const { tool, requests } = counting();
    await expect(tool.invoke({ url: "https://example.com", api })).rejects.toThrow(/schema/);
    expect(requests).toHaveLength(0);
  });

  it.each([...EXTRACT_APIS])("accepts the built-in api %s", async (api) => {
    const { tool, requests } = counting();
    await tool.invoke({ url: "https://example.com", api });
    expect(requests[0]!.url).toBe(`https://api.diffbot.com/v3/${api}`);
  });

  it("accepts a developer's custom api name", async () => {
    const { tool, requests } = counting({ customApis: ["my-recipes"] });
    await tool.invoke({ url: "https://example.com", api: "my-recipes" });
    expect(requests[0]!.url).toBe("https://api.diffbot.com/v3/my-recipes");
  });

  it.each(["Crawl", "account", "a/b", "x".repeat(101)])("refuses customApis [%j]", (name) => {
    expect(() => counting({ customApis: [name] })).toThrow(/Invalid extract `api`/);
  });

  it.each([
    "",
    "   ",
    "file:///etc/passwd",
    "file:/etc/passwd",
    "httpx://foo",
    "mailto:a@example.com",
    "javascript:alert(1)",
    "//example.com",
    "https://user:pass@example.com",
    "user@example.com",
    "exa mple.com",
  ])("rejects the URL %j without sending anything", async (url) => {
    const { tool, requests } = counting();
    await expect(tool.invoke({ url })).rejects.toThrow(/Invalid URL/);
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["example.com", "https://example.com"],
    ["  example.com/a  ", "https://example.com/a"],
    ["example.com:8080/a", "https://example.com:8080/a"],
    ["httpbin.org/get", "https://httpbin.org/get"],
    ["HTTP://example.com", "http://example.com"],
    ["example.com/r?u=https://other.example", "https://example.com/r?u=https://other.example"],
  ])("sends %j as %j", async (url, sent) => {
    const { tool, requests } = counting();
    await tool.invoke({ url });
    expect(requests[0]!.params.get("url")).toBe(sent);
  });

  it("rejects an unknown fmt", async () => {
    const { tool, requests } = counting();
    await expect(
      tool.invoke({ url: "https://example.com", fmt: "Markdown" as "markdown" }),
    ).rejects.toThrow(/schema/);
    expect(requests).toHaveLength(0);
  });

  it("cuts content past maxContentChars and says so", async () => {
    const { tool } = counting({ maxContentChars: 3 });
    await expect(tool.invoke({ url: "https://example.com" })).resolves.toMatchObject({
      content: "Bod",
      truncated: true,
    });
  });

  it("caps content at 50000 characters by default without splitting a surrogate pair", async () => {
    const tool = toolWith(() => jsonResponse({ objects: [{ text: "a".repeat(49_999) + "😀" }] }));
    const out = await tool.invoke({ url: "https://example.com" });
    expect(out).toMatchObject({ content: "a".repeat(49_999), truncated: true });
  });
});
