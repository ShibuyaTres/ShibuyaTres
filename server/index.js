'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { attach } = require('./ws');
const { createGame } = require('./sim');
const { VERSION, REVISION } = require('./version');
const { FACTIONS, AREA_TYPES, AREAS, ROUTE_SEGMENTS, F, UNITS, TEAM_SIZE, WORLD_SCALE } = require('./map');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, '..', 'public');
const TICK_MS = 1000 / 30;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png' };

const server = http.createServer((req, res) => {
  let file;
  try {
    const url = decodeURIComponent(req.url.split('?')[0]);
    file = path.join(PUBLIC, url === '/' ? 'index.html' : url);
  } catch (e) { file = ''; }
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(404); res.end(); return; }
  fs.readFile(file, (err, body) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  });
});

const welcome = {
  type: 'welcome',
  version: VERSION,
  revision: REVISION,
  factions: FACTIONS,
  units: UNITS,
  teamSize: TEAM_SIZE,
  worldScale: WORLD_SCALE,
  areaTypes: AREA_TYPES,
  areas: AREAS.map(({ id, name, label, type, value, r, x, y }) => ({ id, name, label, type, value, r, x, y })),
  edges: ROUTE_SEGMENTS.map((s) => [s.a, s.b]),
};

const rooms = new Map(); // 部屋名 -> { clients:Set, game }
const send = (ws, data) => ws.send(JSON.stringify(data));

function sendLobby(room) {
  const counts = room.game && !room.game.over ? room.game.counts : {};
  for (const ws of room.clients) send(ws, { type: 'lobby', counts });
}

function quit(ws) {
  if (!ws.game) return;
  ws.game.leave(ws.unit);
  ws.game = null;
  ws.unit = null;
}

const clients = attach(server, '/ws', (ws, req) => {
  const name = (new URL(req.url, 'http://x').searchParams.get('room') || 'lobby').slice(0, 32);
  if (!rooms.has(name)) rooms.set(name, { clients: new Set(), game: null });
  const room = rooms.get(name);
  room.clients.add(ws);
  ws.alive = true;
  ws.budget = 60; // 1秒あたりのメッセージ上限
  send(ws, welcome);
  sendLobby(room);

  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', (raw) => {
    if (ws.budget-- <= 0) return;
    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    if (m.type === 'join') {
      quit(ws);
      if (!room.game || room.game.over || !room.game.humanCount) room.game = createGame();
      const unit = Object.hasOwn(F, m.faction) ? room.game.join(m.faction) : null;
      if (!unit) {
        send(ws, { type: 'refused', reason: 'その勢力は満員です。' });
      } else {
        ws.game = room.game;
        ws.unit = unit;
        send(ws, { type: 'joined', unit });
        send(ws, ws.game.snapshot(ws.unit));
      }
      sendLobby(room);
    } else if (m.type === 'quit') {
      quit(ws);
      sendLobby(room);
    } else if (ws.game) {
      ws.game.command(ws.unit, m);
    }
  });
  ws.on('close', () => {
    quit(ws);
    room.clients.delete(ws);
    if (!room.clients.size) rooms.delete(name);
    else sendLobby(room);
  });
});

let last = Date.now();
let tick = 0;
setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.08, (now - last) / 1000);
  last = now;
  tick += 1;
  for (const room of rooms.values()) {
    // 試合が終わった後も、結果画面の人がいる試合はそのままにする
    const games = new Set([...room.clients].map((ws) => ws.game).filter(Boolean));
    for (const game of games) {
      game.step(dt);
      if (tick % 2 && !game.over) continue; // 状態の配信は毎秒15回
      const events = game.drainEvents();
      for (const ws of room.clients) {
        if (ws.game !== game) continue;
        send(ws, { ...game.snapshot(ws.unit), events });
      }
      if (game.over) for (const ws of room.clients) if (ws.game === game) quit(ws);
    }
  }
}, TICK_MS);

setInterval(() => { for (const ws of clients) ws.budget = 60; }, 1000);
setInterval(() => {
  for (const ws of clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 15000);

server.listen(PORT, () => console.log(`ShibuyaTres Ver.${VERSION} Rev.${REVISION}: http://localhost:${PORT}`));
