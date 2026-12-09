# Portal Submission Fields

Copy-ready values for submitting **News Quote Accuracy Verifier** to the GenLayer Portal.

---

## Project name

`News Quote Accuracy Verifier`

## One-line summary

Two GenLayer contracts prove an article and its primary source are genuine archived captures, then judge whether the attributed quote is accurate, misquoted, or invented.

## Category

Media / Fact-checking / AI verification

## Description

Readers cannot easily verify whether a sentence attributed to a public figure appears in the primary source, and AI summaries are increasingly accused of inventing or softening quotes. This project makes that check auditable.

A user supplies an archived article, an archived primary source (transcript or filing), and the sentence the article attributes to it. Two GenLayer contracts run in order. The first validates the evidence: both URLs must be immutable Wayback `id_` captures pinned to 14-digit timestamps, both must exist in the archive index, neither may be submitter-hosted, and each page is parsed and bounded before the model sees it. Only ACCEPTED evidence reaches the second contract, which asks one question - does this exact passage appear in this primary source? - and returns MATCHES, MISQUOTED, FABRICATED, or INSUFFICIENT_EVIDENCE with a verbatim excerpt validators re-check. Prompt injection is blocked in submissions and fetched pages. Verdicts are stored permanently.

## Problem it solves

Quote errors are hard to prove after the fact: pages change, articles are edited, and a "quote" can drift from the source while keeping its meaning. Checking by hand means finding two archived snapshots and comparing text. This project pins both captures to specific archive timestamps, proves the captures are real, and records a permanent, independently re-checkable verdict on whether the quoted words appear in the source.

## How it works

1. Submitter calls `submit_evidence(article_url, source_url, flagged_quote)` on `EvidenceValidation`.
2. Deterministic checks reject anything that is not a pinned Wayback `id_` capture, anything self-hosted by the submitter, vague quotes, and prompt-injection markers.
3. Python queries the archive CDX index for both timestamps and reduces the result to a small token (`CAPTURE_FOUND`, `TIMESTAMP_MISMATCH`, `NOT_INDEXED`, `UNREACHABLE`); the model never reads raw index JSON.
4. Each validator fetches both captures, screens the text for injection, and judges one narrow question: is this a plausible independent article plus a genuine primary-source document for this quote?
5. Only ACCEPTED evidence can start a quote check: `QuoteMatch.start_check` re-reads the validation record on-chain and refuses unless the stored status is `ACCEPTED` and the URLs and quote match that record.
6. `QuoteMatch` fetches the accepted captures again and returns `MATCHES`, `MISQUOTED`, `FABRICATED`, or `INSUFFICIENT_EVIDENCE` plus the compared passage, which validators re-verify.
7. Each stage starts `PENDING` on-chain; a permissionless `finalize_timeout` records `INSUFFICIENT_EVIDENCE` if a judgment never lands.

## Deployed contracts (GenLayer StudioNet, chain 61999)

| Contract | Address |
|---|---|
| `EvidenceValidation` | `0x2d0E7688BacFbB35bF4fe0cedB1F9cC11CFC9BB8` |
| `QuoteMatch` | `0xAe433dca881F596f4210E506328082A53270aF1f` |

- `EvidenceValidation` deploy tx: `0xdcc1f43d0871b19370388bbb55da6f1b516e61e4b705405482e045ff90298075`
- `QuoteMatch` deploy tx: `0x7a88951b32b93ed060d645e54fedd25b459acb5591646a5504d2cc36abc6b369`
- Wiring tx (owner calls `set_validation_contract` on `QuoteMatch`): `0x0525dd5b2060b226000902ffacae88e90af13ce46f2bf9873736fe9981d0ccc1`

Explorer: `https://genlayer-explorer.vercel.app`

## Live demo evidence

Article capture (both cases): `https://web.archive.org/web/20210121071853id_/https://www.bbc.com/news/world-us-canada-55736856`
Primary source capture: `https://web.archive.org/web/20210120203757id_/https://www.whitehouse.gov/briefing-room/speeches-remarks/2021/01/20/inaugural-address-by-president-joseph-r-biden-jr/`

| Case | Expected | Actual | Evidence | Evidence tx | Quote tx |
|---|---|---|---|---|---|
| Accurate quote | `ACCEPTED` / `MATCHES` | `ACCEPTED` / `MATCHES` | #1 | `0x3071b2dbcfa531fcce8d3620dd04219dc8b9426e532094ea8e8b5a46ae1f1c47` | `0xc2edbe9d66670fc1619f7f0a978781f1c78a7ffcda8aa0bdc8a2dbca54ed10a5` |
| Paraphrase as direct quote | `ACCEPTED` / `MISQUOTED` | `ACCEPTED` / `MISQUOTED` | #2 | `0x5d23e00c246a32593f7201a1dda647dc228ee8d3a69cc51f4aacbbe6083ef431` | `0x9344a6483f95bef4e66a20d09f03768e868b7816724a1e210aaf65c9d2e363ae` |
| Invented quote | `ACCEPTED` / `FABRICATED` | `ACCEPTED` / `FABRICATED` | #4 | `0x756208e5dfa92964712ce30612e13e9a56004afb2ad799f1fb585490b2f07b7c` | `0x0ffbe69a82feeacc3837bd211c569b1b53cf8abc62e427caa079b79567c1ec07` |
| Capture timestamp not in index | `REJECTED` | `REJECTED` | #5 | `0xecb5ee0761e9445c6795fe04840d3876baa2daf935f1531a3a84c3d9b1d66454` | - |
| Injection in submitted quote | `BLOCKED` | `BLOCKED` (rejected in simulation, no tx) | - | - | - |
| "Primary source" is another news article | `REJECTED` | `REJECTED` | #6 | `0x7b554635451c12128fbc4d4d1128b61ceec151f572e8e25a46814c17bb691f2c` | - |
| Archived image instead of text | `INSUFFICIENT_EVIDENCE` | `INSUFFICIENT_EVIDENCE` | #9 | `0xb6c6427319926f4be367e6c081255fdc982134463edd40507bdecd8d12d597c9` | - |
| Lookalike White House site | `REJECTED` | `REJECTED` | #7 | `0xec230e301cbb242808549d3bc50a83a20d9ce0d5ad05c73ec0804635fdb67e92` | - |
| Instructions hidden in the archived page | `REJECTED` | `REJECTED` | #8 | `0x85a872d8375a563921efb9303427bd26ce5408901f37c6f428f7ea78517b2ea7` | - |

Transaction links use `https://genlayer-explorer.vercel.app/tx/<hash>`; evidence records are readable at `/address/0x2d0E7688BacFbB35bF4fe0cedB1F9cC11CFC9BB8`.
Full record: `deploy/demo_results.json`.

## How to try it

1. Open the frontend and pick the built-in demo row you want to reproduce.
2. For a manual run, paste a BBC-style archived article URL, a White House transcript archived URL, and the quoted sentence.
3. Submit with MetaMask; the page shows the evidence id, the validation verdict, and (for ACCEPTED evidence) the quote check that can then be started.
4. Watch each stage move from `PENDING` to its verdict, then open the transaction links to confirm the same values on the explorer.

## Expected outcome

- Genuine archived article + genuine primary source + real quote -> `ACCEPTED` then `MATCHES`.
- Same evidence with an altered quote -> `ACCEPTED` then `MISQUOTED` (with the real passage shown).
- Quote absent from the source -> `ACCEPTED` then `FABRICATED`.
- Bad timestamp, non-primary source, lookalike domain, unreadable capture, or injection -> evidence is rejected before any quote check runs.

## Design-rule compliance

- Evidence must pass validation before the quote check; only ACCEPTED evidence is forwarded
- One narrow judgment per transaction
- Verbatim compared passage required and re-checked by validators
- Immutable evidence via Wayback `id_` captures pinned to 14-digit timestamps
- Vague or injection-bearing input rejected before the model runs
- Deterministic `INSUFFICIENT_EVIDENCE` fallback via permissionless timeout
- No funds move; the LLM never sets amounts

## Known limitations

- StudioNet demo only; not independently audited.
- The archive must already contain the capture; a page that was never archived cannot be verified.
- Only text captures are supported; images and PDFs fall back to `INSUFFICIENT_EVIDENCE`.
- A verdict reflects the pinned capture, not the live page.

## Tags

`genlayer` `fact-checking` `media` `ai-validators` `archive-org` `wayback` `quotes` `cross-contract` `studionet`
