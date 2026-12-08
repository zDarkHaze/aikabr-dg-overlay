'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createStream } = require('../stream');
const { decodeFrame } = require('../decoder');
const frames = require('./fixtures/frames.json');

test('checks a known frame and rejects a corrupt checksum', () => {
  const sample = frames[0];
  const bytes = Buffer.from(sample.raw, 'hex');
  assert.equal(decodeFrame(bytes).toString('hex'), sample.decoded);
  bytes[2] ^= 1;
  assert.equal(decodeFrame(bytes), null);
});

test('reassembles reordered segments and drops retransmitted bytes', () => {
  const bytes = Buffer.concat(frames.map(frame => Buffer.from(frame.raw, 'hex')));
  const actual = [];
  const stream = createStream(frame => actual.push(frame.toString('hex')));
  stream.push(500, bytes.subarray(0, 5), 10);
  stream.push(508, bytes.subarray(8), 11);
  stream.push(500, bytes.subarray(0, 5), 12);
  stream.push(505, bytes.subarray(5, 8), 13);
  assert.deepEqual(actual, frames.map(frame => frame.decoded));
});

test('finds its first frame after an incomplete initial message', () => {
  const [partial, ...complete] = frames;
  const combined = Buffer.concat([
    Buffer.from(partial.raw, 'hex').subarray(5),
    ...complete.map(frame => Buffer.from(frame.raw, 'hex')),
  ]);
  const actual = [];
  createStream(frame => actual.push(frame.toString('hex'))).push(500, combined, 100);
  assert.deepEqual(actual, complete.map(frame => frame.decoded));
});
