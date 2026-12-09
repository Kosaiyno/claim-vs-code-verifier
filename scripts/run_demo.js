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
const QM = contracts.QuoteMatch.address;
const casesFile = path.join(root, 'deploy', 'demo_cases.json');
const resultsFile = path.join(root, 'deploy', 'demo_results.json');
const frontendDemoFile = path.join(root, 'frontend', 'src', 'demo.json');
const spec = JSON.parse(fs.readFileSync(casesFile, 'utf8'));
const results = fs.existsSync(resultsFile) ? JSON.parse(fs.readFileSync(resultsFile, 'utf8')) : {};

async function write(address, functionName, args) {
  const fees = await client.estimateTransactionFeesForWrite({
    address,
    functionName,
    args,
    value: 0n,
    leaderOnly: false
  });
  return client.writeContract({
    address, functionName, args, value: 0n, leaderOnly: false,
    fees: {
      distribution: fees.distribution,
      feeValue: fees.feeValue,
      messageAllocations: fees.messageAllocations || []
    }
  });
}

async function settled(hash) {
  await client.waitForTransactionReceipt({ hash, waitUntil: 'finalized', retries: 120, interval: 5000 });
  const transaction = await client.getTransaction({ hash });
  if (transaction.txExecutionResultName !== 'FINISHED_WITH_RETURN') {
    throw new Error(`Demo transaction ${hash} did not execute successfully (${transaction.txExecutionResultName || 'unknown'}).`);
  }
  return transaction;
}

async function readJson(address, fn, args) {
  const raw = await client.readContract({ address, functionName: fn, args });
  const s = String(raw);
  try { return JSON.parse(s); } catch (e) { return { raw: s }; }
}

function getExpectedInputBlock(error) {
  const stderr = error?.cause?.data?.receipt?.genvm_result?.stderr;
  const match = typeof stderr === 'string'
    ? stderr.match(/ValueError: (Prompt injection attempt detected[^\r\n]*)/)
    : null;
  return match ? match[1] : null;
}

(async () => {
  const names = process.argv.slice(2).filter(n => n !== 'all');
  const targets = names.length ? names : Object.keys(spec.cases);
  for (const name of targets) {
    const c = spec.cases[name];
    if (!c) { console.log('unknown case', name); continue; }
    if (c.source === 'TBD') { console.log('SKIP', name, '- source not chosen yet'); continue; }
    console.log('\n=== ' + name + ' :: ' + c.label);
    const evidenceBefore = Number(String(await client.readContract({ address: EV, functionName: 'get_last_id', args: [] })));
    let submitTx = null, evidenceJudgmentTx = null, quoteStartTx = null, quoteTx = null;
    let evidence = null, check = null, blocked = null;
    try {
      submitTx = await write(EV, 'submit_evidence', [c.article, c.source, c.quote]);
    } catch (err) {
      blocked = getExpectedInputBlock(err);
      if (!blocked) throw err;
    }
    if (submitTx) {
      await settled(submitTx);
      const evidenceAfter = Number(String(await client.readContract({ address: EV, functionName: 'get_last_id', args: [] })));
      for (let id = evidenceBefore + 1; id <= evidenceAfter; id++) {
        const candidate = await readJson(EV, 'get_validation', [id]);
        if (
          candidate &&
          String(candidate.article_url) === c.article &&
          String(candidate.source_url) === c.source &&
          String(candidate.flagged_quote) === c.quote
        ) evidence = candidate;
      }
      if (!evidence) throw new Error('Evidence transaction finalized, but the submitted record could not be found.');

      if (evidence.status === 'PENDING') {
        evidenceJudgmentTx = await write(EV, 'judge_evidence', [evidence.id]);
        await settled(evidenceJudgmentTx);
        evidence = await readJson(EV, 'get_validation', [evidence.id]);
      }
      if (evidence.status === 'PENDING') {
        throw new Error(`Evidence ${evidence.id} is still pending after the judgment transaction finalized.`);
      }

      if (evidence.status === 'ACCEPTED') {
        quoteStartTx = await write(QM, 'start_check', [
          evidence.id,
          c.article,
          c.source,
          c.quote
        ]);
        await settled(quoteStartTx);
        const checkId = Number(String(await client.readContract({
          address: QM,
          functionName: 'get_check_id_for_validation',
          args: [evidence.id]
        })));
        if (!checkId) throw new Error(`Quote check for evidence ${evidence.id} was not created.`);
        check = await readJson(QM, 'get_check', [checkId]);
        if (check.status === 'PENDING') {
          quoteTx = await write(QM, 'judge_check', [checkId]);
          await settled(quoteTx);
          check = await readJson(QM, 'get_check', [checkId]);
        }
        if (check.status === 'PENDING') {
          throw new Error(`Quote check ${checkId} is still pending after the judgment transaction finalized.`);
        }
      }
    }
    const row = {
      label: c.label,
      quote: c.quote,
      article: c.article,
      source: c.source,
      submitTx,
      evidenceJudgmentTx,
      quoteStartTx,
      quoteTx,
      evidenceId: evidence?.id ?? null,
      evidenceStatus: blocked ? 'BLOCKED' : evidence?.status ?? null,
      evidenceDetail: blocked || evidence?.detail || null,
      redFlag: evidence?.red_flag || null,
      cdx: evidence?.cdx || null,
      checkId: check?.id ?? null,
      quoteVerdict: check?.status ?? null,
      excerpt: check?.excerpt ?? null,
      rationale: check?.rationale ?? null,
      expected: c.expect,
      updatedAt: new Date().toISOString()
    };
    results[name] = row;
    fs.writeFileSync(resultsFile, JSON.stringify(results, null, 2));
    const frontendDemo = Object.entries(results).map(([key, result]) => ({
      key,
      label: result.label,
      quote: result.quote,
      article: result.article,
      source: result.source,
      expected: result.expected,
      evidenceStatus: result.evidenceStatus,
      quoteVerdict: result.quoteVerdict,
      evidenceDetail: result.evidenceDetail,
      redFlag: result.redFlag,
      excerpt: result.excerpt,
      rationale: result.rationale,
      submitTx: result.submitTx,
      evidenceJudgmentTx: result.evidenceJudgmentTx,
      quoteStartTx: result.quoteStartTx,
      quoteTx: result.quoteTx,
      evidenceId: result.evidenceId,
      checkId: result.checkId
    }));
    fs.writeFileSync(frontendDemoFile, JSON.stringify(frontendDemo, null, 2));
    console.log(JSON.stringify(row, null, 2));
  }
})().catch(e => { console.error('FAILED', e?.message || e); process.exit(1); });
