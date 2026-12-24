/*
  Loader that calls Diffbot's Extract API on each of `urls` and yields a
  `Document` per URL.

  Client-only, like every component in this package: build a `DiffbotClient`
  and pass it in. URLs are extracted serially, in order.
*/

import {
  AuthError,
  extract,
  RateLimitError,
  type DiffbotClient,
  type ExtractOptions,
  type JsonObject,
} from "@diffbot/typescript";
import { BaseDocumentLoader } from "@langchain/core/document_loaders/base";
import { Document } from "@langchain/core/documents";
import {
  assertClient,
  assertExtractApi,
  normalizeExtractUrl,
  shapeExtractResponse,
  type DiffbotComponentFields,
} from "../base.js";

/* `(url, rawResponse) -> Document`. */
export type ExtractDocumentMapper = (url: string, raw: JsonObject) => Document;

function defaultExtractMapper(url: string, raw: JsonObject): Document {
  const shaped = shapeExtractResponse(raw);
  return new Document({
    pageContent: shaped.content,
    metadata: {
      url,
      title: shaped.title,
      pageUrl: shaped.pageUrl,
      resolvedPageUrl: shaped.resolvedPageUrl,
      type: shaped.type,
    },
  });
}

export interface DiffbotExtractLoaderFields extends DiffbotComponentFields {
  /* URLs to extract. */
  urls: string[];
  /* Diffbot extract API. Defaults to `analyze`. */
  api?: string;
  /* Output format. `markdown` uses Diffbot's LLM-optimized mode. */
  fmt?: string;
  /* SDK `ExtractOptions` (`timeout`, `mode`, `fields`, `paging`, ...) applied to every URL. */
  extractOptions?: ExtractOptions;
  /* Optional `(url, rawResponse) -> Document` override. */
  documentMapper?: ExtractDocumentMapper;
  /*
    What to do when a URL is invalid or can't be extracted: `throw` (the
    default), `skip` it, or call a function and then skip it. Auth and rate-limit
    errors always throw, since every remaining URL would fail the same way.
  */
  onError?: "throw" | "skip" | ((url: string, error: unknown) => void);
  /* Stops the load before the next URL once aborted. */
  signal?: AbortSignal;
}

/*
  Loader that calls `extract` on each of `urls` and yields a `Document`.

  Example:
    const docs = await new DiffbotExtractLoader({
      client: new DiffbotClient({ token: ... }),
      urls: ["https://example.com", "https://diffbot.com"],
    }).load();
*/
export class DiffbotExtractLoader extends BaseDocumentLoader {
  static lc_name(): string {
    return "DiffbotExtractLoader";
  }

  lc_namespace = ["langchain", "document_loaders", "diffbot"];

  client!: DiffbotClient;
  urls: string[];
  api: string;
  fmt: string;
  extractOptions?: ExtractOptions;
  documentMapper?: ExtractDocumentMapper;
  onError: NonNullable<DiffbotExtractLoaderFields["onError"]>;
  signal?: AbortSignal;

  constructor(fields: DiffbotExtractLoaderFields) {
    super();
    /* Non-enumerable: the client holds the token, and loaders get logged. */
    Object.defineProperty(this, "client", {
      value: assertClient(fields.client),
      enumerable: false,
      writable: true,
    });
    this.urls = fields.urls;
    this.api = assertExtractApi(fields.api ?? "analyze");
    this.fmt = fields.fmt ?? "markdown";
    this.extractOptions = fields.extractOptions;
    this.documentMapper = fields.documentMapper;
    this.onError = fields.onError ?? "throw";
    this.signal = fields.signal;
  }

  private toDoc(url: string, raw: JsonObject): Document {
    const mapper = this.documentMapper ?? defaultExtractMapper;
    return mapper(url, raw);
  }

  /*
    Yield one `Document` per URL, calling `extract` serially.

    JavaScript's `BaseDocumentLoader` has only `load()` as its abstract
    contract (unlike Python, where `lazy_load` is primary), so `lazyLoad` is
    an addition on top rather than the method being overridden.
  */
  async *lazyLoad(): AsyncGenerator<Document> {
    for (const url of this.urls) {
      this.signal?.throwIfAborted();
      let raw: JsonObject;
      try {
        const target = normalizeExtractUrl(url);
        raw = await extract(this.client, target, this.api, this.fmt, this.extractOptions);
      } catch (e) {
        if (this.onError === "throw" || e instanceof AuthError || e instanceof RateLimitError) {
          throw e;
        }
        if (typeof this.onError === "function") this.onError(url, e);
        continue;
      }
      yield this.toDoc(url, raw);
    }
  }

  async load(): Promise<Document[]> {
    const docs: Document[] = [];
    for await (const doc of this.lazyLoad()) {
      docs.push(doc);
    }
    return docs;
  }
}
