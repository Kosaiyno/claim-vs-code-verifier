const path = require('path');
const fs = require('fs');
const {
  createClient,
  createAccount,
  chains
} = require('genlayer-js');

const root = path.join(__dirname, '..');
const contracts = JSON.parse(fs.readFileSync(path.join(root, 'deploy', 'contracts.json'), 'utf8'));
const networkKey = contracts.networkKey || 'studionet';
const chain = chains[networkKey];
if (!chain) throw new Error(`Unsupported GenLayer network "${networkKey}".`);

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

const EV = contracts.EvidenceValidation.address;
const CV = contracts.ClaimVsCode.address;
const casesFile = path.join(root, 'deploy', 'demo_cases.json');
const resultsFile = path.join(root, 'deploy', 'demo_results.json');
const frontendDemoFile = path.join(root, 'frontend', 'src', 'demo.json');
const spec = JSON.parse(fs.readFileSync(casesFile, 'utf8'));
const results = fs.existsSync(resultsFile) ? JSON.parse(fs.readFileSync(resultsFile, 'utf8')) : {};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function readJson(address, fn, args) {
  const raw = await client.readContract({ address, functionName: fn, args });
  const s = String(raw);
  try { return JSON.parse(s); } catch (e) { return { raw: s }; }
}

async function waitFinalized(hash) {
  let last = null;
  for (let attempt = 0; attempt < 240; attempt++) {
    const transaction = await client.getTransaction({ hash }).catch(() => null);
    if (transaction) {
      last = transaction;
      const status = String(transaction.statusName || transaction.status || '').toUpperCase();
      if ((status === 'FINALIZED' || Number(transaction.status) === 7) && transaction.txExecutionResultName) {
        return transaction;
      }
    }
    await sleep(5000);
  }
  const detail = last ? JSON.stringify({ status: last.statusName || last.status, exec: last.txExecutionResultName }) : 'no receipt';
  throw new Error(`Transaction ${hash} did not finalize in 20 minutes (${detail}).`);
}

async function send(address, functionName, args) {
  const fees = await client.estimateTransactionFeesForWrite({
    address,
    functionName,
    args,
    value: 0n,
    leaderOnly: false
  });
  const hash = await client.writeContract({
    address, functionName, args, value: 0n, leaderOnly: false,
    fees: {
      distribution: fees.distribution,
      feeValue: fees.feeValue,
      messageAllocations: fees.messageAllocations || []
    }
  });
  const transaction = await waitFinalized(hash);
  if (transaction.txExecutionResultName !== 'FINISHED_WITH_RETURN') {
    throw new Error(`${functionName} transaction ${hash} did not execute successfully (${transaction.txExecutionResultName || 'unknown'}).`);
  }
  if (transaction.result_name && transaction.result_name !== 'MAJORITY_AGREE' && transaction.result_name !== 'SUCCESS') {
    throw new Error(`${functionName} transaction ${hash} ended ${transaction.result_name}.`);
  }
  return {
    hash,
    status: String(transaction.statusName || transaction.status || 'FINALIZED').toUpperCase(),
    exec: transaction.txExecutionResultName,
    result: transaction.result_name || ''
  };
}

function writeFrontendDemo() {
  const frontendDemo = Object.entries(results).map(([key, result]) => ({
    key,
    label: result.label,
    claim: result.claim,
    claimDocument: result.claimDocument,
    codeSource: result.codeSource,
    expected: result.expect,
    evidenceStatus: result.evidenceStatus,
    verdict: result.verdict,
    evidenceDetail: result.evidenceDetail,
    redFlag: result.redFlag,
    excerpt: result.excerpt,
    rationale: result.rationale,
    evidenceId: result.evidenceId,
    checkId: result.checkId,
    transactions: result.transactions || []
  }));
  fs.writeFileSync(frontendDemoFile, JSON.stringify(frontendDemo, null, 2));
}

function persist() {
  fs.writeFileSync(resultsFile, JSON.stringify(results, null, 2));
  writeFrontendDemo();
}

async function findEvidence(startId, endId, c) {
  for (let id = startId + 1; id <= endId; id++) {
    const candidate = await readJson(EV, 'get_validation', [id]);
    if (
      candidate &&
      String(candidate.claim_document_url) === c.claimDocument &&
      String(candidate.code_source_url) === c.codeSource &&
      String(candidate.claimed_behavior_text) === c.claim
    ) return candidate;
  }
  return null;
}

async function submitCase(name, c) {
  const before = Number(String(await client.readContract({ address: EV, functionName: 'get_last_id', args: [] })));
  const tx = await send(EV, 'submit_evidence', [c.claimDocument, c.codeSource, c.claim]);
  const after = Number(String(await client.readContract({ address: EV, functionName: 'get_last_id', args: [] })));
  const evidence = await findEvidence(before, after, c);
  if (!evidence) throw new Error(`Evidence for ${name} finalized, but the record could not be found.`);
  return { tx, evidence };
}

async function runNormalCase(name, c) {
  console.log('\n=== ' + name + ' :: ' + c.label);
  const row = {
    label: c.label,
    claim: c.claim,
    claimDocument: c.claimDocument,
    codeSource: c.codeSource,
    expect: c.expect,
    transactions: []
  };
  const { tx: submitTx, evidence } = await submitCase(name, c);
  row.submitTx = submitTx.hash;
  row.transactions.push({ role: 'submit_evidence', ...submitTx });
  row.evidenceId = evidence.id;
  row.claimDocumentPin = evidence.claim_document_pin;
  row.codeSourcePin = evidence.code_source_pin;

  if (evidence.status === 'PENDING') {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const judgment = await send(EV, 'judge_evidence', [evidence.id]);
        row.evidenceJudgmentTx = judgment.hash;
        row.transactions.push({ role: 'judge_evidence', ...judgment });
      } catch (error) {
        if (attempt === 2) throw error;
        console.log('judgment attempt failed, retrying:', error.message);
        continue;
      }
      const latest = await readJson(EV, 'get_validation', [evidence.id]);
      if (latest.status !== 'PENDING') break;
      console.log('judgment unsettled, retrying');
    }
  }
  const finalEvidence = await readJson(EV, 'get_validation', [evidence.id]);
  row.evidenceStatus = finalEvidence.status;
  row.evidenceDetail = finalEvidence.detail;
  row.redFlag = finalEvidence.red_flag;
  row.pins = finalEvidence.pins;

  if (finalEvidence.status === 'ACCEPTED') {
    const start = await send(CV, 'start_check', [
      finalEvidence.id,
      c.claimDocument,
      c.codeSource,
      c.claim
    ]);
    row.checkStartTx = start.hash;
    row.transactions.push({ role: 'start_check', ...start });
    const checkId = Number(String(await client.readContract({
      address: CV,
      functionName: 'get_check_id_for_validation',
      args: [finalEvidence.id]
    })));
    if (!checkId) throw new Error(`Claim check for evidence ${finalEvidence.id} was not created.`);
    row.checkId = checkId;
    let check = await readJson(CV, 'get_check', [checkId]);
    if (check.status === 'PENDING') {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const judgment = await send(CV, 'judge_check', [checkId]);
          row.checkJudgmentTx = judgment.hash;
          row.transactions.push({ role: 'judge_check', ...judgment });
        } catch (error) {
          if (attempt === 2) throw error;
          console.log('claim judgment attempt failed, retrying:', error.message);
          continue;
        }
        check = await readJson(CV, 'get_check', [checkId]);
        if (check.status !== 'PENDING') break;
        console.log('claim judgment unsettled, retrying');
      }
      check = await readJson(CV, 'get_check', [checkId]);
    }
    row.verdict = check.status;
    row.excerpt = check.excerpt;
    row.rationale = check.rationale;
  }
  row.updatedAt = new Date().toISOString();
  results[name] = row;
  persist();
  console.log(JSON.stringify(row, null, 2));
}

async function runReplayCase(name, c) {
  console.log('\n=== ' + name + ' :: ' + c.label);
  const original = results[c.replayOf];
  if (!original || !original.evidenceId || !original.checkId) {
    throw new Error(`Replay case ${name} needs a finished ${c.replayOf} with an evidence id and check id.`);
  }
  const countBefore = Number(String(await client.readContract({ address: CV, functionName: 'get_last_id', args: [] })));
  const tx = await send(CV, 'start_check', [
    original.evidenceId,
    original.claimDocument,
    original.codeSource,
    original.claim
  ]);
  const countAfter = Number(String(await client.readContract({ address: CV, functionName: 'get_last_id', args: [] })));
  const sameCheckId = Number(String(await client.readContract({
    address: CV,
    functionName: 'get_check_id_for_validation',
    args: [original.evidenceId]
  })));
  const check = await readJson(CV, 'get_check', [original.checkId]);
  const rejected = sameCheckId === original.checkId && countAfter === countBefore;
  const row = {
    label: c.label,
    claim: original.claim,
    claimDocument: original.claimDocument,
    codeSource: original.codeSource,
    expect: c.expect,
    replayOf: c.replayOf,
    replayTx: tx.hash,
    transactions: [{ role: 'start_check_replay', ...tx }],
    replayCheckId: sameCheckId,
    originalCheckId: original.checkId,
    checkCountBefore: countBefore,
    checkCountAfter: countAfter,
    verdict: check.status,
    replayRejected: rejected,
    evidenceStatus: 'REPLAY_REJECTED',
    updatedAt: new Date().toISOString()
  };
  if (!rejected) throw new Error(`Replay of ${c.replayOf} created a new check or changed the record.`);
  results[name] = row;
  persist();
  console.log(JSON.stringify(row, null, 2));
}

async function submitExpiringCase(name, c) {
  console.log('\n=== ' + name + ' :: ' + c.label + ' (submit only)');
  const { tx, evidence } = await submitCase(name, c);
  const row = {
    label: c.label,
    claim: c.claim,
    claimDocument: c.claimDocument,
    codeSource: c.codeSource,
    expect: c.expect,
    mode: 'expire',
    submitTx: tx.hash,
    transactions: [{ role: 'submit_evidence', ...tx }],
    evidenceId: evidence.id,
    evidenceStatus: evidence.status,
    evidenceDetail: evidence.detail,
    redFlag: evidence.red_flag,
    expiresAt: evidence.expires_at,
    updatedAt: new Date().toISOString()
  };
  results[name] = row;
  persist();
  return row;
}

async function finalizeExpiringCase(name, row) {
  console.log('\n=== ' + name + ' :: waiting for the grace window, then finalize_timeout');
  const now = Math.floor(Date.now() / 1000);
  const waitMs = Math.max(0, (Number(row.expiresAt) - now + 30) * 1000);
  if (waitMs > 0) await sleep(waitMs);
  let tx = null;
  let evidence = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      tx = await send(EV, 'finalize_timeout', [row.evidenceId]);
      evidence = await readJson(EV, 'get_validation', [row.evidenceId]);
      break;
    } catch (error) {
      if (attempt === 5) throw error;
      console.log('timeout not ready, waiting 30s:', error.message);
      await sleep(30000);
    }
  }
  if (!evidence) evidence = await readJson(EV, 'get_validation', [row.evidenceId]);
  row.timeoutTx = tx.hash;
  row.transactions.push({ role: 'finalize_timeout', ...tx });
  row.evidenceStatus = evidence.status;
  row.evidenceDetail = evidence.detail;
  row.redFlag = evidence.red_flag;
  row.updatedAt = new Date().toISOString();
  results[name] = row;
  persist();
  console.log(JSON.stringify(row, null, 2));
}

(async () => {
  const names = process.argv.slice(2).filter(n => n !== 'all');
  const targets = names.length ? names : Object.keys(spec.cases);
  const expiring = [];

  for (const name of targets) {
    const c = spec.cases[name];
    if (!c) throw new Error(`Unknown case ${name}`);
    if (c.mode === 'expire') {
      expiring.push({ name, row: await submitExpiringCase(name, c) });
    }
  }

  for (const name of targets) {
    const c = spec.cases[name];
    if (c.mode === 'expire') continue;
    if (c.replayOf) await runReplayCase(name, c);
    else await runNormalCase(name, c);
  }

  for (const entry of expiring) {
    await finalizeExpiringCase(entry.name, entry.row);
  }

  const transactions = Object.values(results).flatMap(r => (r.transactions || []).map(t => ({ case: r.label, ...t })));
  const summary = {
    cases: Object.keys(results).length,
    transactions: transactions.length,
    finalized: transactions.filter(t => t.status === 'FINALIZED').length,
    errors: transactions.filter(t => t.status !== 'FINALIZED' || t.exec !== 'FINISHED_WITH_RETURN').length,
    updatedAt: new Date().toISOString()
  };
  fs.writeFileSync(path.join(root, 'deploy', 'run_summary.json'), JSON.stringify(summary, null, 2));
  console.log('\nSUMMARY', JSON.stringify(summary));
})().catch(e => { console.error('FAILED', e?.message || e); process.exit(1); });
