'use strict';

const TRANSITION_WINDOW_MS = 1200;
const OPCODE = {
  memberState: 0x3026, dungeonState: 0x3034, acceptDungeon: 0x3055,
  notice: 0x1884, inventorySlot: 0x3c0e, zoneReset: 0x1031,
};

function bankFrom(saved) {
  const amount = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
  const startedAt = Number.isSafeInteger(saved?.startedAt) && saved.startedAt > 0 ? saved.startedAt : null;
  const laps = [];
  if (startedAt !== null && Array.isArray(saved.laps)) {
    for (const lap of saved.laps) {
      if (!Number.isSafeInteger(lap?.startedAt) || !Number.isSafeInteger(lap?.endedAt) ||
        lap.startedAt < startedAt || lap.endedAt < lap.startedAt ||
        !['ended', 'interrupted'].includes(lap.outcome)) continue;
      laps.push({
        startedAt: lap.startedAt, endedAt: lap.endedAt, outcome: lap.outcome,
        units: amount(lap.units), leopoldGold: amount(lap.leopoldGold), partial: lap.partial === true,
      });
    }
  }
  return {
    units: amount(saved?.units),
    leopoldGold: amount(saved?.leopoldGold),
    partial: saved?.partial === true || (startedAt === null && amount(saved?.units) > 0),
    startedAt,
    endedAt: startedAt !== null && Number.isSafeInteger(saved?.endedAt) && saved.endedAt >= startedAt
      ? saved.endedAt : null,
    endedRuns: startedAt === null ? 0 : Math.max(amount(saved?.endedRuns), laps.filter(lap => lap.outcome === 'ended').length),
    laps,
  };
}

function createTracker(prices, cityTax = 10) {
  const inventory = new Map();
  let signals = {};
  let phase = 'waiting';
  let startedAt = null;
  let endedAt = null;
  let leopoldGold = 0;
  let units = 0;
  let partial = false;
  let bank = bankFrom();
  const taxed = gold => Math.floor(gold * (100 - cityTax) / 100);

  function latestGroup(...times) {
    if (times.some(time => time === undefined)) return null;
    const first = Math.min(...times);
    return Math.max(...times) - first <= TRANSITION_WINDOW_MS ? first : null;
  }

  function recordLap(time, outcome) {
    endedAt = Math.max(startedAt, time);
    phase = outcome === 'ended' ? 'finished' : 'interrupted';
    if (outcome === 'ended') {
      bank.endedRuns++;
    } else {
      partial = true;
      bank.partial = true;
    }
    bank.laps.push({ startedAt, endedAt, outcome, units, leopoldGold, partial });
    signals = {};
  }

  function updateTransition(opcode, packet, time) {
    if (opcode === OPCODE.memberState && packet.length === 268) {
      const empty = packet.subarray(12).every(byte => byte === 0);
      signals[empty ? 'emptyGroup' : 'group'] = time;
    } else if (opcode === OPCODE.dungeonState && packet.length === 16) {
      const state = packet.readInt32LE(12);
      if (state === 3) signals.active = time;
      if (state === -2) signals.left = time;
    } else if (opcode === OPCODE.acceptDungeon && packet.length === 16 && packet.readUInt32LE(12) > 0) {
      signals.accepted = time;
    } else if (opcode === OPCODE.notice && packet.length === 144 &&
      packet.subarray(16).toString('latin1').includes('concordou em entrar na dungeon.')) {
      signals.notice = time;
    } else if (opcode === OPCODE.zoneReset && packet.length === 20 &&
      packet.readInt32LE(12) === -1 && packet.readUInt32LE(16) === 0) {
      signals.zoneReset = time;
    } else {
      return false;
    }

    const exitTime = latestGroup(signals.emptyGroup, signals.left);
    if (phase === 'running') {
      if (exitTime !== null && exitTime >= startedAt) {
        recordLap(exitTime, 'ended');
        return true;
      }
      return false;
    }

    if (phase === 'waiting' && latestGroup(signals.emptyGroup, signals.left, signals.zoneReset) !== null) {
      phase = 'exit-observed';
      signals = {};
      return true;
    }

    const start = latestGroup(signals.group, signals.active, signals.accepted) ??
      latestGroup(signals.group, signals.active, signals.notice);
    if (start === null) return false;
    phase = 'running';
    startedAt = start;
    bank.startedAt ??= start;
    endedAt = null;
    units = 0;
    leopoldGold = 0;
    partial = false;
    signals = {};
    return true;
  }

  function updateInventory(packet) {
    if (packet.length !== 36 || packet[13] !== 1) return false;
    const slot = packet.readUInt16LE(14);
    const id = packet.readUInt16LE(16);
    if (id !== packet.readUInt16LE(18)) return false;
    const instance = packet.readUInt32LE(20);
    const quantity = packet.readUInt32LE(32);
    const before = inventory.get(slot);
    inventory.set(slot, { id, instance, quantity });
    const price = prices.get(id);
    if (phase !== 'running' || packet[12] !== 1 || price === undefined || !quantity) return false;

    if (!before || (before.id !== 0 && (before.id !== id || before.instance !== instance))) {
      const changed = !partial;
      partial = true;
      bank.partial = true;
      return changed;
    }
    const gained = quantity - before.quantity;
    if (gained <= 0) return false;
    units += gained;
    leopoldGold += gained * price;
    bank.units += gained;
    bank.leopoldGold += gained * price;
    return true;
  }

  function interrupt(time) {
    inventory.clear();
    signals = {};
    if (phase === 'running') recordLap(time, 'interrupted');
  }

  return {
    restoreBank(saved) {
      inventory.clear();
      signals = {};
      phase = 'waiting';
      startedAt = endedAt = null;
      units = leopoldGold = 0;
      partial = false;
      bank = bankFrom(saved);
    },
    accept(packet, time) {
      if (bank.endedAt !== null || packet.length < 12) return false;
      const opcode = packet.readUInt16LE(6);
      return opcode === OPCODE.inventorySlot ? updateInventory(packet) : updateTransition(opcode, packet, time);
    },
    interrupt,
    finishSession(time) {
      if (bank.startedAt === null || bank.endedAt !== null) return false;
      interrupt(time);
      bank.endedAt = Math.max(bank.startedAt, time);
      return true;
    },
    snapshot(now = Date.now()) {
      return {
        phase, startedAt, endedAt, units, leopoldGold, partial,
        taxedGold: taxed(leopoldGold),
        bank: {
          ...bank, taxedGold: taxed(bank.leopoldGold),
          laps: bank.laps.map(lap => ({ ...lap, taxedGold: taxed(lap.leopoldGold) })),
        },
        elapsedMs: startedAt === null ? 0 : Math.max(0, (endedAt ?? now) - startedAt),
      };
    },
  };
}
module.exports = { createTracker };
