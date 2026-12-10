const path = require('path');
const fs = require('fs');
const { createClient, createAccount, chains } = require('genlayer-js');
const { formatUnits } = require('viem');

const root = path.join(__dirname, '..');
const configuredNetwork = JSON.parse(
  fs.readFileSync(path.join(root, 'deploy', 'contracts.json'), 'utf8')
).networkKey;
const networkKey = process.env.GENLAYER_NETWORK || configuredNetwork || 'testnetBradbury';
const chain = chains[networkKey];
if (!chain) {
  throw new Error(`Unsupported GenLayer network "${networkKey}". Choose a network exported by genlayer-js.`);
}

// genlayer-js 2.2.0 still carries a stale blockExplorers entry, so the
// explorer URL is mapped explicitly from the network alias instead.
const EXPLORER_URLS = {
  studionet: 'https://explorer-studio.genlayer.com',
  studioDevnet: 'https://explorer-studio-dev.genlayer.com',
  localnet: 'http://localhost:8080',
};
const explorerUrl = EXPLORER_URLS[networkKey] || chain.blockExplorers?.default?.url || '';

function readPrivateKey() {
  let privateKey = process.env.DEPLOYER_PRIVATE_KEY;
  const envPath = path.join(root, '.env');
  if (!privateKey && fs.existsSync(envPath)) {
    const env = fs.readFileSync(envPath, 'utf8');
    privateKey = env.match(/^\s*DEPLOYER_PRIVATE_KEY\s*=\s*(.*?)\s*$/m)?.[1];
  }
  privateKey = String(privateKey || '').trim().replace(/^['"]|['"]$/g, '');
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
    throw new Error('Set DEPLOYER_PRIVATE_KEY to a valid 32-byte key in the environment or root .env file.');
  }
  return privateKey;
}

const account = createAccount(readPrivateKey());
const client = createClient({ chain, account });

async function estimateDeployment(code) {
  return client.estimateTransactionFees({
    account: account.address,
    code,
    args: [],
    leaderOnly: false
  });
}

async function waitForSuccessfulTransaction(hash, label) {
  await client.waitForTransactionReceipt({ hash, waitUntil: 'finalized', retries: 60, interval: 5000 });
  const transaction = await client.getTransaction({ hash });
  if (transaction.txExecutionResultName !== 'FINISHED_WITH_RETURN' || transaction.result_name === 'MAJORITY_DISAGREE') {
    throw new Error(
      `${label} did not execute successfully (${transaction.result_name || transaction.txExecutionResultName || 'unknown'}); tx ${hash}.`
    );
  }
  return transaction;
}

async function deploy(file, code, fees) {
  const tx = await client.deployContract({
    code,
    args: [],
    leaderOnly: false,
    fees: {
      distribution: fees.distribution,
      feeValue: fees.feeValue,
      messageAllocations: fees.messageAllocations
    }
  });
  const transaction = await waitForSuccessfulTransaction(tx, file);
  if (!transaction.recipient) throw new Error(`${file} executed but no contract address was returned.`);
  console.log(file, '->', transaction.recipient, 'tx', tx);
  return { address: transaction.recipient, deployTx: tx };
}

async function write(address, functionName, args) {
  const e = await client.estimateTransactionFeesForWrite({ address, functionName, args, value: 0n, leaderOnly: false });
  return client.writeContract({
    address, functionName, args, value: 0n, leaderOnly: false,
    fees: { distribution: e.distribution, feeValue: e.feeValue, messageAllocations: e.messageAllocations }
  });
}

(async () => {
  const networkId = await client.request({ method: 'eth_chainId', params: [] });
  if (BigInt(networkId) !== BigInt(chain.id)) {
    throw new Error(`RPC chain ID ${networkId} does not match ${chain.name} (${chain.id}).`);
  }

  const evidenceCode = fs.readFileSync(path.join(root, 'contracts', 'evidence_validation.py'), 'utf8');
  const checkCode = fs.readFileSync(path.join(root, 'contracts', 'claim_vs_code.py'), 'utf8');
  console.log(`Preflighting both contracts on ${chain.name} (${chain.id})...`);
  const [evidenceFees, checkFees] = await Promise.all([
    estimateDeployment(evidenceCode),
    estimateDeployment(checkCode)
  ]);
  const balance = await client.getBalance({ address: account.address });
  const estimatedDeploymentFees = BigInt(evidenceFees.feeValue) + BigInt(checkFees.feeValue);
  if (balance < estimatedDeploymentFees) {
    throw new Error(
      `Insufficient ${chain.name} GEN for deployment: ${formatUnits(balance, 18)} available, ` +
      `at least ${formatUnits(estimatedDeploymentFees, 18)} estimated. ` +
      `Fund deployer ${account.address}; no transaction was sent.`
    );
  }
  console.log(
    `Deployer balance: ${formatUnits(balance, 18)} GEN; ` +
    `estimated contract creation fees: at least ${formatUnits(estimatedDeploymentFees, 18)} GEN (wiring not included).`
  );
  if (process.argv.includes('--preflight')) {
    console.log('Preflight passed. No transactions were sent.');
    return;
  }

  const evidence = await deploy('evidence_validation.py', evidenceCode, evidenceFees);
  const claimCheck = await deploy('claim_vs_code.py', checkCode, checkFees);

  console.log('wiring ClaimVsCode to EvidenceValidation...');
  const validationWireTx = await write(claimCheck.address, 'set_validation_contract', [evidence.address]);
  await waitForSuccessfulTransaction(validationWireTx, 'ClaimVsCode evidence-contract wiring');

  const wiredEvidence = await client.readContract({
    address: claimCheck.address,
    functionName: 'get_validation_contract'
  });
  if (String(wiredEvidence).toLowerCase() !== evidence.address.toLowerCase()) {
    throw new Error('Contract wiring verification failed; address files were not updated.');
  }

  const out = {
    network: chain.name,
    networkKey,
    chainId: chain.id,
    explorerUrl,
    EvidenceValidation: { address: evidence.address, deployTx: evidence.deployTx },
    ClaimVsCode: { address: claimCheck.address, deployTx: claimCheck.deployTx, wireTx: validationWireTx }
  };
  const output = JSON.stringify(out, null, 2);
  const deploymentConfig = path.join(root, 'deploy', 'contracts.json');
  const frontendConfig = path.join(root, 'frontend', 'src', 'contracts.json');
  fs.writeFileSync(`${deploymentConfig}.tmp`, output);
  fs.writeFileSync(`${frontendConfig}.tmp`, output);
  fs.renameSync(`${deploymentConfig}.tmp`, deploymentConfig);
  fs.renameSync(`${frontendConfig}.tmp`, frontendConfig);
  console.log(JSON.stringify(out, null, 2));
})().catch(e => { console.error('FAILED', e?.message || e); process.exit(1); });
