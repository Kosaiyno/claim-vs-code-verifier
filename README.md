# Claim vs Code Verifier

Does a project's published claim about its own code actually match the pinned
code? This app pins both sides, validates that the evidence is genuine, then
asks a second contract to reason over the claim and the code.

- Claim document: a pinned snapshot — either an immutable Wayback `id_` capture
  or a `raw.githubusercontent.com` file at a 40-character commit SHA (a README
  or docs file in the project's own repo).
- Code source: the actual source file, pinned to a 40-character commit SHA on
  `raw.githubusercontent.com`, or an immutable Wayback capture.
- Claimed behavior: the specific statement being checked, e.g. "max supply is
  capped at 1,000,000 tokens" or "only the treasury address can call withdraw".

Contract #1 validates the evidence: both sources must be genuinely pinned, a
lookalike host or mutable branch is rejected, and prompt-injection text in a
fetched source is rejected before it can influence the judgment. Only
`ACCEPTED` evidence can create a check.

Contract #2 judges claim vs code and returns `SUPPORTED`, `MISLEADING`,
`CONTRADICTS`, or `INSUFFICIENT_EVIDENCE`, plus the exact contiguous code lines
it relied on. Every validator independently re-fetches the pinned code and
checks that those lines appear verbatim.

## Local frontend

```powershell
npm install
npm run dev
```

Create a production bundle with `npm run build`. The frontend reads the network
key and contract addresses from `frontend/src/contracts.json`, and uses MetaMask
for writes. The checked-in configuration points to the current StudioNet
deployment. StudioNet is a test network, not production mainnet.

## Contracts and demo runs

The workflow uses separate, wallet-funded transactions: submit evidence,
request its judgment, create the claim check, then request the claim judgment.
Only accepted evidence can create a check, and `ClaimVsCode` independently
reads and verifies that accepted record on-chain. Each judgment starts from an
on-chain `PENDING` record and has a 15-minute grace window. A judgment cannot
start after its deadline. After a deadline, any wallet can call the relevant
`finalize_timeout` method to record `INSUFFICIENT_EVIDENCE`; the frontend
exposes this action for connected wallets.

Deployment and demo scripts use `DEPLOYER_PRIVATE_KEY` from the environment or
root `.env`. Do not commit that file. `GENLAYER_NETWORK` selects an SDK-supported
network; by default, deployment uses the network key in `deploy/contracts.json`.
Before sending any transactions, run the preflight, which verifies the
configured RPC chain ID and asks the network fee estimator to validate both
contracts:

```powershell
$env:GENLAYER_NETWORK = "studionet"
npm run preflight
```

Only after preflight succeeds, deploy the contracts and update both
contract-address files:

```powershell
npm run deploy
npm run demo -- all
```

Deployment is irreversible and requires funded testnet GEN. The current
addresses were deployed to StudioNet (chain ID `61999`). This is not a
production-mainnet release.

Run `npm run demo` without a case name to run every case in
`deploy/demo_cases.json`, including the adversarial set. Successful runs update
`deploy/demo_results.json`, `deploy/run_summary.json`, and the frontend's
recorded-run data. The expiring case is submitted first and finalized after its
grace window, so a full run takes longer than the others.

The synthetic fixtures used by the demo live in the public
[`Kosaiyno/claim-code-fixtures`](https://github.com/Kosaiyno/claim-code-fixtures)
repository and are pinned by commit SHA.

Contract helper tests can be run with:

```powershell
python -m unittest discover -s tests
```
