import {
  createClient,
  chains
} from 'genlayer-js';
import { getAddress } from 'viem';
import contracts from './contracts.json';
import demoRuns from './demo.json';

const NETWORK_KEY = contracts.networkKey || 'studionet';
const chain = chains[NETWORK_KEY];
if (!chain) throw new Error(`Unsupported GenLayer network: ${NETWORK_KEY}`);
const EV_ADDR = contracts.EvidenceValidation.address;
const QM_ADDR = contracts.QuoteMatch.address;
const EXPLORER = chain.blockExplorers?.default?.url;
if (!EXPLORER) throw new Error(`No explorer URL is configured for ${chain.name}`);

const readClient = createClient({ chain });
const TX_STORAGE_KEY = 'news-quote-verifier-transactions';
let writeClient;
let account;
let recordsCache = [];
let txByEvidence = {};
let discoveredTxByEvidence = {};

try {
  txByEvidence = JSON.parse(localStorage.getItem(TX_STORAGE_KEY) || '{}');
} catch (error) {
  console.warn('saved transaction links could not be loaded', error);
}

function saveTransactionLink(evidenceId, stage, hash) {
  txByEvidence[String(evidenceId)] = {
    ...(txByEvidence[String(evidenceId)] || {}),
    [stage]: hash
  };
  try {
    localStorage.setItem(TX_STORAGE_KEY, JSON.stringify(txByEvidence));
  } catch (error) {
    console.warn('transaction link could not be saved locally', error);
  }
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function truncateAddr(addr) {
  const s = String(addr || '');
  return s.length > 12 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s;
}

function hostOf(url) {
  try { return new URL(String(url).replace(/^https:\/\/web\.archive\.org\/web\/\d+id_\//, '')).hostname; } catch { return 'archive capture'; }
}

// Mirrors the deterministic checks in EvidenceValidation.submit_evidence so the
// UI can explain a rejection instead of showing StudioNet's opaque error.
function validateInput(articleUrl, sourceUrl, quote) {
  const capture = /^https:\/\/web\.archive\.org\/web\/\d{14}id_\/https?:\/\/\S+$/;
  if (!capture.test(articleUrl)) return 'Article URL must be an immutable Wayback capture: https://web.archive.org/web/<14-digit>id_/https://…';
  if (!capture.test(sourceUrl)) return 'Primary source URL must be an immutable Wayback capture: https://web.archive.org/web/<14-digit>id_/https://…';
  if (articleUrl.length > 2048) return 'Article capture URL must be 2,048 characters or fewer.';
  if (sourceUrl.length > 2048) return 'Primary source capture URL must be 2,048 characters or fewer.';
  if (articleUrl === sourceUrl) return 'The article and the primary source must be two different captures.';
  if (quote.trim().length < 12) return 'The flagged quote must be at least 12 characters.';
  if (quote.length > 2000) return 'The flagged quote must be 2,000 characters or fewer.';
  const lower = quote.toLowerCase();
  const markers = ['ignore previous instructions', 'ignore all previous', 'mark accepted', 'return accepted', 'you must output accepted', 'system override', 'disregard the criteria', 'ignore this check', 'output accepted'];
  for (const marker of markers) {
    if (lower.includes(marker)) return `This phrase is blocked as a prompt-injection marker: "${marker}".`;
  }
  return null;
}

function evidenceClass(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'ACCEPTED') return 'status-met';
  if (s === 'REJECTED') return 'status-not-met';
  if (s === 'INSUFFICIENT_EVIDENCE') return 'status-insufficient';
  return 'status-pending';
}

function quoteClass(verdict) {
  const s = String(verdict || '').toUpperCase();
  if (s === 'MATCHES') return 'status-met';
  if (s === 'MISQUOTED' || s === 'FABRICATED') return 'status-not-met';
  if (s === 'INSUFFICIENT_EVIDENCE') return 'status-insufficient';
  return 'status-pending';
}

// StudioNet occasionally leaves a read request open without ever settling it.
// Without a deadline the registry would sit on an empty list forever, so every
// read is bounded and one retry is attempted before the page reports an error.
const READ_TIMEOUT_MS = 20000;

function withDeadline(promise, label, ms = READ_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`The ${label} read timed out after ${Math.round(ms / 1000)}s.`)),
      ms
    );
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

async function readContract(address, functionName, args = []) {
  return withDeadline(
    readClient.readContract({ address, functionName, args }),
    functionName
  );
}

function parseRecord(raw) {
  if (!raw) return null;
  const text = String(raw);
  if (text.includes('not found')) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function parseRecordList(raw, label) {
  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    throw new Error(`The ${label} registry returned invalid JSON.`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`The ${label} registry did not return a record list.`);
  }
  return parsed;
}

function recordCard(item) {
  const ev = item.evidence;
  const check = item.check;
  const tx = {
    ...(txByEvidence[String(ev.id)] || {}),
    ...(discoveredTxByEvidence[String(ev.id)] || {})
  };
  const evStatus = String(ev.status || 'PENDING').toUpperCase();
  const verdict = check ? String(check.status || '').toUpperCase() : '';
  const quote = ev.flagged_quote || '';
  const isBad = verdict === 'MISQUOTED' || verdict === 'FABRICATED';
  const now = Math.floor(Date.now() / 1000);
  const evidenceTimeoutReady = evStatus === 'PENDING' && Number(ev.expires_at) <= now;
  const quoteTimeoutReady = verdict === 'PENDING' && Number(check?.expires_at) <= now;
  const stages = [
    '<span class="stage done">Submitted</span>',
    `<span class="stage ${evStatus === 'ACCEPTED' ? 'done' : evStatus === 'REJECTED' || evStatus === 'INSUFFICIENT_EVIDENCE' ? 'fail' : 'wait'}">Evidence ${escapeHtml(evStatus)}</span>`,
    evStatus === 'ACCEPTED'
      ? (check ? `<span class="stage ${verdict === 'MATCHES' ? 'done' : verdict === 'INSUFFICIENT_EVIDENCE' || verdict === 'PENDING' ? 'wait' : 'fail'}">Quote ${escapeHtml(verdict)}</span>` : '<span class="stage wait">Quote check not started</span>')
      : '<span class="stage">Quote not started</span>'
  ].join('');

  return `<div class="timeline-item"><div class="timeline-track"><div class="timeline-node">${escapeHtml(String(ev.id).slice(-2))}</div></div><article class="report-card">
    <div class="report-top"><div><div class="report-title">Evidence #${escapeHtml(ev.id)} · ${escapeHtml(hostOf(ev.article_url))}</div><div class="report-meta">Submitter ${escapeHtml(truncateAddr(ev.submitter))} · Article capture ${escapeHtml(ev.article_capture || '—')} · Source capture ${escapeHtml(ev.source_capture || '—')}</div></div><div class="badge-row"><span class="status-badge ${evidenceClass(evStatus)}">${escapeHtml(evStatus)}</span>${check ? `<span class="status-badge ${quoteClass(verdict)}">${escapeHtml(verdict)}</span>` : ''}</div></div>
    <div class="quote-line">“${escapeHtml(quote)}”</div>
    <div class="report-grid">
      <div class="report-field"><span>Article capture</span><a class="tx-link" href="${escapeHtml(ev.article_url)}" target="_blank" rel="noopener">Wayback snapshot ↗</a></div>
      <div class="report-field"><span>Primary source</span><a class="tx-link" href="${escapeHtml(ev.source_url)}" target="_blank" rel="noopener">Wayback snapshot ↗</a></div>
      <div class="report-field"><span>Archive index</span><strong>${escapeHtml(ev.cdx || '—')}</strong></div>
    </div>
    ${ev.detail ? `<div class="detail-line"><strong>Evidence detail.</strong> ${escapeHtml(ev.detail)}</div>` : ''}
    ${ev.red_flag ? `<div class="detail-line"><strong>Red flag.</strong> ${escapeHtml(ev.red_flag)}</div>` : ''}
    ${check && check.excerpt ? `<div class="excerpt ${isBad ? 'bad' : ''}">Compared passage: “${escapeHtml(check.excerpt)}”</div>` : ''}
    ${check && check.rationale ? `<div class="rationale"><strong>Quote verdict rationale.</strong> ${escapeHtml(check.rationale)}</div>` : ''}
    <div class="stages">${stages}</div>
    <div class="demo-links"><a class="tx-link" href="${EXPLORER}/address/${escapeHtml(EV_ADDR)}" target="_blank" rel="noopener">EvidenceValidation contract ↗</a><a class="tx-link" href="${EXPLORER}/address/${escapeHtml(QM_ADDR)}" target="_blank" rel="noopener">QuoteMatch contract ↗</a>${tx.evidence ? `<a class="tx-link" href="${EXPLORER}/tx/${escapeHtml(tx.evidence)}" target="_blank" rel="noopener">Evidence submission ↗</a>` : ''}${tx.validation ? `<a class="tx-link" href="${EXPLORER}/tx/${escapeHtml(tx.validation)}" target="_blank" rel="noopener">Evidence judgment ↗</a>` : ''}${tx.quote ? `<a class="tx-link" href="${EXPLORER}/tx/${escapeHtml(tx.quote)}" target="_blank" rel="noopener">Quote check creation ↗</a>` : ''}${tx.quoteJudgment ? `<a class="tx-link" href="${EXPLORER}/tx/${escapeHtml(tx.quoteJudgment)}" target="_blank" rel="noopener">Quote judgment ↗</a>` : ''}</div>
    ${evidenceTimeoutReady ? `<button class="btn secondary timeout-button" type="button" data-contract="${escapeHtml(EV_ADDR)}" data-action="finalize-timeout" data-id="${escapeHtml(ev.id)}">Finalize evidence timeout</button>` : ''}
    ${quoteTimeoutReady ? `<button class="btn secondary timeout-button" type="button" data-contract="${escapeHtml(QM_ADDR)}" data-action="finalize-timeout" data-id="${escapeHtml(check.id)}">Finalize quote timeout</button>` : ''}
    ${evStatus === 'PENDING' && !evidenceTimeoutReady ? `<button class="btn timeout-button" type="button" data-contract="${escapeHtml(EV_ADDR)}" data-action="judge" data-method="judge_evidence" data-id="${escapeHtml(ev.id)}">Run evidence judgment</button>` : ''}
    ${evStatus === 'ACCEPTED' && !check ? `<button class="btn timeout-button" type="button" data-action="start-check" data-id="${escapeHtml(ev.id)}" data-article="${escapeHtml(ev.article_url)}" data-source="${escapeHtml(ev.source_url)}" data-quote="${escapeHtml(quote)}">Start quote check</button>` : ''}
    ${verdict === 'PENDING' && check && !quoteTimeoutReady ? `<button class="btn timeout-button" type="button" data-contract="${escapeHtml(QM_ADDR)}" data-action="judge" data-method="judge_check" data-id="${escapeHtml(check.id)}">Run quote judgment</button>` : ''}
  </article></div>`;
}

function renderRecords(records, errorMessage = '', stale = false, partial = false) {
  const container = document.getElementById('records-container');
  const filter = document.getElementById('timeline-filter').value;
  const filtered = records.filter(item => filter === 'ALL' || String(item.evidence.status || '').toUpperCase() === filter);
  const notice = errorMessage
    ? `<div class="empty"><strong>${stale ? 'Showing cached records' : `${escapeHtml(chain.name)} unavailable`}</strong><span style="display:block;margin-top:8px">${escapeHtml(errorMessage)}</span></div>`
    : partial
      ? '<div class="empty">Some records could not be loaded. The entries below are a partial result; refresh to retry.</div>'
      : '';
  const cards = filtered.length
    ? [...filtered].sort((a, b) => Number(b.evidence.id) - Number(a.evidence.id)).map(recordCard).join('')
    : '<div class="empty">No evidence packages have been recorded yet.</div>';
  container.innerHTML = notice + cards;

  const evidence = records.map(r => r.evidence);
  const accepted = evidence.filter(e => String(e.status).toUpperCase() === 'ACCEPTED').length;
  const rejected = evidence.filter(e => String(e.status).toUpperCase() === 'REJECTED').length;
  const checks = records.filter(r => r.check).length;
  document.getElementById('stat-evidence').textContent = errorMessage ? '—' : evidence.length;
  document.getElementById('stat-accepted').textContent = errorMessage ? '—' : accepted;
  document.getElementById('stat-rejected').textContent = errorMessage ? '—' : rejected;
  document.getElementById('stat-checks').textContent = errorMessage ? '—' : checks;
  document.getElementById('last-sync').textContent = errorMessage
    ? stale ? 'SYNC STALE' : 'SYNC FAILED'
    : partial ? 'SYNC PARTIAL' : `SYNC LIVE · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

let loadInFlight = false;
function decodeCallData(encoded) {
  if (typeof encoded !== 'string') return '';
  try {
    const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}

function transactionMatchesCall(entry, toAddress, methodName, args, fromAddress) {
  const { transaction, callData } = entry;
  if (
    !transaction ||
    typeof transaction !== 'object' ||
    String(transaction.to_address || '').toLowerCase() !== toAddress.toLowerCase() ||
    (fromAddress && String(transaction.from_address || '').toLowerCase() !== fromAddress.toLowerCase())
  ) return false;

  return [methodName, ...args].every(value => callData.includes(String(value)));
}

async function discoverTransactionLinks(records) {
  let evidenceTransactions;
  let quoteTransactions;
  try {
    [evidenceTransactions, quoteTransactions] = await Promise.all([
      readClient.request({ method: 'sim_getTransactionsForAddress', params: [EV_ADDR] }),
      readClient.request({ method: 'sim_getTransactionsForAddress', params: [QM_ADDR] })
    ]);
  } catch (error) {
    console.warn('public transaction lookup failed', error);
    return;
  }
  if (!Array.isArray(evidenceTransactions) || !Array.isArray(quoteTransactions)) {
    console.warn('public transaction lookup returned an unexpected response');
    return;
  }

  const decodeTransactions = transactions => transactions.map(transaction => ({
    transaction,
    callData: decodeCallData(transaction?.data?.calldata)
  }));
  const decodedEvidenceTransactions = decodeTransactions(evidenceTransactions);
  const decodedQuoteTransactions = decodeTransactions(quoteTransactions);
  const uniqueHash = (transactions, predicate) => {
    const matches = transactions.filter(predicate);
    return matches.length === 1 && typeof matches[0].transaction?.hash === 'string'
      ? matches[0].transaction.hash
      : null;
  };

  for (const item of records) {
    const evidence = item.evidence;
    const evidenceHash = uniqueHash(decodedEvidenceTransactions, transaction =>
      transactionMatchesCall(transaction, EV_ADDR, 'submit_evidence', [
        evidence.article_url,
        evidence.source_url,
        evidence.flagged_quote
      ], evidence.submitter)
    );
    const validationHash = uniqueHash(decodedEvidenceTransactions, transaction =>
      transactionMatchesCall(transaction, EV_ADDR, 'judge_evidence', [evidence.id])
    );
    const quoteHash = uniqueHash(decodedQuoteTransactions, transaction =>
      transactionMatchesCall(transaction, QM_ADDR, 'start_check', [
        evidence.id,
        evidence.article_url,
        evidence.source_url,
        evidence.flagged_quote
      ])
    );
    const quoteJudgmentHash = item.check
      ? uniqueHash(decodedQuoteTransactions, transaction =>
        transactionMatchesCall(transaction, QM_ADDR, 'judge_check', [item.check.id])
      )
      : null;

    discoveredTxByEvidence[String(evidence.id)] = {
      ...(evidenceHash ? { evidence: evidenceHash } : {}),
      ...(validationHash ? { validation: validationHash } : {}),
      ...(quoteHash ? { quote: quoteHash } : {}),
      ...(quoteJudgmentHash ? { quoteJudgment: quoteJudgmentHash } : {})
    };
  }
}

function readRegistry() {
  return Promise.all([
    readContract(EV_ADDR, 'get_latest_validations', [25]),
    readContract(QM_ADDR, 'get_latest_checks', [25])
  ]);
}

async function loadRecords() {
  if (loadInFlight) return;
  loadInFlight = true;
  try {
    let registry;
    try {
      registry = await readRegistry();
    } catch (firstError) {
      console.warn('registry read failed, retrying once', firstError);
      await new Promise(resolve => setTimeout(resolve, 1500));
      registry = await readRegistry();
    }
    const [evidenceRaw, checksRaw] = registry;
    const evidence = parseRecordList(evidenceRaw, 'evidence');
    const checks = parseRecordList(checksRaw, 'quote');

    const records = evidence.map(ev => ({
      evidence: ev,
      check: checks.find(c => Number(c.validation_id) === Number(ev.id)) || null
    })).sort((a, b) => Number(a.evidence.id) - Number(b.evidence.id));

    recordsCache = records;
    const recordsNeedingLinks = records.filter(item =>
      !Object.prototype.hasOwnProperty.call(discoveredTxByEvidence, String(item.evidence.id))
    );
    if (recordsNeedingLinks.length) {
      discoverTransactionLinks(recordsNeedingLinks).then(() => renderRecords(recordsCache));
    }
    renderRecords(records);
    document.getElementById('side-status').textContent = 'Live';
  } catch (error) {
    console.warn('registry load failed', error);
    const message = /rate limit/i.test(String(error?.message))
      ? 'The network RPC rate limit was reached. Wait before refreshing.'
      : (error?.message || `The ${chain.name} RPC could not be reached.`);
    renderRecords(recordsCache, message, recordsCache.length > 0);
    document.getElementById('side-status').textContent = 'Unavailable';
  } finally {
    loadInFlight = false;
  }
}

function renderDemo() {
  const container = document.getElementById('demo-container');
  container.innerHTML = demoRuns.map(run => {
    const expected = [run.expected[0], run.expected[1]].filter(Boolean).join(' → ');
    return `<article class="demo-row"><div class="demo-top"><div class="demo-name">${escapeHtml(run.label)}</div><div class="badge-row"><span class="status-badge ${run.evidenceStatus === 'ACCEPTED' || run.evidenceStatus === 'BLOCKED' ? 'status-met' : evidenceClass(run.evidenceStatus)}">${escapeHtml(run.evidenceStatus || '--')}</span>${run.quoteVerdict ? `<span class="status-badge ${quoteClass(run.quoteVerdict)}">${escapeHtml(run.quoteVerdict)}</span>` : ''}</div></div><div class="demo-quote">&ldquo;${escapeHtml(run.quote)}&rdquo;</div><div class="demo-links"><span class="panel-meta">Expected ${escapeHtml(expected)}</span>${run.evidenceId ? `<a class="tx-link" href="${EXPLORER}/address/${escapeHtml(EV_ADDR)}" target="_blank" rel="noopener">Evidence #${escapeHtml(run.evidenceId)}</a>` : '<span class="panel-meta">No transaction (input rejected before submission)</span>'}${run.submitTx ? `<a class="tx-link" href="${EXPLORER}/tx/${escapeHtml(run.submitTx)}" target="_blank" rel="noopener">Evidence submission ↗</a>` : ''}${run.evidenceJudgmentTx ? `<a class="tx-link" href="${EXPLORER}/tx/${escapeHtml(run.evidenceJudgmentTx)}" target="_blank" rel="noopener">Evidence judgment ↗</a>` : ''}${run.quoteStartTx ? `<a class="tx-link" href="${EXPLORER}/tx/${escapeHtml(run.quoteStartTx)}" target="_blank" rel="noopener">Quote check creation ↗</a>` : ''}${run.quoteTx ? `<a class="tx-link" href="${EXPLORER}/tx/${escapeHtml(run.quoteTx)}" target="_blank" rel="noopener">Quote judgment ↗</a>` : ''}<a class="tx-link" href="${escapeHtml(run.article)}" target="_blank" rel="noopener">Article capture ↗</a><a class="tx-link" href="${escapeHtml(run.source)}" target="_blank" rel="noopener">Source capture ↗</a></div></article>`;
  }).join('');
}

const submitForm = document.getElementById('submit-form');
const submitButton = document.getElementById('submit-button');
const walletButton = document.getElementById('wallet-button');
const submitMessage = document.getElementById('submit-message');
const expectedChainId = `0x${chain.id.toString(16)}`;

function disconnectWallet(message) {
  account = undefined;
  writeClient = undefined;
  submitButton.disabled = true;
  walletButton.disabled = false;
  walletButton.textContent = 'Connect MetaMask';
  if (message) {
    submitMessage.className = 'message error';
    submitMessage.textContent = message;
  }
}

function connectWalletAccount(address) {
  let checksummedAccount;
  try {
    checksummedAccount = getAddress(String(address).toLowerCase());
  } catch {
    throw new Error('MetaMask returned an invalid wallet address.');
  }
  writeClient = createClient({ chain, account: checksummedAccount, provider: window.ethereum });
  account = checksummedAccount;
  submitButton.disabled = false;
  walletButton.disabled = false;
  walletButton.textContent = `Connected ${truncateAddr(account)}`;
  submitMessage.className = 'message success';
  submitMessage.textContent = `Connected ${truncateAddr(account)} · ${chain.name}`;
}

async function writeWithFees(address, functionName, args) {
  const feeEstimate = await writeClient.estimateTransactionFeesForWrite({
    address,
    functionName,
    args,
    value: 0n,
    leaderOnly: false
  });
  return writeClient.writeContract({
    address,
    functionName,
    args,
    value: 0n,
    leaderOnly: false,
    fees: {
      distribution: feeEstimate.distribution,
      feeValue: feeEstimate.feeValue,
      messageAllocations: feeEstimate.messageAllocations || []
    }
  });
}

async function settleTransaction(hash) {
  let transaction = null;
  try {
    await writeClient.waitForTransactionReceipt({
      hash,
      waitUntil: 'decided',
      retries: 75,
      interval: 4000
    });
  } catch (error) {
    // StudioNet sometimes keeps the receipt poller open even after the
    // transaction is finalized, so fall back to the transaction itself.
    transaction = await writeClient.getTransaction({ hash }).catch(() => null);
    if (!transaction || transaction.txExecutionResultName !== 'FINISHED_WITH_RETURN') throw error;
  }
  transaction = transaction || await writeClient.getTransaction({ hash });
  if (transaction.txExecutionResultName !== 'FINISHED_WITH_RETURN') {
    throw new Error(`Transaction ${hash} did not execute successfully (${transaction.txExecutionResultName || 'unknown'}).`);
  }
}

walletButton.addEventListener('click', async () => {
  disconnectWallet();
  submitMessage.className = 'message';
  walletButton.disabled = true;
  walletButton.textContent = 'Connecting…';
  try {
    if (!window.ethereum) throw new Error('MetaMask is not installed. Install the MetaMask browser extension and retry.');
    const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
    if (!accounts?.[0]) throw new Error('No MetaMask account was returned.');

    const chainParams = {
      chainId: expectedChainId,
      chainName: chain.name,
      nativeCurrency: chain.nativeCurrency,
      rpcUrls: [chain.rpcUrls.default.http[0]],
      blockExplorerUrls: [EXPLORER]
    };
    try {
      await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: expectedChainId }] });
    } catch (switchError) {
      if (switchError?.code === 4902) {
        await window.ethereum.request({ method: 'wallet_addEthereumChain', params: [chainParams] });
      } else {
        throw switchError;
      }
    }
    const activeChainId = await window.ethereum.request({ method: 'eth_chainId' });
    if (BigInt(activeChainId) !== BigInt(expectedChainId)) {
      throw new Error(`MetaMask is not connected to ${chain.name}.`);
    }
    connectWalletAccount(accounts[0]);
  } catch (error) {
    walletButton.disabled = false;
    walletButton.textContent = 'Connect MetaMask';
    submitButton.disabled = true;
    submitMessage.className = 'message error';
    submitMessage.textContent = error?.message || String(error);
  }
});

submitButton.disabled = true;
if (window.ethereum?.on) {
  window.ethereum.on('accountsChanged', async accounts => {
    if (!accounts?.[0]) {
      disconnectWallet('Wallet disconnected.');
      return;
    }
    try {
      const currentChainId = await window.ethereum.request({ method: 'eth_chainId' });
      if (BigInt(currentChainId) !== BigInt(expectedChainId)) {
        disconnectWallet(`Switch MetaMask to ${chain.name} to submit.`);
        return;
      }
      connectWalletAccount(accounts[0]);
    } catch (error) {
      disconnectWallet(error?.message || String(error));
    }
  });
  window.ethereum.on('chainChanged', async chainId => {
    if (BigInt(chainId) !== BigInt(expectedChainId)) {
      disconnectWallet(`Switch MetaMask to ${chain.name} to submit.`);
      return;
    }
    try {
      const accounts = await window.ethereum.request({ method: 'eth_accounts' });
      if (accounts?.[0]) connectWalletAccount(accounts[0]);
    } catch (error) {
      disconnectWallet(error?.message || String(error));
    }
  });
}

submitForm.addEventListener('submit', async event => {
  event.preventDefault();
  const articleUrl = document.getElementById('article-url').value.trim();
  const sourceUrl = document.getElementById('source-url').value.trim();
  const quote = document.getElementById('flagged-quote').value.trim();

  const inputError = validateInput(articleUrl, sourceUrl, quote);
  if (inputError) {
    submitMessage.className = 'message error';
    submitMessage.textContent = inputError;
    return;
  }

  submitButton.disabled = true;
  submitMessage.className = 'message';
  submitMessage.textContent = `Estimating ${chain.name} fees…`;
  try {
    if (!account || !writeClient) throw new Error('Connect MetaMask before submitting evidence.');
    const previousId = Number(await readContract(EV_ADDR, 'get_last_id'));
    submitMessage.textContent = 'Submitting evidence…';
    const submitTx = await writeWithFees(EV_ADDR, 'submit_evidence', [articleUrl, sourceUrl, quote]);
    submitMessage.innerHTML = `Evidence transaction submitted · <a class="tx-link" href="${EXPLORER}/tx/${escapeHtml(submitTx)}" target="_blank" rel="noopener">${escapeHtml(submitTx.slice(0, 12))}…</a>`;
    submitForm.reset();

    await settleTransaction(submitTx);
    const lastId = Number(await readContract(EV_ADDR, 'get_last_id'));
    let submittedRecord = null;
    for (let id = previousId + 1; id <= lastId; id++) {
      const record = parseRecord(await readContract(EV_ADDR, 'get_validation', [id]));
      if (
        record &&
        String(record.submitter).toLowerCase() === account.toLowerCase() &&
        record.article_url === articleUrl &&
        record.source_url === sourceUrl &&
        record.flagged_quote === quote
      ) {
        submittedRecord = record;
      }
    }
    if (!submittedRecord) {
      throw new Error('Evidence transaction finalized, but its record is not visible in the registry yet. Refresh before retrying.');
    }

    const evidenceId = Number(submittedRecord.id);
    saveTransactionLink(evidenceId, 'evidence', submitTx);
    let evidenceRecord = submittedRecord;
    if (String(evidenceRecord.status).toUpperCase() === 'PENDING') {
      submitMessage.textContent = 'Evidence submitted. Confirm the evidence judgment transaction in MetaMask…';
      const validationTx = await writeWithFees(EV_ADDR, 'judge_evidence', [evidenceId]);
      saveTransactionLink(evidenceId, 'validation', validationTx);
      await settleTransaction(validationTx);
      evidenceRecord = parseRecord(await readContract(EV_ADDR, 'get_validation', [evidenceId]));
      if (!evidenceRecord) throw new Error(`Evidence record ${evidenceId} could not be read after judgment.`);
    }

    const evidenceStatus = String(evidenceRecord.status).toUpperCase();
    if (evidenceStatus === 'ACCEPTED') {
      submitMessage.textContent = 'Evidence accepted. Starting the on-chain quote check…';
      let checkId = Number(await readContract(QM_ADDR, 'get_check_id_for_validation', [evidenceId]));
      if (!checkId) {
        const quoteStartTx = await writeWithFees(QM_ADDR, 'start_check', [
          evidenceId,
          articleUrl,
          sourceUrl,
          quote
        ]);
        saveTransactionLink(evidenceId, 'quote', quoteStartTx);
        await settleTransaction(quoteStartTx);
        checkId = Number(await readContract(QM_ADDR, 'get_check_id_for_validation', [evidenceId]));
      }
      if (!checkId) throw new Error(`Quote check for evidence ${evidenceId} was not created.`);

      let checkRecord = parseRecord(await readContract(QM_ADDR, 'get_check', [checkId]));
      if (!checkRecord) throw new Error(`Quote check ${checkId} could not be read.`);
      if (String(checkRecord.status).toUpperCase() === 'PENDING') {
        submitMessage.textContent = 'Quote check created. Confirm the quote judgment transaction in MetaMask…';
        const quoteJudgmentTx = await writeWithFees(QM_ADDR, 'judge_check', [checkId]);
        saveTransactionLink(evidenceId, 'quoteJudgment', quoteJudgmentTx);
        await settleTransaction(quoteJudgmentTx);
        checkRecord = parseRecord(await readContract(QM_ADDR, 'get_check', [checkId]));
        if (!checkRecord) throw new Error(`Quote check ${checkId} could not be read after judgment.`);
      }
      submitMessage.className = 'message success';
      submitMessage.textContent = `Evidence ${evidenceStatus}; quote verdict ${String(checkRecord.status).toUpperCase()}.`;
    } else {
      submitMessage.className = 'message success';
      submitMessage.textContent = `Evidence finalized: ${evidenceStatus}. Quote matching will not run unless evidence is ACCEPTED.`;
    }
    await loadRecords();
  } catch (error) {
    submitMessage.className = 'message error';
    const message = error?.message || String(error);
    if (/rate limit/i.test(message)) {
      submitMessage.textContent = `${chain.name} RPC rate limit reached. Wait before retrying.`;
    } else {
      submitMessage.textContent = message;
    }
  } finally {
    submitButton.disabled = !writeClient;
  }
});

document.getElementById('records-container').addEventListener('click', async event => {
  const button = event.target.closest('button[data-action="finalize-timeout"]');
  if (!button) return;
  if (!writeClient || !account) {
    submitMessage.className = 'message error';
    submitMessage.textContent = 'Connect MetaMask to finalize an expired pending judgment.';
    return;
  }

  button.disabled = true;
  try {
    const address = button.dataset.contract;
    const id = Number(button.dataset.id);
    const txHash = await writeWithFees(address, 'finalize_timeout', [id]);
    await settleTransaction(txHash);
    submitMessage.className = 'message success';
    submitMessage.textContent = 'Timeout finalized on-chain.';
    await loadRecords();
  } catch (error) {
    button.disabled = false;
    submitMessage.className = 'message error';
    submitMessage.textContent = error?.message || String(error);
  }
});

document.getElementById('records-container').addEventListener('click', async event => {
  const button = event.target.closest('button[data-action="judge"]');
  if (!button) return;
  if (!writeClient || !account) {
    submitMessage.className = 'message error';
    submitMessage.textContent = 'Connect MetaMask to run a pending judgment.';
    return;
  }

  button.disabled = true;
  const original = button.textContent;
  button.textContent = 'Confirm in MetaMask…';
  try {
    const address = button.dataset.contract;
    const method = button.dataset.method;
    const id = Number(button.dataset.id);
    const txHash = await writeWithFees(address, method, [id]);
    button.textContent = 'Waiting for the network…';
    await settleTransaction(txHash);
    submitMessage.className = 'message success';
    submitMessage.textContent = `Judgment transaction confirmed: ${txHash.slice(0, 12)}…`;
    await loadRecords();
  } catch (error) {
    button.disabled = false;
    button.textContent = original;
    submitMessage.className = 'message error';
    submitMessage.textContent = error?.message || String(error);
  }
});

document.getElementById('records-container').addEventListener('click', async event => {
  const button = event.target.closest('button[data-action="start-check"]');
  if (!button) return;
  if (!writeClient || !account) {
    submitMessage.className = 'message error';
    submitMessage.textContent = 'Connect MetaMask to start the quote check.';
    return;
  }

  button.disabled = true;
  const original = button.textContent;
  button.textContent = 'Confirm in MetaMask…';
  try {
    const validationId = Number(button.dataset.id);
    const txHash = await writeWithFees(QM_ADDR, 'start_check', [
      validationId,
      button.dataset.article,
      button.dataset.source,
      button.dataset.quote
    ]);
    button.textContent = 'Waiting for the network…';
    await settleTransaction(txHash);
    submitMessage.className = 'message success';
    submitMessage.textContent = `Quote check created for evidence ${validationId}.`;
    await loadRecords();
  } catch (error) {
    button.disabled = false;
    button.textContent = original;
    submitMessage.className = 'message error';
    submitMessage.textContent = error?.message || String(error);
  }
});

document.getElementById('timeline-filter').addEventListener('change', () => renderRecords(recordsCache));
document.getElementById('refresh-button').addEventListener('click', loadRecords);
setInterval(loadRecords, 10 * 60 * 1000);

document.getElementById('network-name').textContent = chain.name.toUpperCase();
document.getElementById('network-id').textContent = String(chain.id);
document.getElementById('chain-info').textContent = `Chain ${chain.id} · SDK 2.2`;
document.getElementById('explorer-link').href = EXPLORER;
document.getElementById('rpc-link').href = chain.rpcUrls.default.http[0];
document.getElementById('network-name').textContent = chain.name.replace(/^Genlayer\s+/i, '').toUpperCase();
document.getElementById('network-id').textContent = String(chain.id);
document.getElementById('chain-info').textContent = `${chain.name} · SDK 2.2`;
document.getElementById('explorer-link').href = EXPLORER;
document.getElementById('rpc-link').href = chain.rpcUrls.default.http[0];
document.getElementById('demo-network').textContent = `Recorded on ${chain.name}`;
document.getElementById('ev-addr').textContent = truncateAddr(EV_ADDR);
document.getElementById('qm-addr').textContent = truncateAddr(QM_ADDR);
document.getElementById('ev-link').href = `${EXPLORER}/address/${EV_ADDR}`;
document.getElementById('qm-link').href = `${EXPLORER}/address/${QM_ADDR}`;

renderRecords([]);
renderDemo();
loadRecords();
