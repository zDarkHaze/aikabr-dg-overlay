'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createTracker } = require('../tracker');
const { items, cityTax } = require('../catalog.json');

const prices = new Map(items.map(item => [item.id, item.gold]));
const firstEntry = 1700000000000;
const minute = 60000;

function packet(opcode, size) {
  const bytes = Buffer.alloc(size);
  bytes.writeUInt16LE(size, 0);
  bytes.writeUInt16LE(opcode, 6);
  return bytes;
}

function enter(tracker, time) {
  const accepted = packet(0x3055, 16);
  accepted.writeUInt32LE(9, 12);
  const party = packet(0x3026, 268);
  party[12] = 1;
  const status = packet(0x3034, 16);
  status.writeInt32LE(3, 12);
  tracker.accept(accepted, time);
  tracker.accept(party, time + 5);
  tracker.accept(status, time + 20);
}

function leave(tracker, time) {
  const status = packet(0x3034, 16);
  status.writeInt32LE(-2, 12);
  tracker.accept(packet(0x3026, 268), time);
  tracker.accept(status, time + 15);
}

function observeZoneReset(tracker, time) {
  const signal = packet(0x1031, 20);
  signal.writeInt32LE(-1, 12);
  tracker.accept(signal, time);
}

function stack(tracker, time, quantity, update = 1) {
  const inventory = packet(0x3c0e, 36);
  inventory[12] = update;
  inventory[13] = 1;
  inventory.writeUInt16LE(5, 14);
  inventory.writeUInt16LE(4801, 16);
  inventory.writeUInt16LE(4801, 18);
  inventory.writeUInt32LE(101, 20);
  inventory.writeUInt32LE(quantity, 32);
  tracker.accept(inventory, time);
}

test('carries gold and time across rounds and records the loot of each lap', () => {
  const tracker = createTracker(prices, cityTax);
  enter(tracker, firstEntry);
  stack(tracker, firstEntry + 100, 10);
  stack(tracker, firstEntry + 200, 13);
  leave(tracker, firstEntry + 10 * minute);
  leave(tracker, firstEntry + 10 * minute + 100);

  const first = tracker.snapshot(firstEntry + 11 * minute).bank;
  assert.equal(first.startedAt, firstEntry);
  assert.equal(first.endedRuns, 1);
  assert.equal(first.leopoldGold, 26160);

  enter(tracker, firstEntry + 15 * minute);
  const newRound = tracker.snapshot(firstEntry + 15 * minute + 25);
  assert.equal(newRound.bank.startedAt, firstEntry);
  assert.equal(newRound.bank.leopoldGold, first.leopoldGold);
  assert.equal(newRound.leopoldGold, 0);

  stack(tracker, firstEntry + 15 * minute + 200, 15);
  leave(tracker, firstEntry + 25 * minute);
  const last = tracker.snapshot(firstEntry + 25 * minute + 30).bank;
  assert.equal(last.leopoldGold, 43600);
  assert.equal(last.taxedGold, 39240);
  assert.equal(last.endedRuns, 2);
  assert.deepEqual(last.laps.map(lap => [lap.endedAt - lap.startedAt, lap.leopoldGold]), [
    [10 * minute, 26160],
    [10 * minute, 17440],
  ]);
});

test('ignores slot moves and stores interrupted runs without adding to completed runs', () => {
  const tracker = createTracker(prices, cityTax);
  tracker.restoreBank({ units: 1, leopoldGold: 8720 });
  enter(tracker, firstEntry);
  stack(tracker, firstEntry + 500, 15, 0);
  stack(tracker, firstEntry + 1000, 16);
  tracker.interrupt(firstEntry + 5 * minute);

  const saved = tracker.snapshot().bank;
  const restarted = createTracker(prices, cityTax);
  restarted.restoreBank(JSON.parse(JSON.stringify(saved)));
  restarted.finishSession(firstEntry + 10 * minute);
  const result = restarted.snapshot().bank;
  assert.equal(result.startedAt, firstEntry);
  assert.equal(result.endedAt, firstEntry + 10 * minute);
  assert.equal(result.endedRuns, 0);
  assert.equal(result.partial, true);
  assert.equal(result.leopoldGold, 17440);
  assert.equal(result.laps.length, 1);
  assert.equal(result.laps[0].outcome, 'interrupted');
  assert.equal(result.laps[0].leopoldGold, 8720);
});

test('reports an exit captured after attaching mid-dungeon without inventing a start or a lap', () => {
  const tracker = createTracker(prices, cityTax);
  tracker.restoreBank({ units: 3, leopoldGold: 26160, startedAt: firstEntry - 300000, endedRuns: 1 });
  leave(tracker, firstEntry);
  assert.equal(tracker.snapshot(firstEntry).phase, 'waiting');
  observeZoneReset(tracker, firstEntry + 15);

  const detected = tracker.snapshot(firstEntry + 1000);
  assert.equal(detected.phase, 'exit-observed');
  assert.equal(detected.startedAt, null);
  assert.equal(detected.elapsedMs, 0);
  assert.equal(detected.bank.endedAt, null);
  assert.equal(detected.bank.endedRuns, 1);
  assert.equal(detected.bank.leopoldGold, 26160);
  assert.deepEqual(detected.bank.laps, []);

  enter(tracker, firstEntry + 15000);
  const next = tracker.snapshot(firstEntry + 16000);
  assert.equal(next.phase, 'running');
  assert.equal(next.bank.startedAt, firstEntry - 300000);
  assert.equal(next.bank.leopoldGold, 26160);
});
