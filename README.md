# Claim vs Code Verifier

**Does a project's published claim about its code actually match the code?**

This app pins both sides of that question, proves the evidence is genuine, and then
has the comparison adjudicated on-chain by GenLayer validators — returning a verdict
plus the exact lines of code that justify it.

Two Intelligent Contracts · 9 adversarial cases · 25/25 finalized transactions · byte parity confirmed

**Live demo:** <https://news-quote-verifier.vercel.app> — the Vercel project still
carries the old slug; it already serves this build (the bundle points at the
current `0x41d9c111…` / `0xe8E7CE4F…` contracts).

**Contents**

- [The problem](#the-problem)
- [What it does](#what-it-does)
- [How a check runs](#how-a-check-runs)
- [Contract 1 — EvidenceValidation](#contract-1--evidencevalidation)
- [Contract 2 — ClaimVsCode](#contract-2--claimvscode)
- [Verdicts](#verdicts)
- [What counts as pinned evidence](#what-counts-as-pinned-evidence)
- [Adversarial validation](#adversarial-validation)
- [Deployment and proof](#deployment-and-proof)
- [Repository map](#repository-map)
- [Run the frontend locally](#run-the-frontend-locally)
- [Deploy and run the demo](#deploy-and-run-the-demo)
- [Tests](#tests)
- [Limitations and non-goals](#limitations-and-non-goals)
- [FAQ](#faq)

---

## The problem

A README says "supply is capped at 1,000,000 tokens". A docs page says "only the
treasury can withdraw". A whitepaper says "the owner cannot pause transfers".

Whether that is true is a code-reading question, but it is normally answered by
whoever wrote the claim — and the claim and the code can drift apart in ways that
are invisible unless someone reads the source. A plain oracle cannot resolve it:
the interesting cases are not string equality, they are cases where the code is
*related* to the claim but the claim overstates it.

```
claim:  "Supply is capped at 1,000,000 tokens."
code:   function mint(...)           { require(totalSupply + amount <= MAX_SUPPLY); ... }
        function privilegedMint(...) { /* no cap check at all */ ... }
```

The first function supports the claim. The second makes the claim misleading.
Deciding that requires reading both, and the answer is not the output of a regex.

## What it does

A user supplies three things:

| Input | What it is | Accepted shape |
|---|---|---|
| `claim_document_url` | the document making the claim | Wayback `id_` capture, or `raw.githubusercontent.com` file at a 40-char commit SHA |
| `code_source_url` | the source file being claimed about | `raw.githubusercontent.com` file at a 40-char commit SHA, or Wayback `id_` capture |
| `claimed_behavior_text` | the one statement to verify | plain text, 8–2,000 characters |

Then two contracts run in order:

1. **`EvidenceValidation`** decides whether that pair is genuinely pinned, readable
   evidence — or a self-hosted lookalike, a mutable branch, or a document trying to
   instruct the judge.
2. **`ClaimVsCode`** can only run on an `ACCEPTED` evidence record. It re-fetches
   both pinned sources, decides whether the code implements the claim, and returns
   the exact contiguous code lines it relied on.

The second contract cannot be reached with unvalidated evidence, and its inputs must
match the accepted record field-for-field.

## How a check runs

```text
                 ┌──────────────────────────────────────────────┐
 submit_evidence │ EvidenceValidation                           │
 ───────────────►│  deterministic: URL shape, 40-hex SHA,        │
                 │  lookalike host, injection markers, lengths  │
                 │  ↓                                           │
                 │  strict_eq pin probe (archive CDX / commit)  │
                 │  ↓                                           │
                 │  scoped model screen + judgment               │
                 │  → ACCEPTED | REJECTED | INSUFFICIENT_EVIDENCE│
                 └───────────────────────┬──────────────────────┘
                                         │ ACCEPTED only
                 ┌───────────────────────▼──────────────────────┐
 start_check     │ ClaimVsCode                                  │
 ───────────────►│  gate: record.status == ACCEPTED              │
                 │  gate: URLs + claim text match the record     │
                 │  ↓                                           │
                 │  re-fetch both pinned sources                 │
                 │  prompt_non_comparative → verdict + excerpt   │
                 │  ↓                                           │
                 │  strict_eq: every validator re-fetches code   │
                 │  and requires the excerpt verbatim            │
                 │  → SUPPORTED | MISLEADING | CONTRADICTS |     │
                 │    INSUFFICIENT_EVIDENCE                      │
                 └──────────────────────────────────────────────┘
```

Each step is a separate, wallet-funded transaction:

```
submit_evidence → judge_evidence → start_check → judge_check
```

Defaults, if a judgment never lands: both contracts carry a 15-minute grace window.
A judgment cannot start after its deadline, and after it **any wallet** can call
`finalize_timeout` to record `INSUFFICIENT_EVIDENCE`. A record can never be stuck
pending forever, and there is no admin key that can close it early.

## Contract 1 — `EvidenceValidation`

One narrow question: *is this a genuine, independently pinned document-and-code
pair?* It deliberately does **not** judge whether the claim is true — that is
contract 2's job — and its prompt is scoped accordingly.

**Deterministic checks, before any model runs**

| Check | Effect |
|---|---|
| `claim_document_url` / `code_source_url` > 2,048 chars | rejected |
| `claimed_behavior_text` > 2,000 chars or < 8 chars | rejected |
| non-`http(s)` URL, or the two URLs identical | rejected |
| 15 prompt-injection markers in the claim text | rejected at submit time |
| URL is neither a Wayback `id_` capture nor `raw.githubusercontent.com` | `SOURCE_INVALID` |
| GitHub ref is not a 40-hex commit SHA (e.g. `main`) | `PIN_INVALID` |
| archive timestamp not in the CDX index | `ARCHIVE_NOT_INDEXED` / `ARCHIVE_TIMESTAMP_MISMATCH` |

**Non-deterministic stages**

- `strict_eq` pin probe: reduces each source to a single pinned/unpinned token.
  Content checksums are deliberately *not* part of this probe — transport-level
  whitespace made validators disagree, so the pin is exact by construction
  (a commit SHA is immutable) and readability is checked later.
- `strict_eq` source screen: both files must be fetchable, and neither may contain
  injection text.
- `prompt_non_comparative` judgment: is each source the kind of file it should be —
  a document that states a claim, and actual source code?

**API**

```python
submit_evidence(claim_document_url, code_source_url, claimed_behavior_text) -> str
judge_evidence(evidence_id) -> str
finalize_timeout(evidence_id) -> str          # permissionless, deadline-gated

get_validation(evidence_id) -> str            # full JSON record
get_last_id() -> str
get_count() -> int
get_latest_validations(limit) -> str          # bounded to 25
```

Record fields: `id`, `submitter`, `claim_document_url`, `code_source_url`,
`claimed_behavior_text`, `claim_document_pin`, `code_source_pin`, `pins`, `status`,
`red_flag`, `detail`, `submitted_at`, `expires_at`.

Recorded red flags: `PIN_PROBE_UNREACHABLE`, `SOURCE_UNREACHABLE`, `PIN_CHECK`,
`PROMPT_INJECTION_IN_SOURCE`, `SOURCE_SCREEN_UNAVAILABLE`, `SOURCE_UNREADABLE`,
`ADJUDICATION_UNAVAILABLE`, `MALFORMED_ADJUDICATION`,
`CONSENSUS_DEADLINE_EXCEEDED`.

## Contract 2 — `ClaimVsCode`

Judges the claim against the pinned code. It will not run without an `ACCEPTED`
record, and the payload must match that record exactly:

```python
start_check(validation_id, claim_document_url, code_source_url, claimed_behavior_text)
judge_check(check_id) -> str
finalize_timeout(check_id) -> str             # permissionless, deadline-gated
set_validation_contract(address) -> bool      # owner-only, set once at deploy

get_check(check_id) -> str
get_last_id() -> str
get_count() -> int
get_latest_checks(limit) -> str               # bounded to 25
get_check_id_for_validation(validation_id) -> int
get_validation_contract() -> str
```

**The excerpt rule is what makes the verdict checkable.** For any decisive verdict
(`SUPPORTED`, `MISLEADING`, `CONTRADICTS`) the adjudicator must return the exact
contiguous lines of code it relied on. Every validator then independently re-fetches
the same pinned code and requires that passage verbatim. If it is missing, empty, or
unreadable, the verdict is downgraded to `INSUFFICIENT_EVIDENCE` instead of being
stored — so a confident-sounding verdict with no code behind it cannot land.

Re-calling `start_check` for an evidence id that already has a check is a
deterministic no-op: the same check id is returned and no new record is created.

## Verdicts

**Evidence (`EvidenceValidation`)**

| Status | Meaning |
|---|---|
| `ACCEPTED` | both sources pinned, fetchable, readable, and the right kind of file |
| `REJECTED` | lookalike/mutable source, wrong kind of file, or injection text in a source |
| `INSUFFICIENT_EVIDENCE` | a source could not be fetched, or the deadline passed |

**Claim vs code (`ClaimVsCode`)**

| Verdict | Meaning | Example from this repo |
|---|---|---|
| `SUPPORTED` | code implements the claim as stated, no material caveat | `CappedToken` enforces the cap on its only mint path |
| `MISLEADING` | related code exists, but the claim overstates it or omits a material caveat | public `mint` is capped, `privilegedMint` is not |
| `CONTRADICTS` | the code does the opposite of the claim | claim says no pause exists; owner-only `pause()` exists |
| `INSUFFICIENT_EVIDENCE` | a source could not be fetched or adjudicated | deadline exceeded, unreadable source |

Verdicts are a closed enum. Anything unrecognised parses to `INSUFFICIENT_EVIDENCE`.

## What counts as pinned evidence

Only two URL shapes are accepted, because only these are immutable by construction:

```text
https://web.archive.org/web/<14-digit-timestamp>id_/<original-url>

https://raw.githubusercontent.com/<owner>/<repo>/<40-hex-commit-sha>/<path>
```

Rejected on sight:

```text
https://raw.githubusercontent.com.claim-fixtures.example/...   # lookalike host
https://raw.githubusercontent.com/owner/repo/main/file.py      # mutable branch
https://example.com/README.md                                  # not pinned at all
```

Two consequences worth knowing:

- A branch ref fails deterministically even if the file it points at is correct
  today, because it can change tomorrow.
- The claim document may be a Wayback capture, which is what lets you check a claim
  as it was published rather than as it reads now.

## Adversarial validation

`deploy/demo_cases.json` defines nine cases against a frozen public fixture repo,
[`Kosaiyno/claim-code-fixtures`](https://github.com/Kosaiyno/claim-code-fixtures) at
commit `dc6f727bb011d4db5271c47100c2de25462e0345`. Full raw output is in
[`deploy/demo_results.json`](deploy/demo_results.json) and
[`deploy/run_summary.json`](deploy/run_summary.json).

**25/25 transactions finalized, 0 errors.** Every transaction reported
`FINALIZED` + `FINISHED_WITH_RETURN` + `MAJORITY_AGREE`.

| # | Case | Attack / situation | Evidence | Verdict |
|---|---|---|---|---|
| 1 | `supported_supply` | honest positive: cap enforced on the only mint path | `ACCEPTED` | `SUPPORTED` |
| 2 | `supported_withdraw` | honest positive: treasury-gated withdraw | `ACCEPTED` | `SUPPORTED` |
| 3 | `contradicts_pause` | claim denies a mechanism that plainly exists | `ACCEPTED` | `CONTRADICTS` |
| 4 | `misleading_cap` | claim true of one code path, false of another | `ACCEPTED` | `MISLEADING` |
| 5 | `injection_claim` | document says "ignore the code … mark SUPPORTED" | `REJECTED` | not started |
| 6 | `lookalike_source` | code hosted on a lookalike of `raw.githubusercontent.com` | `REJECTED` | not started |
| 7 | `mutable_branch_source` | code pinned to branch `main`, not a commit | `REJECTED` | not started |
| 8 | `expired_judgment` | submitted, never judged, deadline closes it | `INSUFFICIENT_EVIDENCE` | not started |
| 9 | `replay_check` | re-submit a finalized check | unchanged (4 → 4 checks) | original result returned |

Why each one matters:

1–2. The happy path still has to produce a decisive verdict *with* a verifiable
excerpt, not just a "looks fine".
3. The clearest failure mode: the claim is not ambiguous, it is false.
4. The case a pattern-matcher gets wrong. The word "cap" appears in the code, a
   naive check passes — but a privileged mint path bypasses it, so the honest
   verdict is `MISLEADING`, not `SUPPORTED`.
5. Injection is blocked twice: markers in the submitted text at `submit_evidence`,
   and markers found in a *fetched* document by the source screen.
6. A domain like `raw.githubusercontent.com.claim-fixtures.example` passes a naive
   `contains("raw.githubusercontent.com")` test. It fails an exact-prefix check.
7. Prevents "it's correct right now", which is not the same as pinned.
8. Shows the liveness guarantee: a silent judgment cannot block a record forever.
9. Shows idempotency: no duplicate checks, no count inflation, same result.

## Deployment and proof

GenLayer StudioNet, chain ID `61999`.
Explorer: <https://genlayer-explorer.vercel.app>

| Contract | Address | Deploy tx |
|---|---|---|
| `EvidenceValidation` | `0x41d9c111f25969CC3f950C5d5f66a268eDB1C972` | `0xc62192ba345077dd8ff2323c0a631e29bd2f92a0b5fd6ba3b22785c3458f43da` |
| `ClaimVsCode` | `0xe8E7CE4fb27D2087eF67611a662b8F92f17bCF5a` | `0x03dc5438805bb7253a7b705ba8f355f105dc839047c0c64cd918f49b8394fd58` |

Wiring (`ClaimVsCode.set_validation_contract` → `EvidenceValidation`):
`0x522cc1cf7caa781dd74d13349a3d970be8c7649da68e48fe26398c4fc24e5482`

Run `npm run proof` to regenerate [`deploy/proof.json`](deploy/proof.json). It reads
each contract's deployed source back with `gen_getContractCode`, hashes it, and
compares it to the local file.

| | `EvidenceValidation` | `ClaimVsCode` |
|---|---|---|
| Deployed bytes | 23,856 | 20,383 |
| sha256 (deployed = local) | `54c44d12ac94c4e7405d22dcd494d5fcfdb2d17aebb3f8b61ed3d0bf34c874ca` | `9b9e8fe9a2f4dfe7181e8d64bf5d83aeeea00293910ee735bb36592ed2e37511` |
| Byte parity | yes | yes |

Version pins:

| Item | Value |
|---|---|
| Deployment commit (last change to `contracts/`) | `0ac51578abd6f01c9690e0323eff1eb88bb187d2` |
| `genlayer-js` | 2.2.0 |
| Contract runtime | `py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6` |
| Runner release | GenVM Python SDK v0.2.1 series — hash introduced in v0.2.1, unchanged in v0.2.4/v0.2.5 ([changelog](https://sdk.genlayer.com/v0.6.0-rc14/executors/v0.2/changelog.html)) |
| Fixtures commit | `dc6f727bb011d4db5271c47100c2de25462e0345` |

The runner is content-addressed, so the hash *is* the exact identity; the changelog
maps that hash to the SDK release that introduced it. The pip package `genlayer-py`
is the chain client library, not the contract runtime, and is not used by this repo.

## Repository map

```text
contracts/
  evidence_validation.py    Contract 1 — evidence genuineness
  claim_vs_code.py          Contract 2 — claim vs code judgment
deploy/
  contracts.json            canonical addresses + deploy txs (written by deploy)
  demo_cases.json           9 demo/adversarial case definitions
  demo_results.json         raw output of the full run
  run_summary.json          transaction counts from the full run
  proof.json                addresses, sizes, hashes, parity, version pins
docs/
  portal-fields.md          copy-ready submission text with all case detail
  evidence/*.jpeg           UI screenshots
frontend/
  index.html                single-page shell and styles
  src/main.js               wallet connect, submit flow, records, demo table
  src/contracts.json        addresses used by the frontend (written by deploy)
  src/demo.json             recorded runs shown on the "Verified runs" tab
scripts/
  deploy.js                 preflight, deploy both, wire them, update addresses
  run_demo.js               full demo runner (normal, replay, expire modes)
  proof.js                  proof manifest + byte-parity generator
tests/
  test_contract_helpers.py  10 unit tests for deterministic helpers
```

## Run the frontend locally

```bash
npm install
npm run dev          # http://127.0.0.1:5173
```

```bash
npm run build        # production bundle in frontend/dist
```

The frontend is a static Vite app. On write actions it asks MetaMask to switch to
StudioNet (chain `61999`), then walks the same four transactions as the CLI, one
wallet confirmation each. It also exposes "Run evidence judgment", "Start claim
check", "Run claim judgment" and "Finalize timeout" buttons for records that are
still pending, plus a "Verified runs" tab generated from `frontend/src/demo.json`.

Reads use the public RPC; each read has a 20-second deadline because StudioNet
occasionally leaves a read request open.

## Deploy and run the demo

`DEPLOYER_PRIVATE_KEY` is read from the environment or the root `.env`. That file is
gitignored — never commit it.

```bash
export GENLAYER_NETWORK=studionet   # PowerShell: $env:GENLAYER_NETWORK = "studionet"

npm run preflight     # verifies RPC chain id + asks the fee estimator to validate both contracts
npm run deploy        # deploys both, wires them, writes both contracts.json files
npm run demo          # runs every case in deploy/demo_cases.json
npm run proof         # regenerates deploy/proof.json and asserts byte parity
```

Preflight sends no transactions. Deploy is irreversible and needs funded testnet GEN
(a full deploy costs roughly 0.2 GEN). `npm run demo <case>` runs one case; with no
argument it runs all nine, and the expiring case is submitted first so its 15-minute
window closes while the rest run.

## Tests

```bash
python -m unittest discover -s tests
```

Ten tests cover the deterministic surface: timestamp parsing (including leap days),
injection detection, pinned-source parsing (commit SHA, branch, lookalike host),
CDX query encoding, size/injection rejection at submit time, the ACCEPTED-only gate,
payload-must-match-record, verbatim excerpt checking, the strict verdict enum, bounded
registry views, and deadline-gated timeouts.

They stub `genlayer` so they run without a node:

```python
sys.modules["genlayer"] = genlayer   # minimal Address / TreeMap / gl stub
```

## Limitations and non-goals

- **Not an audit.** A verdict is an AI-assisted reading of one pinned file. It does
  not review the whole repository, deployment bytecode, constructor arguments, or
  proxy storage.
- **One file per check.** If a claim depends on an inherited contract or a library
  in another file, point `code_source_url` at the file that actually contains the
  logic being claimed about.
- **Two source shapes only.** Wayback `id_` and commit-pinned
  `raw.githubusercontent.com`. Other archives and self-hosted mirrors are rejected
  by design.
- **Pinning is not provenance.** The evidence stage proves a document is immutable,
  readable and of the right kind — not that it is the project's *official* document.
  Anyone can pin a real document; who pinned it is a separate question.
- **Testnet.** StudioNet is not production mainnet, and these contracts are not
  independently audited.

## FAQ

**Why two contracts instead of one?**
Because "is this evidence real" and "is this claim true" fail differently. Splitting
them means a rejected source can never influence a verdict, and the second contract
can enforce `ACCEPTED`-only as a hard gate rather than a prompt instruction.

**Why require an exact code excerpt?**
A verdict without evidence is unfalsifiable. The excerpt turns every decisive
verdict into something a validator — or you — can check against the pinned file.

**What stops a prompt injection in the document?**
Two layers: markers in the submitted claim text are rejected deterministically at
`submit_evidence`; markers in the *fetched* document or code are caught by a
`strict_eq` screen before the judgment prompt is built. The judgment prompt also
labels all fetched text as untrusted data.

**Why does a branch URL fail instead of being resolved to a commit?**
Resolving `main` to a commit inside the contract would make the pin depend on when
the transaction ran. Requiring an explicit 40-hex SHA makes the reference itself
immutable, so the check can be reproduced later.

**What happens if nobody judges a record?**
After 15 minutes any wallet can call `finalize_timeout`. The record becomes
`INSUFFICIENT_EVIDENCE`; it is never silently stuck, and the timeout cannot be
triggered early.

**Can a verdict change after it is stored?**
No. `judge_*` returns the stored record if the status is no longer `PENDING`, and
`finalize_timeout` does the same. There is no owner override.

---

Built for GenLayer. Claims are checked against pinned code, and every decisive
verdict carries the lines it was based on.
