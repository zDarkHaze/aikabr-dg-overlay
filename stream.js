'use strict';

const { frameSize, decodeFrame } = require('./decoder');

const HEADER_SIZE = 12;
const MAX_INCOMPLETE_BYTES = 65535;
const MAX_QUEUE_BYTES = 256 * 1024;
const GAP_TIMEOUT_MS = 1500;

function lengthAt(bytes, offset) {
  return offset + 2 <= bytes.length ? frameSize(bytes[offset], bytes[offset + 1]) : 0;
}

function decodeAt(bytes, offset, length) {
  if (length < HEADER_SIZE || offset + length > bytes.length) return null;
  return decodeFrame(bytes.subarray(offset, offset + length));
}

function findBoundary(bytes) {
  for (let offset = 1; offset + 2 * HEADER_SIZE <= bytes.length; offset++) {
    const length = lengthAt(bytes, offset);
    if (length < HEADER_SIZE || (length & 3) || offset + length + HEADER_SIZE > bytes.length) continue;
    const next = offset + length;
    const nextLength = lengthAt(bytes, next);
    if (nextLength < HEADER_SIZE || (nextLength & 3) || next + nextLength > bytes.length) continue;
    const decoded = decodeAt(bytes, offset, length);
    const opcode = decoded?.readUInt16LE(6);
    if (opcode === undefined || opcode < 0x1000 || opcode > 0x7fff) continue;
    const following = decodeAt(bytes, next, nextLength);
    const nextOpcode = following?.readUInt16LE(6);
    if (nextOpcode >= 0x1000 && nextOpcode <= 0x7fff) return offset;
  }
  return -1;
}

function createStream(onPacket, onLoss = () => {}) {
  let nextSeq = null;
  let incomplete = Buffer.alloc(0);
  let aligned = false;
  let waitingSince = null;
  const pending = new Map();
  let pendingBytes = 0;

  function append(bytes, time) {
    incomplete = incomplete.length ? Buffer.concat([incomplete, bytes]) : bytes;
    while (incomplete.length >= HEADER_SIZE) {
      const length = lengthAt(incomplete, 0);
      if (aligned && length >= HEADER_SIZE && length > incomplete.length) break;
      const decoded = decodeAt(incomplete, 0, length);
      if (decoded) {
        aligned = true;
        incomplete = incomplete.subarray(length);
        onPacket(decoded, time);
        continue;
      }
      const offset = findBoundary(incomplete);
      if (offset === -1) {
        if (aligned && length <= incomplete.length) {
          onLoss(time);
          aligned = false;
        }
        break;
      }
      if (aligned) onLoss(time);
      incomplete = incomplete.subarray(offset);
      aligned = true;
    }
    if (incomplete.length > MAX_INCOMPLETE_BYTES) {
      incomplete = incomplete.subarray(-MAX_INCOMPLETE_BYTES);
      aligned = false;
    }
  }

  function drain() {
    for (const [seq, segment] of pending) {
      const start = (seq - nextSeq) | 0;
      if (start > 0) continue;
      pending.delete(seq);
      pendingBytes -= segment.bytes.length;
      if (-start >= segment.bytes.length) continue;
      nextSeq = (seq + segment.bytes.length) >>> 0;
      append(segment.bytes.subarray(-start), segment.time);
      return true;
    }
    return false;
  }

  function advancePastGap(time) {
    const nearest = [...pending.keys()].reduce((closest, seq) =>
      ((seq - nextSeq) | 0) < ((closest - nextSeq) | 0) ? seq : closest);
    nextSeq = nearest;
    incomplete = Buffer.alloc(0);
    aligned = false;
    waitingSince = null;
    onLoss(time);
  }

  return {
    push(seq, bytes, time, flags = 0) {
      if (!bytes.length) return;
      const startSeq = (seq + ((flags & 2) ? 1 : 0)) >>> 0;
      nextSeq ??= startSeq;
      const previous = pending.get(startSeq);
      if (!previous || bytes.length > previous.bytes.length) {
        pending.set(startSeq, { bytes, time });
        pendingBytes += bytes.length - (previous?.bytes.length ?? 0);
      }
      while (drain()) {}
      if (!pending.size) {
        waitingSince = null;
      } else {
        waitingSince ??= time;
        if (pendingBytes > MAX_QUEUE_BYTES || time - waitingSince >= GAP_TIMEOUT_MS) {
          advancePastGap(time);
          while (drain()) {}
        }
      }
    },
  };
}
module.exports = { createStream };
