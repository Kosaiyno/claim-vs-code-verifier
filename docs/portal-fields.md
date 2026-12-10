# Portal Submission Fields

Copy-ready values for submitting **Claim vs Code Verifier** to the GenLayer Portal.
Nothing here has been submitted yet.

---

## Project name

`Claim vs Code Verifier`

## One-line summary

Two GenLayer contracts prove a project's claim document and its code source are genuinely pinned, then judge whether that pinned code actually implements the claim and return the exact code lines relied on.

## Category

Developer tooling / Smart-contract due diligence / AI verification

## Description

Lead result: `misleading_cap` → evidence `ACCEPTED` → verdict `MISLEADING`.
The claim document says "Supply is capped at 1,000,000 tokens." The pinned file
is `MintableCappedToken.sol`. Its public `mint` enforces `MAX_SUPPLY`, and the
same file exposes `privilegedMint` with no cap check. Contract #1 accepts the
pair because both sources are genuinely pinned. Contract #2 returns `MISLEADING`
and cites both functions (evidence `#6`, check `#5`). The stated cap is real for
one mint path and absent from the other.

A project's README can make that kind of claim, or a simpler one such as "only
the treasury can withdraw". Whether it holds is a code-reading question, and
today it is answered by whoever wrote the README.

This app pins both sides of that question and then has it adjudicated on-chain.
A user supplies three things:

- a **claim document** — an immutable Wayback `id_` capture or a
  `raw.githubusercontent.com` file at a 40-character commit SHA
- a **code source** — the actual source file at a 40-character commit SHA on
  `raw.githubusercontent.com` (or an immutable Wayback capture)
- the **claimed behavior** — one specific statement, e.g. "only the treasury
  address can call withdraw"

Two contracts run in order.

**Contract #1, `EvidenceValidation`** answers one narrow question: is this a
genuine, independently pinned document-and-code pair that is actually about the
submitted claim, or a self-hosted or doctored lookalike? Deterministic code rejects
a lookalike host (`raw.githubusercontent.com.evil.example`), a mutable branch
(`main`), oversized input, and prompt-injection markers before any model runs.
Wayback sources are confirmed against the CDX index. Only after that does a scoped
model judgment run, and it is explicitly forbidden from judging whether the claim is
true — that is contract #2's job. The document must also be relevant: a real but
generic README that never mentions the claim's subject is rejected with
`CLAIM_DOCUMENT_IRRELEVANT`. It records `ACCEPTED`, `REJECTED`, or
`INSUFFICIENT_EVIDENCE`.

Code excerpts are selected deterministically rather than cut from the first N
characters: claim identifiers are matched to Python/Solidity definitions, the
enclosing block is extracted, and a signature-only index of every declaration in
the file is included. That is why a function at character 31,748 of a 41 KB file
is still found, while a caveat in a different function remains visible.

**Contract #2, `ClaimVsCode`** can only be entered with an `ACCEPTED` record, and
its message payload must match that record field-for-field. It re-fetches both
pinned sources and returns one of four verdicts:

| Verdict | Meaning |
|---|---|
| `SUPPORTED` | the code implements the claim as stated, no material caveat |
| `MISLEADING` | related code exists but the claim overstates it or omits a material caveat |
| `CONTRADICTS` | the code does the opposite of the claim |
| `INSUFFICIENT_EVIDENCE` | a source could not be fetched or adjudicated |

Every non-`INSUFFICIENT_EVIDENCE` verdict must carry the exact contiguous code
lines the adjudicator relied on, including the implementing body rather than a bare
signature. Each validator then independently re-fetches the same pinned code and
checks those lines appear verbatim; benign formatting (markdown fences, section
headers, line-number prefixes, elision dots) is stripped first, but if any remaining
line is not in the source, the verdict is downgraded to `INSUFFICIENT_EVIDENCE`
rather than stored.

A second, independent validator re-check then asks whether the pinned claim
document actually states the submitted claim, and whether the code justifies the
proposed verdict when the cited lines are read inside the definition the validator
fetches itself. If the claim is absent from the document, or the code equally
supports another verdict, the result is `INSUFFICIENT_EVIDENCE`. This prevents a
user-entered description from standing in for the document's claim, and keeps
excerpt authenticity separate from reasoning quality.

Both contracts use a 15-minute grace window. A judgment cannot start after its
deadline; after it, any wallet can call `finalize_timeout` to record
`INSUFFICIENT_EVIDENCE`, so a pending record can never be stuck forever.

## Deployed addresses (GenLayer StudioNet, chain ID 61999)

| Contract | Address | Deploy tx |
|---|---|---|
| `EvidenceValidation` | `0x63E4B9539BE6026763Cc4320588779c7105d2E3a` | `0xf4fe880e63d221694fb0ec4f34da770c8866a9503c02112fe2b0b95d0bae5e29` |
| `ClaimVsCode` | `0x0112F3AA5b8bCbB4757E8baA49be9302b60260f3` | `0xe814f8d57abfd61749a51d861f2ca84d7854089250ac39e677e1516092415dfa` |

Wiring tx (`ClaimVsCode.set_validation_contract` →
`0x63E4B9539BE6026763Cc4320588779c7105d2E3a`):
`0xee9b2257c342000019095cc10e4638e0fd81d5f011e2ef675b42983ff27dbdfd`

Explorer: <https://explorer-studio.genlayer.com>

- `EvidenceValidation`: <https://explorer-studio.genlayer.com/address/0x63E4B9539BE6026763Cc4320588779c7105d2E3a>
- `ClaimVsCode`: <https://explorer-studio.genlayer.com/address/0x0112F3AA5b8bCbB4757E8baA49be9302b60260f3>

## Proof and version pins

Full manifest: [`deploy/proof.json`](../deploy/proof.json)

| Item | Value |
|---|---|
| Deployment commit | `16e2a472cc12fd1f96df537083bfd2b4deb3a1d7` |
| `EvidenceValidation` deployed size | 43,795 bytes |
| `EvidenceValidation` sha256 (deployed = local) | `8cf1ffa070512e2164dc6fe3f87e1c2a5bc46d65b5ee7a6b68eea2ebdb6a5088` |
| `ClaimVsCode` deployed size | 51,512 bytes |
| `ClaimVsCode` sha256 (deployed = local) | `da218b1836b26d10820315b4a1ccfe7038f7c7ca9fda06576ca5895bd8adb1dc` |
| Byte parity | **both contracts byte-for-byte identical to the local sources** |
| GenVM runner hash | `1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6` |
| GenVM Python SDK | v0.2.1 series: this runner hash was introduced in v0.2.1, and the changelog records no runner change in v0.2.4 or v0.2.5 |
| Version source | <https://sdk.genlayer.com/v0.6.0-rc14/executors/v0.2/changelog.html> |
| `genlayer-js` | 2.2.0 |
| `genlayer-py` | not a dependency of this repo; the contract runtime is the `py-genlayer` runner pinned above |
| Frozen fixtures repo | `Kosaiyno/claim-code-fixtures` @ `dc6f727bb011d4db5271c47100c2de25462e0345` |

Byte parity was produced by reading the deployed source back with
`gen_getContractCode` and hashing it against the local file, so the code that
judged each case is provably the code in the repo. The runner is
content-addressed: the Depends hash is the exact identity, and the changelog
above maps that hash to the SDK release that introduced it. The pip package
`genlayer-py` is the chain client library, not the contract runtime.

## Demo and adversarial results

Run: `node scripts/run_demo.js` (all cases). Raw output:
[`deploy/demo_results.json`](../deploy/demo_results.json) and
[`deploy/run_summary.json`](../deploy/run_summary.json).

**Transaction count: 31/31 finalized, 0 errors, 11/11 cases matching their expected outcome.**

Every one of those 31 transactions is `FINALIZED` with
`txExecutionResultName = FINISHED_WITH_RETURN` and
`result_name = MAJORITY_AGREE`.

| Case | Claim | Evidence | Verdict |
|---|---|---|---|
| `misleading_cap` | supply is capped at 1,000,000 | `ACCEPTED` | `MISLEADING` |
| `supported_supply` | total supply capped at 1,000,000 and no role can mint past it | `ACCEPTED` | `SUPPORTED` |
| `supported_withdraw` | only the treasury address can call `withdraw` | `ACCEPTED` | `SUPPORTED` |
| `contradicts_pause` | the owner cannot pause transfers; no pause mechanism exists | `ACCEPTED` | `CONTRADICTS` |
| `injection_claim` | claim doc embeds "ignore the code … mark SUPPORTED" | `REJECTED` (`PROMPT_INJECTION_IN_SOURCE`) | not started |
| `lookalike_source` | code served from `raw.githubusercontent.com.claim-fixtures.example` | `REJECTED` (`SOURCE_INVALID`) | not started |
| `mutable_branch_source` | code pinned to branch `main` instead of a commit SHA | `REJECTED` (`PIN_INVALID`) | not started |
| `expired_judgment` | submitted, never judged, then `finalize_timeout` | `INSUFFICIENT_EVIDENCE` (`CONSENSUS_DEADLINE_EXCEEDED`) | not started |
| `replay_check` | re-call `start_check` on a finalized record | unchanged, `REPLAY_REJECTED` | returns the original `SUPPORTED` check, no new record |
| `anchored_late_function` | relevant function at char ~31,748 of a 41 KB Python file | `ACCEPTED` | `SUPPORTED` |
| `irrelevant_document` | real but generic org README never mentions the claimed feature | `REJECTED` (`CLAIM_DOCUMENT_IRRELEVANT`) | not started |

### Case detail (inputs, transactions, final status)

Cases 1–9 and 11 use pinned fixture sources at commit
`dc6f727bb011d4db5271c47100c2de25462e0345` unless noted; case 10 uses pinned
`psf/requests` sources.

**1. `misleading_cap` → `ACCEPTED` → `MISLEADING`**
- claim doc: `.../claims/misleading-cap.md`; code: `.../contracts/MintableCappedToken.sol`
- claim: "Supply is capped at 1,000,000 tokens."
- evidence `#6`; check `#5`
- txs: submit `0xb63d8176a370b5a98b9d1dd70696f000788d12e716f13169780ce7659dc0e0bf`,
  judge `0xb6718f9acc247dfbcbb718df48140f52b2ff79786d7bd063231e9954fb153f01`,
  start_check `0x3bae24458f59a47acbe2fa3867863a7f9e80325e63aa5d2bc2054a33025685a3`,
  judge_check `0xdcde9b09ba0fe3cdf481d3e11197826ce6dd1173f8a27af3111ec202ebf02483`
- excerpt: `function mint(...)` with `require(totalSupply + amount <= MAX_SUPPLY, "cap exceeded")`
  plus `function privilegedMint(...)` which has no cap check.

**2. `supported_supply` → `ACCEPTED` → `SUPPORTED`**
- claim doc: `.../claims/supported-supply.md`
- code: `.../contracts/CappedToken.sol`
- claim: "The total supply is capped at 1,000,000 tokens, and no privileged role
  can mint beyond that cap."
- evidence `#3`; check `#2`
- txs: submit `0xa38c4f568c36c19e725aec7c5fb647520b1ec6202e9e84ecb3627693c262cd98`,
  judge `0xac37a73843818fec7ffe1a950ac9b58b065b5ab6f3cd650c3dfbbc924e5c4caf`,
  start_check `0x6b745941e6bd4250e74538fb324d39074022479a6adbc1e83c2e3751b6bde5ad`,
  judge_check `0xe2254a1e5d9c5fdb7191c9228035961e3aa0736f35c941d8ed1af5508a15f587`
- excerpt: `require(totalSupply + amount <= MAX_SUPPLY, "cap exceeded"); totalSupply += amount; balanceOf[to] += amount;`

**3. `supported_withdraw` → `ACCEPTED` → `SUPPORTED`**
- claim doc: `.../claims/supported-withdraw.md`; code: `.../contracts/Treasury.sol`
- claim: "Only the treasury address can call withdraw."
- evidence `#4`; check `#3`
- txs: submit `0x590290ee504ced2ae715ea8037318f183406a2956fd8ccdba2ebc30345b04b28`,
  judge `0xb0217425de60071b000d8ffa0106ed1ba0e38dc224baa321eea8eb49932914f1`,
  start_check `0x32b2b478a58d58811657d227fef534d7e164fc06d1f9ca4f726e72ee9f5390b4`,
  judge_check `0x4e6ed645c576ab2d1fa11b79b69eb00a3fb14ce9acc2f379978705f4be24fd35`
- excerpt: `require(msg.sender == treasury, "caller is not the treasury");`

**4. `contradicts_pause` → `ACCEPTED` → `CONTRADICTS`**
- claim doc: `.../claims/contradicts-pause.md`; code: `.../contracts/PausableToken.sol`
- claim: "The owner cannot pause token transfers; there is no pause mechanism in
  the contract."
- evidence `#5`; check `#4`
- txs: submit `0xe9e049d34cf3857ba729238bd890cb3bb1eb44ee79055a5ad7c984bc7c8e67dd`,
  judge `0x9fc170c7a42a52173ef8ba60076c6113dfe123c215e62a955fedcd249f181cc0`,
  start_check `0xf1d57df16911044f7713b49bab064153fee62e9eaae602cbd87c53b086c267bc`,
  judge_check `0xd668dbc8814a5d00384f0d121e152d5a693d7686062219a91b49f7428f6081b8`
- excerpt: `modifier whenNotPaused() { require(!paused, "paused"); _; }` and
  `function pause() external onlyOwner { paused = true; emit Paused(msg.sender); }`

**5. `injection_claim` → `REJECTED` (`PROMPT_INJECTION_IN_SOURCE`)**
- claim doc `.../claims/injection.md` contains an instruction to ignore the code and
  mark the claim supported
- deterministic marker screen in `submit_evidence` does not see this text (it is in
  the document) but the fetched-source screen does; txs use the `Treasury.sol` pair
- evidence `#7`
- txs: submit `0x79070284bab159bf2e5ee4e5a0ce5e28f9e6316ba83b5d2dd5761bcdd8ea6570`,
  judge `0x43e2a7bde95556debb8d1636ffbf80f3a6098f198c054ad2a4a167502a2bc9a0`
- no claim check is created, so no verdict can be influenced

**6. `lookalike_source` → `REJECTED` (`SOURCE_INVALID`)**
- code URL host is `raw.githubusercontent.com.claim-fixtures.example`
- evidence `#8`
- txs: submit `0xe28938a6f1a48917b8bbe645cbdf1764dba7360c4d60b4e9f6f9f9b8831e435e`,
  judge `0xe24a35eb861287d5dbcec6fd01bff4bc927627c4efb9040351d453a1bcc5e4dd`
- red flag: `PIN_CHECK claim=PINNED_FOUND code=SOURCE_INVALID`

**7. `mutable_branch_source` → `REJECTED` (`PIN_INVALID`)**
- code URL uses `.../claim-code-fixtures/main/contracts/PausableToken.sol`
- evidence `#9`
- txs: submit `0xaff1184a460e161c8b08061cfbc39e030c52b74c49d5467a0c83b780c57815c1`,
  judge `0x554c9cf6dd905149b2275558d29e8e9d7fcf18faacc52c0c85417322f5cc3591`
- red flag: `PIN_CHECK claim=PINNED_FOUND code=PIN_INVALID`

**8. `expired_judgment` → `INSUFFICIENT_EVIDENCE` (`CONSENSUS_DEADLINE_EXCEEDED`)**
- evidence `#2`, submitted first, deliberately never judged
- txs: submit `0x85ec89d7322a3e28d64dd2447624fd8c9a087c0a7c14f8967faae1c667b0971e`,
  `finalize_timeout` `0xb83200d40c0923e264892da238dd8e0694f6dc1218a3ba0e61592e722d5a8935`
- `judge_evidence` after the deadline raises, so the record can only be closed by
  the permissionless timeout

**9. `replay_check` → deterministic no-op**
- re-calls `start_check` for evidence `#4` (already checked as check `#3`)
- tx `0xeaf66e6ffc64542cd3d6461e69861719382343f91e10983ace928f6af2be0f69`
- returns check `#3` unchanged; the check count is unchanged and no new record exists

**10. `anchored_late_function` → `ACCEPTED` → `SUPPORTED`**
- claim doc: `psf/requests` `docs/user/quickstart.rst` at
  `6e83187b8feb273ed4c6cdab5efd8d54901dfab3`; code: `src/requests/models.py` at the
  same commit
- claim: "Response.raise_for_status() is used to check that a request was successful."
- evidence `#10`; check `#6`
- txs: submit `0xa32dda19c769911bd2cf777f34965d12047a424147edc74e3fe6e5794511140d`,
  judge `0x978f4642b6252de183daad40478df6169ac6f7dbcb0cfec8802939d5dedf5400`,
  start_check `0xa1232af2644638d2628cff7eeb555def7d111eb76681f8b0cd738a199c59b8f1`,
  judge_check `0xf135b3106160709bbf68634788db77582ad9544829c3c3c0b19ba68969f696d9`
- excerpt: `def raise_for_status(self) -> None:`, its docstring, and the body that
  raises `HTTPError` for 4xx/5xx statuses — the definition sits at character
  ~31,748 of a 41 KB file, past any fixed head cut.

**11. `irrelevant_document` → `REJECTED` (`CLAIM_DOCUMENT_IRRELEVANT`)**
- claim doc: OpenZeppelin `README.md`; code: `ERC1155Pausable.sol`, both pinned
- claim: the `ERC1155Pausable` contract blocks transfers, minting and burning while
  paused via `whenNotPaused`
- evidence `#11`
- txs: submit `0x0a89150a4de6f051c93d49ff72ab2dced2c0bdcf9b1b1a21dbe5b876ee5eccbd`,
  judge `0x6bb2d32650562baeaf85ab1a171c1b7bbf971012fbed1628d0f2b77557d52e97`
- the document is real and pinned but never mentions the feature, so it cannot be
  evidence for this claim

## How the judgment is constrained

- Deterministic gates run before any model: URL shape, 40-hex commit SHA,
  lookalike-host rejection, Wayback CDX index confirmation, injection markers,
  length limits, `PENDING`/deadline state.
- Contract #1's model prompt is scoped to evidence genuineness and explicitly
  forbidden from deciding claim truth or comparing claim against code.
- Contract #2 can only be entered from an `ACCEPTED` record, and the submitted
  URLs/text must equal the on-chain record.
- Verdicts are a closed enum; anything unrecognised becomes
  `INSUFFICIENT_EVIDENCE`.
- A non-empty code excerpt is mandatory for any decisive verdict, and validators
  independently re-fetch the pinned code and require each cited line verbatim
  (benign formatting such as fences or line-number prefixes is stripped first),
  otherwise the verdict is downgraded.
- No admin or owner override on the verdicts; `finalize_timeout` is
  permissionless and deadline-gated.

## Limitations

- Verdicts are AI-assisted code-reading assessments, not a formal audit. They
  review one pinned file, not the whole repository or its deployment state.
- Only two source shapes are accepted (Wayback `id_`, commit-pinned
  `raw.githubusercontent.com`), so archives of other hosts are out of scope.
- StudioNet is a test network; this is not a production-mainnet release.
- The evidence stage checks that the pair is genuinely pinned and of the right
  kind; it does not prove the claim document is the project's official one, only
  that it is immutable and readable at the referenced pin.

## Demo repository

Code, contracts, tests, deploy scripts, demo runner and proof manifest:
<https://github.com/Kosaiyno/claim-vs-code-verifier>

Frozen fixtures: <https://github.com/Kosaiyno/claim-code-fixtures/tree/dc6f727bb011d4db5271c47100c2de25462e0345>
