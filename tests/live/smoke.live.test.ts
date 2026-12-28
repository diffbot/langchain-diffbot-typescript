/*
  Live smoke tests: seven API calls that between them reach every endpoint the
  package uses. The Knowledge Graph retriever and the web search, probe and ask
  tools share those endpoints and are covered offline, as is crawl, which is slow
  and leaves a job behind.

  The data is live, so assertions check for non-empty results rather than for
  particular content. The suite skips without DIFFBOT_API_TOKEN so that local
  runs work; integration.yml fails the job first, so CI cannot skip silently.
*/

import { describe, expect, it } from "vitest";
import { DiffbotClient } from "@diffbot/typescript";
import { ChatDiffbot } from "../../src/chat_models.js";
import { DiffbotExtractLoader } from "../../src/loaders/extract.js";
import { DiffbotWebSearchRetriever } from "../../src/retrievers/web-search.js";
import { DiffbotEntitiesTool } from "../../src/tools/entities.js";
import { DiffbotExtractTool } from "../../src/tools/extract.js";
import { DiffbotKnowledgeGraphTool } from "../../src/tools/knowledge-graph.js";
import { DiffbotOntologyTool } from "../../src/tools/ontology.js";
import { diffbotLiveClientToken, resolveDiffbotLiveToken } from "../helpers/live-token.js";

const token = resolveDiffbotLiveToken(process.env.DIFFBOT_API_TOKEN);

/*
  120s because the `ask` endpoint can take over a minute, against the SDK's 30s
  default. Two attempts so that a bad day cannot triple the call count.
*/
const client = new DiffbotClient({
  token: diffbotLiveClientToken(token),
  timeout: 120_000,
  retry: { maxAttempts: 2 },
});

/* Wikipedia articles are long lived, unauthenticated and rich in body text. */
const PAGE = "https://en.wikipedia.org/wiki/Knowledge_graph";

describe.skipIf(!token)("live smoke", () => {
  it("extracts a page with the tool", async () => {
    const out = await new DiffbotExtractTool({ client }).invoke({ url: PAGE });

    expect(out).not.toHaveProperty("error");
    expect((out as { content: string }).content.length).toBeGreaterThanOrEqual(200);
  });

  it("extracts a page with the loader", async () => {
    const docs = await new DiffbotExtractLoader({ client, urls: [PAGE] }).load();

    expect(docs).toHaveLength(1);
    expect(docs[0]!.pageContent.length).toBeGreaterThanOrEqual(200);
  });

  it("retrieves web search results", async () => {
    const docs = await new DiffbotWebSearchRetriever({ client, k: 3 }).invoke(
      "What is the Diffbot Knowledge Graph?",
    );

    expect(docs.length).toBeGreaterThan(0);
    for (const doc of docs) {
      expect(doc.pageContent).toBeTruthy();
      expect(doc.metadata.pageUrl).toBeTruthy();
    }
  });

  it("queries the Knowledge Graph", async () => {
    const out = await new DiffbotKnowledgeGraphTool({ client }).invoke({
      query: 'type:Organization name:"Diffbot"',
      size: 1,
    });

    expect(out.hits).toBeGreaterThan(0);
    const data = out.data as Array<{ entity: { name?: string } }>;
    expect(data[0]?.entity.name).toBeTruthy();
  });

  it("identifies entities", async () => {
    const out = await new DiffbotEntitiesTool({ client }).invoke({
      text: "Diffbot is a company based in California.",
    });

    const entities = out.entities as Array<{ name?: string }>;
    expect(entities.length).toBeGreaterThan(0);
    expect(entities[0]!.name).toBeTruthy();
  });

  it("navigates the ontology with a single fetch", async () => {
    const tool = new DiffbotOntologyTool({ client });

    expect(await tool.invoke({ op: "types" })).toContain("Organization");
    const fields = await tool.invoke({ op: "fields", name: "Organization" });
    expect(Array.isArray(fields)).toBe(true);
    expect((fields as string[]).length).toBeGreaterThan(0);
  });

  it("streams a chat answer", async () => {
    const parts: string[] = [];
    for await (const chunk of await new ChatDiffbot({ client }).stream("What is Diffbot?")) {
      parts.push(chunk.text);
    }

    expect(parts.join("")).toBeTruthy();
  });
});
