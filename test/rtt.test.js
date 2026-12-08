'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createRtt } = require('../rtt');

test('measures acknowledged sends over wraparound, rejects retransmissions, and expires old ping', () => {
  const ping = createRtt();
  ping.sent(0xfffffff8, 16, 1000);
  assert.equal(ping.received(8, 1031), true);
  assert.equal(ping.milliseconds(1031), 31);
  ping.sent(8, 10, 1050);
  ping.sent(8, 10, 1250);
  assert.equal(ping.received(18, 1280), false);
  assert.equal(ping.milliseconds(1280), 31);
  ping.sent(18, 4, 1300);
  ping.sent(18, 4, 1301);
  ping.received(22, 1340);
  assert.equal(ping.milliseconds(1340), 36);
  assert.equal(ping.milliseconds(26000), null);
});
