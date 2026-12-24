# Changelog

## [0.3.0] - 2026-12-24

Hardening release. Some input that 0.2.0 accepted is now rejected.

### Security

- Extract `api` can no longer reach other Diffbot endpoints. The tool accepts the built-in Extract APIs plus `customApis`; the loader rejects malformed names and `crawl`, `bulk`, `custom`, `account` and `search`.
- Ontology filter text is no longer a full regex, which could hang the process. Only plain text, `|`, a leading `^` and a trailing `$` are accepted, up to 100 characters.
- Extract URLs must be `http(s)` or a bare host, without credentials or whitespace.
- Loaders no longer serialize or print the client, which holds the token. The token is removed from crawl records before a custom `recordMapper` sees them.

### Breaking

- `@langchain/core` 1.2.1 or later is required.
- Tool inputs are bounded: Knowledge Graph `size` 1-100 and `from` >= 0; web search `numResults` 1-50 and `maxTokens` >= 1; DQL probe at most 20 `queries` and 1-16 `workers`; extract `fmt` `markdown` or `text`.
- Output is capped by default: extract `content` at 50,000 characters, Knowledge Graph responses at 100,000, ontology lists at 200 entries. Pass `Infinity` to `maxContentChars`, `maxOutputChars` or `maxItems` to turn a cap off.
- `DiffbotOntologyTool` returns `{ error: "No matches", hint }` instead of an empty list.
- `ChatDiffbot` and `DiffbotAskTool` throw on an empty answer.
- `ChatDiffbot` sends text blocks as text and rejects image, audio, video and file blocks.
- `DiffbotKnowledgeGraphRetriever` rejects any `format` other than `json`.
- `DiffbotCrawlLoader` rejects a non-positive or `NaN` `download.pollInterval` or `maxWait`.

### Added and fixed

- `customApis`, `maxContentChars`, `fields`, `maxOutputChars`, `maxItems`, `EXTRACT_APIS`.
- `onError` on the extract loader, and `signal` on both loaders. `ChatDiffbot` honors a call's `signal` between chunks.
- The DQL probe reports a rejected query on its own row instead of failing the batch.
- Default crawl job names have a random suffix, so loaders started together don't share a job.
- Examples use `categories.name` (the ontology has no `industries` field), and the DQL Explorer rejects non-local `Origin`s and malformed dates.

## [0.2.0] - 2026-11-17

Ship the unpublished 0.2.0 line against `@diffbot/typescript` ^0.6.0.

Peer, devDependency, `examples/company-research`, `examples/dql-explorer`, and `fixtures/worker` move off ^0.5.0 and ^0.2.0. DQL tests already assert POST with a JSON body; the token stays on the query string.

The dev-only `.pnpmfile.cjs` sibling link is removed. Refresh the root lock and the example/fixture locks after 0.6.0 is on npm (`pnpm install` / `pnpm update @diffbot/typescript`). Example `link:../..` entries for `@diffbot/langchain` itself stay local dev links.

Publishing is npm trusted publishing from `.github/workflows/release.yml` (no token, no GitHub environment). Tag `v0.2.0`.
