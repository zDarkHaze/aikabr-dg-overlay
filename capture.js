'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { execFile } = require('node:child_process');
const { createStream } = require('./stream');
const { createRtt } = require('./rtt');

const STATUSES = new Set(['connected', 'waiting', 'game-closed', 'ambiguous', 'network-error']);
const EXECUTE_HELPER = [
  "$ErrorActionPreference = 'Stop'",
  "Start-Process -FilePath $env:AIKABR_DG_HELPER -ArgumentList $env:AIKABR_DG_PIPE -Verb RunAs -WindowStyle Hidden",
].join('\n');

function createCapture(helper, events) {
  let run = null;

  function interrupt(current) {
    const hadStream = Boolean(current.stream);
    current.stream = null;
    current.rtt = null;
    current.generation = null;
    if (hadStream) events.interrupt(Date.now());
  }

  function stop(status = 'idle') {
    const current = run;
    if (!current) return;
    run = null;
    clearTimeout(current.connectTimer);
    if (current.server.listening) current.server.close();
    current.socket?.destroy();
    interrupt(current);
    events.status(status);
  }

  function handleMessage(current, message) {
    if (message.type === 'state' && STATUSES.has(message.status) && Number.isInteger(message.generation)) {
      const { status, generation } = message;
      if (status !== 'connected' || generation !== current.generation) {
        interrupt(current);
      }
      if (status === 'connected' && !current.stream) {
        if (typeof message.game === 'string' && /^\d+:\d+$/.test(message.game)) events.game?.(message.game);
        current.generation = generation;
        current.rtt = createRtt();
        current.stream = createStream((packet, time) => {
          setStatus(current, 'connected');
          events.packet(packet, time);
        }, events.interrupt);
        setStatus(current, 'listening');
      } else if (status !== 'connected') {
        if (status === 'game-closed' && current.status !== status) events.gameClosed?.(Date.now());
        setStatus(current, status);
      }
      return;
    }
    if (!current.stream || message.type !== 'segment' || !Number.isInteger(message.sequence) ||
      message.sequence < 0 || message.sequence > 0xffffffff || !Number.isFinite(message.time)) return;
    if (message.direction === 'send') {
      if (Number.isInteger(message.length) && message.length > 0 && message.length <= 65535) {
        current.rtt.sent(message.sequence, message.length, message.time);
      }
    } else if (message.direction === 'recv') {
      const validAck = Number.isInteger(message.ack) && message.ack >= 0 && message.ack <= 0xffffffff;
      if ((message.flags & 16) && validAck && current.rtt.received(message.ack, message.time)) {
        events.ping?.(current.rtt.milliseconds(message.time), message.time);
      }
      if (typeof message.payload === 'string' && message.payload.length && message.payload.length <= 88000) {
        current.stream.push(message.sequence, Buffer.from(message.payload, 'base64'), message.time, message.flags);
      }
    }
  }

  function setStatus(current, status) {
    if (current.status === status) return;
    current.status = status;
    events.status(status);
  }

  function connect(current, socket) {
    if (run !== current || current.socket) {
      socket.destroy();
      return;
    }
    clearTimeout(current.connectTimer);
    current.socket = socket;
    current.server.close();
    socket.setEncoding('ascii');
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk;
      let boundary;
      while ((boundary = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 1);
        if (line.length > 90000) continue;
        try {
          handleMessage(current, JSON.parse(line));
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
      }
      if (buffer.length > 90000 && run === current) stop('helper-error');
    });
    socket.on('error', () => { if (run === current) stop('helper-error'); });
    socket.on('close', () => { if (run === current) stop('helper-error'); });
  }

  return {
    start() {
      if (run) return;
      if (!fs.existsSync(helper)) {
        events.status('helper-error');
        return;
      }

      const name = 'aikabr-dg-' + randomBytes(16).toString('hex');
      const current = { status: 'authorizing' };
      current.server = net.createServer(socket => connect(current, socket));
      run = current;
      events.status(current.status);

      current.server.on('error', () => { if (run === current) stop('helper-error'); });
      current.server.listen('\\\\.\\pipe\\' + name, () => {
        if (run !== current) {
          current.server.close();
          return;
        }

        const shell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32',
          'WindowsPowerShell', 'v1.0', 'powershell.exe');
        execFile(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', EXECUTE_HELPER], {
          windowsHide: true,
          env: { ...process.env, AIKABR_DG_PIPE: name, AIKABR_DG_HELPER: helper },
        }, error => {
          if (run !== current || current.socket) return;
          if (error) {
            stop(error.code === 'ENOENT' ? 'helper-error' : 'denied');
          } else {
            current.connectTimer = setTimeout(() => {
              if (run === current && !current.socket) stop('helper-error');
            }, 12000);
          }
        });
      });
    },
    stop,
  };
}

module.exports = { createCapture };
