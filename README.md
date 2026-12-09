# News Quote Accuracy Verifier

The app validates archived article/source evidence first, then checks the
attributed quote against the accepted primary-source capture.

## Local frontend

```powershell
npm install
npm run dev
```

Create a production bundle with `npm run build`. The frontend reads the network
key and contract addresses from `frontend/src/contracts.json`, and uses MetaMask
for writes. The checked-in configuration points to the current StudioNet
deployment. StudioNet and Bradbury are test networks, not production mainnet.

## Contracts and demo runs

The workflow uses separate, wallet-funded transactions: submit evidence,
request its judgment, create the quote check, then request the quote judgment.
Only accepted evidence can create a quote check, and QuoteMatch independently
reads and verifies that accepted record on-chain. Each judgment starts from an
on-chain `PENDING` record and has a 15-minute grace window. A judgment cannot
start after its deadline. After a deadline,
any wallet can call the relevant `finalize_timeout` method to record
`INSUFFICIENT_EVIDENCE`; the frontend exposes this action for connected
wallets.

Deployment and demo scripts use `DEPLOYER_PRIVATE_KEY` from the environment or
root `.env`. Do not commit that file. `GENLAYER_NETWORK` selects an SDK-supported network; by default, deployment
uses the network key in `deploy/contracts.json`. Before sending any transactions,
run the preflight, which verifies the configured RPC chain ID and asks the
network fee estimator to validate both contracts:

```powershell
$env:GENLAYER_NETWORK = "studionet"
npm run preflight
```

Only after preflight succeeds, deploy the contracts and update both
contract-address files:

```powershell
npm run deploy
npm run demo -- match
```

Deployment is irreversible and requires funded testnet GEN. The current
addresses were deployed to StudioNet (chain ID `61999`) with the explicit
transaction flow and are not production-mainnet contracts. This project is not
a production-mainnet release: the installed SDK does not provide a mainnet
chain configuration. Some SDK testnet definitions share chain ID `4221`; when
using those, confirm MetaMask is using the selected network's RPC URL
(Bradbury: `https://rpc.testnet-chain.genlayer.com`).

Run `npm run demo` without a case name to run all cases. Successful demo runs
update `deploy/demo_results.json` and the frontend's recorded-run data.

Contract helper tests can be run with:

```powershell
python -m unittest discover -s tests
```
