'use strict';
// 依存なしの最小 WebSocket サーバー（テキストフレームのみ、RFC 6455）
const crypto = require('crypto');
const { EventEmitter } = require('events');

const MAX_IN = 1024;          // 受信は短い操作メッセージだけ
const MAX_BUFFERED = 1 << 20; // 受け取りが遅すぎる相手は切る

function frame(opcode, data) {
  const n = data.length;
  let head;
  if (n < 126) head = Buffer.from([0x80 | opcode, n]);
  else if (n < 65536) { head = Buffer.from([0x80 | opcode, 126, 0, 0]); head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, data]);
}

class Socket extends EventEmitter {
  constructor(sock) {
    super();
    this.sock = sock;
    this.open = true;
    this.buf = Buffer.alloc(0);
    sock.setNoDelay(true);
    sock.on('data', (d) => this.read(d));
    sock.on('error', () => this.terminate());
    sock.on('close', () => this.terminate());
    sock.on('end', () => this.terminate());
  }

  send(text) {
    if (!this.open) return;
    if (this.sock.writableLength > MAX_BUFFERED) return this.terminate();
    this.sock.write(frame(1, Buffer.from(text)));
  }

  ping() { if (this.open) this.sock.write(frame(9, Buffer.alloc(0))); }

  terminate() {
    if (!this.open) return;
    this.open = false;
    this.sock.destroy();
    this.emit('close');
  }

  read(data) {
    this.buf = Buffer.concat([this.buf, data]);
    while (this.open && this.buf.length >= 2) {
      const fin = this.buf[0] & 0x80;
      const opcode = this.buf[0] & 0x0f;
      const masked = this.buf[1] & 0x80;
      let len = this.buf[1] & 0x7f;
      let at = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        at = 4;
      }
      // 分割・巨大・マスクなしのフレームは受け付けない
      if (!fin || !masked || len === 127 || len > MAX_IN) return this.terminate();
      if (this.buf.length < at + 4 + len) return;
      const mask = this.buf.subarray(at, at + 4);
      const body = Buffer.from(this.buf.subarray(at + 4, at + 4 + len));
      for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
      this.buf = this.buf.subarray(at + 4 + len);
      if (opcode === 1) this.emit('message', body.toString('utf8'));
      else if (opcode === 8) return this.terminate();
      else if (opcode === 9) this.sock.write(frame(10, body));
      else if (opcode === 10) this.emit('pong');
    }
  }
}

function attach(server, path, onConnection) {
  const clients = new Set();
  server.on('upgrade', (req, sock) => {
    const key = req.headers['sec-websocket-key'];
    const origin = req.headers.origin;
    let sameOrigin = !origin;
    try { sameOrigin = sameOrigin || new URL(origin).host === req.headers.host; } catch (e) { /* 不正な Origin は拒否 */ }
    if (req.url.split('?')[0] !== path || !key || !sameOrigin) return sock.destroy();
    const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const ws = new Socket(sock);
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    onConnection(ws, req);
  });
  return clients;
}

module.exports = { attach };
