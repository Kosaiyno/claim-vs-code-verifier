import test from 'node:test';
import assert from 'node:assert/strict';
import { abi } from 'genlayer-js';
import { decodeCalldata, transactionMatchesCall } from '../frontend/src/transactions.js';

const TO = '0x41d9c111f25969CC3f950C5d5f66a268eDB1C972';
const FROM = '0xBbb414E6867d8bb1c81b169AE53Dc453945e19f4';

function transaction(method, args, overrides = {}) {
  const encoded = Buffer.from(
    abi.calldata.encode(abi.calldata.makeCalldataObject(method, args))
  ).toString('base64');
  return {
    transaction: {
      hash: '0xabc',
      to_address: TO,
      from_address: FROM,
      data: { calldata: encoded },
      ...overrides
    }
  };
}

test('decodes method name and positional arguments', () => {
  const decoded = decodeCalldata(transaction('judge_evidence', [10]).transaction.data.calldata);
  assert.equal(decoded.method, 'judge_evidence');
  assert.deepEqual(decoded.args, [10n]);
});

test('matches only the exact method and arguments', () => {
  const entry = transaction('judge_evidence', [10]);
  assert.equal(transactionMatchesCall(entry, TO, 'judge_evidence', [10], FROM), true);
  assert.equal(transactionMatchesCall(entry, TO, 'judge_evidence', [1], FROM), false);
  assert.equal(transactionMatchesCall(entry, TO, 'judge_evidence', [100], FROM), false);
  assert.equal(transactionMatchesCall(entry, TO, 'judge_check', [10], FROM), false);
});

test('compares string arguments exactly', () => {
  const entry = transaction('submit_evidence', [
    'https://raw.githubusercontent.com/o/r/abc/claims/a.md',
    'https://raw.githubusercontent.com/o/r/abc/code/A.sol',
    'A claim about the code.'
  ]);
  assert.equal(
    transactionMatchesCall(entry, TO, 'submit_evidence', [
      'https://raw.githubusercontent.com/o/r/abc/claims/a.md',
      'https://raw.githubusercontent.com/o/r/abc/code/A.sol',
      'A claim about the code.'
    ], FROM),
    true
  );
  assert.equal(
    transactionMatchesCall(entry, TO, 'submit_evidence', [
      'https://raw.githubusercontent.com/o/r/abc/claims/a.md',
      'https://raw.githubusercontent.com/o/r/abc/code/A.sol',
      'A claim about the code!'
    ], FROM),
    false
  );
});

test('rejects a different sender and undecodable calldata', () => {
  const entry = transaction('judge_evidence', [10]);
  assert.equal(
    transactionMatchesCall(entry, TO, 'judge_evidence', [10], '0x0000000000000000000000000000000000000001'),
    false
  );
  assert.equal(transactionMatchesCall({ callData: 'not-base64' }, TO, 'judge_evidence', [10]), false);
});
