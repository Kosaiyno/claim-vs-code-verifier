const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execSync } = require('child_process');
const { createClient, chains } = require('genlayer-js');

const root = path.join(__dirname, '..');
const contracts = JSON.parse(fs.readFileSync(path.join(root, 'deploy', 'contracts.json'), 'utf8'));
const chain = chains[contracts.networkKey || 'studionet'];
const client = createClient({ chain });

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function dependsHash(source) {
  const match = source.match(/py-genlayer:([0-9a-z]+)/);
  return match ? match[1] : null;
}

function gitCommit() {
  try {
    return execSync('git rev-parse HEAD', { cwd: root }).toString().trim();
  } catch {
    return null;
  }
}

function packageVersion(name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8')).version;
  } catch {
    return null;
  }
}

async function describe(name, address, file) {
  const localPath = path.join(root, 'contracts', file);
  const local = fs.readFileSync(localPath);
  const onchainText = await client.getContractCode(address);
  const onchain = Buffer.from(onchainText, 'utf8');
  return {
    name,
    address,
    sourceFile: `contracts/${file}`,
    deployedByteSize: onchain.length,
    localByteSize: local.length,
    deployedSha256: sha256(onchain),
    localSha256: sha256(local),
    byteParity: onchain.equals(local),
    genvmRunner: dependsHash(local.toString('utf8')),
    deployTx: contracts[name].deployTx || null
  };
}

(async () => {
  const evidence = await describe('EvidenceValidation', contracts.EvidenceValidation.address, 'evidence_validation.py');
  const claim = await describe('ClaimVsCode', contracts.ClaimVsCode.address, 'claim_vs_code.py');

  const proof = {
    project: 'Claim vs Code Verifier',
    network: contracts.network,
    networkKey: contracts.networkKey,
    chainId: contracts.chainId,
    explorerUrl: contracts.explorerUrl,
    generatedAt: new Date().toISOString(),
    deploymentCommit: gitCommit(),
    contracts: [evidence, claim],
    wiring: {
      contract: 'ClaimVsCode',
      method: 'set_validation_contract',
      evidenceAddress: contracts.EvidenceValidation.address,
      tx: contracts.ClaimVsCode.wireTx || null
    },
    sdks: {
      genlayerJs: packageVersion('genlayer-js'),
      genlayerPy: 'not installed locally; contract runtime is pinned by the py-genlayer Depends hash in each source header'
    },
    fixtures: {
      repository: 'https://github.com/Kosaiyno/claim-code-fixtures',
      commit: 'dc6f727bb011d4db5271c47100c2de25462e0345'
    }
  };
  fs.writeFileSync(path.join(root, 'deploy', 'proof.json'), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify(proof, null, 2));
  if (!proof.contracts.every(contract => contract.byteParity)) {
    console.error('BYTE PARITY FAILED');
    process.exit(2);
  }
})().catch(error => {
  console.error('FAILED', error?.message || error);
  process.exit(1);
});
