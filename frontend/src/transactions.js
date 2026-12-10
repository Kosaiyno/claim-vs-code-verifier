import { abi } from 'genlayer-js';

// GenLayer calldata is not ABI-encoded: it is a compact map with the method
// name under "" and positional arguments under "args". Decode it with the
// library instead of treating it as text.
export function decodeCalldata(encoded) {
  if (typeof encoded !== 'string' || !encoded) return null;
  try {
    const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    const decoded = abi.calldata.decode(bytes);
    if (!(decoded instanceof Map)) return null;
    const method = decoded.get('');
    const args = decoded.get('args');
    return {
      method: typeof method === 'string' ? method : '',
      args: Array.isArray(args) ? args : []
    };
  } catch {
    return null;
  }
}

function normalizeArg(value) {
  if (typeof value === 'bigint') {
    return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value.toString();
  }
  if (value && typeof value === 'object' && value.bytes) {
    return '0x' + Array.from(value.bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  }
  if (typeof value === 'number') return value;
  return String(value);
}

export function transactionMatchesCall(entry, toAddress, methodName, args, fromAddress) {
  const transaction = entry?.transaction || entry;
  if (!transaction || typeof transaction !== 'object') return false;
  if (String(transaction.to_address || '').toLowerCase() !== String(toAddress || '').toLowerCase()) {
    return false;
  }
  if (
    fromAddress &&
    String(transaction.from_address || '').toLowerCase() !== String(fromAddress).toLowerCase()
  ) {
    return false;
  }

  const call = entry?.decoded || decodeCalldata(entry?.callData ?? transaction?.data?.calldata);
  if (!call || call.method !== methodName) return false;
  if (!Array.isArray(call.args) || call.args.length !== args.length) return false;
  return args.every((expected, index) => normalizeArg(call.args[index]) === normalizeArg(expected));
}
