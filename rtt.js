'use strict';

const SAMPLE_WINDOW = 7;
const SAMPLE_EXPIRY_MS = 20000;
const MAX_ACK_DELAY_MS = 15000;
const MAX_PENDING = 192;
const before = (left, right) => ((left - right) | 0) < 0;

function createRtt() {
  const pending = [];
  const samples = [];
  let lastAck;
  let lastSampleTime = 0;

  return {
    sent(sequence, length, time) {
      if (!length) return;
      const end = (sequence + length) >>> 0;
      if (lastAck !== undefined && !before(lastAck, end)) return;
      const existing = pending.find(segment => segment.start === sequence && segment.end === end);
      // The same IP packet can appear on two network adapters in a single capture.
      if (existing && time - existing.time < 8) return;
      let retransmitted = false;
      for (const segment of pending) {
        if (before(sequence, segment.end) && before(segment.start, end)) {
          segment.retransmitted = true;
          retransmitted = true;
        }
      }
      pending.push({ start: sequence, end, time, retransmitted });
      if (pending.length > MAX_PENDING) pending.shift();
    },
    received(ack, time) {
      if (lastAck !== undefined && !before(lastAck, ack)) return false;
      lastAck = ack;
      let sample;
      for (let index = pending.length - 1; index >= 0; index--) {
        const segment = pending[index];
        const age = time - segment.time;
        if (before(ack, segment.end) && age <= MAX_ACK_DELAY_MS) continue;
        pending.splice(index, 1);
        if (segment.end === ack && !segment.retransmitted && age > 0 && age <= MAX_ACK_DELAY_MS) sample = age;
      }
      if (sample === undefined) return false;
      if (time - lastSampleTime >= SAMPLE_EXPIRY_MS) samples.length = 0;
      samples.push(sample);
      if (samples.length > SAMPLE_WINDOW) samples.shift();
      lastSampleTime = time;
      return true;
    },
    milliseconds(time) {
      if (!samples.length || time - lastSampleTime >= SAMPLE_EXPIRY_MS) return null;
      const sorted = [...samples].sort((left, right) => left - right);
      const middle = Math.floor(sorted.length / 2);
      return Math.round((sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2);
    },
  };
}

module.exports = { createRtt, SAMPLE_EXPIRY_MS };
