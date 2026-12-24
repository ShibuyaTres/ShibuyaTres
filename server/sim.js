'use strict';
// 権威サーバーのゲーム本体。1試合 = createGame() 1個。
const {
  DURATION, TAKEDOWN_BONUS, RESPAWN, PRESENCE_PAD, WORLD_W, WORLD_H, TEAM_SIZE, UNITS, UIDS, FACTIONS, F, FIDS, AREA_TYPES, AREAS, AREA_BY_ID, nei, ROUTE_SEGMENTS,
} = require('./map');

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);
const BATTLE_W = 560;
const HOME_TURF_BUFF = 1.2; // 自分の所有地で戦うときの与ダメージ倍率

// 本拠地に入れるのはその勢力だけ。勢力ごとに、他勢力の本拠地を除いた道を使う
const blocked = (areaId, fid) => AREA_BY_ID[areaId].type === 'honkyo' && areaId !== F[fid].home;
const SEGMENTS = Object.fromEntries(FIDS.map((f) => [f, ROUTE_SEGMENTS.filter((s) => !blocked(s.a, f) && !blocked(s.b, f))]));
const openNei = (id, fid) => nei(id).filter((n) => !blocked(n, fid));

function createGame() {
  const humans = new Map(); // unitId -> { help }
  let events = [];
  let encounters = [];
  const emit = (name) => events.push({ e: 'sfx', name });
  const encounterOf = (id) => encounters.find((e) => e.line.includes(id));
  const inBattle = (id) => !!encounterOf(id);

  const units = {};
  const owner = {};
  FACTIONS.forEach((f) => { owner[f.home] = f.id; });
  UNITS.forEach(({ id, f, n }) => {
    const home = AREA_BY_ID[F[f].home];
    units[id] = {
      id, f, n, name: `${F[f].name}${n}`, x: home.x, y: home.y, hp: F[f].hp, maxHp: F[f].hp, lastShot: -9, down: false, respawnAt: 0,
      slowUntil: 0, order: null, thinkAt: 0, area: null, keys: { dx: 0, dy: 0 }, readyAt: 0, moving: false, goal: null, leftArea: null, trip: null,
    };
  });
  const state = { phase: 'playing', t: 0, units, owner, capture: {}, scores: { street: 0, tech: 0, culture: 0 }, log: [] };

  /* ---------- geometry ---------- */
  function areaAt(x, y, fid) {
    let best = null;
    let bd = Infinity;
    for (const a of AREAS) {
      if (blocked(a.id, fid)) continue;
      const d = dist(x, y, a.x, a.y);
      if (d <= a.r + PRESENCE_PAD && d < bd) { bd = d; best = a; }
    }
    return best;
  }


  function fightAreaOf(u) {
    const a = areaAt(u.x, u.y, u.f);
    return a && (a.type === 'na' || a.type === 'kyoten') ? a : null;
  }


  function sameFightArea(a, b) {
    const aa = fightAreaOf(a);
    const ba = fightAreaOf(b);
    return !!aa && !!ba && aa.id === ba.id;
  }

  function controlledValue() {
    const v = { street: 0, tech: 0, culture: 0 };
    for (const a of AREAS) {
      const o = state.owner[a.id];
      if (o) v[o] += a.value;
    }
    return v;
  }

  function controlledCount(faction) {
    return AREAS.filter((a) => state.owner[a.id] === faction).length;
  }

  // only を指定すると、その勢力の人にだけ見えるログになる
  function log(text, faction = null, kind = '', only = null) {
    state.log.unshift({ t: Math.floor(state.t), text, faction, kind, only });
    if (state.log.length > 40) state.log.length = 40;
  }

  /* ---------- combat ---------- */
  function downUnit(unit, killerId) {
    unit.down = true;
    unit.hp = 0;
    const home = AREA_BY_ID[F[unit.f].home];
    const fast = state.owner[home.id] === unit.f;
    unit.respawnAt = state.t + (fast ? RESPAWN - 1.5 : RESPAWN);
    state.scores[killerId] += TAKEDOWN_BONUS;
    log(`${F[killerId].name}が${unit.name}を撃破（+${TAKEDOWN_BONUS}）`, killerId, 'down');

  }

  /* ---------- capture ---------- */
  function onCapture(area, faction) {
    log(`${F[faction].name}が${area.name}を確保`, faction, 'capture');
    events.push({ e: 'claim', id: area.id });
    emit('capture');
  }

  function updateCapture(dt) {
    const present = {};
    for (const id of UIDS) {
      const u = state.units[id];
      u.area = null;
      if (u.down) continue;
      const a = areaAt(u.x, u.y, u.f);
      if (!a) continue;
      u.area = a.id;
      if (!present[a.id]) present[a.id] = new Set();
      present[a.id].add(u.f);
    }

    for (const a of AREAS) {
      if (a.type === 'honkyo') continue;
      const here = present[a.id];
      const cap = state.capture[a.id];
      if (!here || here.size === 0) {
        if (cap) {
          cap.p -= dt * 0.4;
          if (cap.p <= 0) delete state.capture[a.id];
        }
        continue;
      }
      if (here.size > 1) continue;
      const f = here.values().next().value;
      const ownHere = state.owner[a.id];
      if (ownHere === f) {
        if (cap) {
          cap.p -= dt * 0.8;
          if (cap.p <= 0) delete state.capture[a.id];
        }
        continue;
      }
      // An area belongs to whichever single faction is standing in it.
      // A previous owner keeps it only while one of its champions is there.
      state.owner[a.id] = f;
      delete state.capture[a.id];
      onCapture(a, f);
    }
  }

  /* ---------- movement on route network ---------- */
  function projectOnSegment(px, py, seg) {
    const dx = seg.bx - seg.ax;
    const dy = seg.by - seg.ay;
    const l2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((px - seg.ax) * dx + (py - seg.ay) * dy) / l2));
    const x = seg.ax + dx * t;
    const y = seg.ay + dy * t;
    return { x, y, t, d: Math.hypot(px - x, py - y), seg };
  }

  function nearestRoutePoint(px, py, fid) {
    let best = null;
    for (const seg of SEGMENTS[fid]) {
      const p = projectOnSegment(px, py, seg);
      if (!best || p.d < best.d) best = p;
    }
    return best;
  }

  function nearestRouteNode(px, py, maxD, fid) {
    let best = null;
    let bd = maxD;
    for (const a of AREAS) {
      if (blocked(a.id, fid)) continue;
      const d = Math.hypot(px - a.x, py - a.y);
      if (d <= bd) { bd = d; best = a; }
    }
    return best;
  }

  function routeNodePath(startId, destId, fid) {
    if (startId === destId) return [startId];
    const dist = {};
    const prev = {};
    const unvisited = new Set();
    for (const a of AREAS) { dist[a.id] = Infinity; unvisited.add(a.id); }
    dist[startId] = 0;
    while (unvisited.size) {
      let cur = null;
      let best = Infinity;
      for (const id of unvisited) {
        if (dist[id] < best) { best = dist[id]; cur = id; }
      }
      if (cur === null || !isFinite(best)) break;
      if (cur === destId) break;
      unvisited.delete(cur);
      for (const nid of openNei(cur, fid)) {
        if (!unvisited.has(nid)) continue;
        const a = AREA_BY_ID[cur];
        const b = AREA_BY_ID[nid];
        const nd = dist[cur] + Math.hypot(a.x - b.x, a.y - b.y);
        if (nd < dist[nid]) { dist[nid] = nd; prev[nid] = cur; }
      }
    }
    if (!isFinite(dist[destId])) return null;
    const path = [];
    let cur = destId;
    while (cur) {
      path.push(cur);
      if (cur === startId) break;
      cur = prev[cur];
    }
    if (path[path.length - 1] !== startId) return null;
    return path.reverse();
  }

  function pathPointCost(ids) {
    let total = 0;
    for (let i = 1; i < ids.length; i++) {
      const a = AREA_BY_ID[ids[i - 1]];
      const b = AREA_BY_ID[ids[i]];
      total += Math.hypot(a.x - b.x, a.y - b.y);
    }
    return total;
  }

  function buildRoutePoints(u, tx, ty) {
    const dest = nearestRoutePoint(tx, ty, u.f);
    const here = nearestRoutePoint(u.x, u.y, u.f);
    if (!dest || !here) return null;
    const key = `${dest.x.toFixed(1)},${dest.y.toFixed(1)}`;
    if (u.route && u.routeKey === key) return u.route;

    // Keep an off-network position on the nearest route point.
    if (here.d > 2.5) {
      u.x = here.x;
      u.y = here.y;
    }

    const starts = [];
    const node = nearestRouteNode(u.x, u.y, 2.8, u.f);
    if (node) {
      starts.push({ id: node.id, cost: 0 });
    } else {
      const ea = AREA_BY_ID[here.seg.a];
      const eb = AREA_BY_ID[here.seg.b];
      starts.push({ id: ea.id, cost: Math.hypot(u.x - ea.x, u.y - ea.y) });
      starts.push({ id: eb.id, cost: Math.hypot(u.x - eb.x, u.y - eb.y) });
    }

    const ends = [];
    if (dest.t <= 0.02) {
      ends.push({ id: dest.seg.a, cost: 0 });
    } else if (dest.t >= 0.98) {
      ends.push({ id: dest.seg.b, cost: 0 });
    } else {
      const ea = AREA_BY_ID[dest.seg.a];
      const eb = AREA_BY_ID[dest.seg.b];
      ends.push({ id: ea.id, cost: Math.hypot(dest.x - ea.x, dest.y - ea.y) });
      ends.push({ id: eb.id, cost: Math.hypot(dest.x - eb.x, dest.y - eb.y) });
    }

    let best = null;
    // If both are already on the same segment, travel directly along it.
    if (here.d <= 2.5 && here.seg.key === dest.seg.key) {
      const direct = Math.hypot(dest.x - u.x, dest.y - u.y);
      best = { cost: direct, points: [{ x: dest.x, y: dest.y }] };
    }

    for (const st of starts) {
      for (const en of ends) {
        const ids = routeNodePath(st.id, en.id, u.f);
        if (!ids) continue;
        const cost = st.cost + pathPointCost(ids) + en.cost;
        if (best && cost >= best.cost) continue;
        const pts = ids.map((id) => ({ x: AREA_BY_ID[id].x, y: AREA_BY_ID[id].y }));
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(last.x - dest.x, last.y - dest.y) > 0.8) {
          pts.push({ x: dest.x, y: dest.y });
        }
        best = { cost, points: pts };
      }
    }

    if (!best) return null;
    u.route = best.points;
    u.routeKey = key;
    return u.route;
  }

  function moveAlongRoute(u, spd, dt) {
    if (!u.order) {
      u.route = null;
      u.routeKey = '';
      return false;
    }
    const pts = buildRoutePoints(u, u.order.x, u.order.y);
    if (!pts || !pts.length) {
      u.order = null;
      u.route = null;
      u.routeKey = '';
      return false;
    }
    while (pts.length) {
      const wp = pts[0];
      const dx = wp.x - u.x;
      const dy = wp.y - u.y;
      const d = Math.hypot(dx, dy);
      if (d <= 5) {
        pts.shift();
        continue;
      }
      const step = Math.min(d, spd * dt);
      u.x = clamp(u.x + (dx / d) * step, 40, 1560);
      u.y = clamp(u.y + (dy / d) * step, 40, 920);
      return true;
    }
    u.order = null;
    u.route = null;
    u.routeKey = '';
    return false;
  }

  const nearestArea = (x, y, list = AREAS) => list.reduce((a, b) => (dist(x, y, a.x, a.y) <= dist(x, y, b.x, b.y) ? a : b));

  // 行き先へ向けて出発する。origin は引き返すときに戻るエリア
  function startTrip(u, area) {
    const origin = nearestArea(u.x, u.y, AREAS.filter((a) => !blocked(a.id, u.f)));
    u.order = { x: area.x, y: area.y };
    u.trip = origin.id === area.id ? null : { origin: origin.id, passed: false, returning: false };
  }

  // 出発したエリア以外のマスに着いたら「隣のエリアを過ぎた」
  function updateTrip(u) {
    if (!u.order) { u.trip = null; return; }
    const t = u.trip;
    if (t && !t.passed && AREAS.some((a) => a.id !== t.origin && dist(u.x, u.y, a.x, a.y) <= 6)) t.passed = true;
  }

  function notify(id, text) {
    const h = humans.get(id);
    h.notice = { n: (h.notice?.n || 0) + 1, text };
  }

  // 移動の指示。移動中のクリックは、隣のエリアに着く前なら引き返し、それ以外は無効
  function requestMove(id, x, y) {
    const u = units[id];
    if (u.order) {
      const t = u.trip;
      if (t && t.returning) notify(id, '引き返し中');
      else if (t && !t.passed) {
        t.returning = true;
        const back = AREA_BY_ID[t.origin];
        u.order = { x: back.x, y: back.y };
        u.leftArea = null; // 戦闘から離れた直後に戻った場合は、また参加できる
        notify(id, '引き返し中');
      } else notify(id, '目的地に向かいます');
      return;
    }
    const area = nearestArea(x, y, AREAS.filter((a) => !blocked(a.id, u.f)));
    if (dist(u.x, u.y, area.x, area.y) > 6) startTrip(u, area);
  }

  function keyboardRoute(u) {
    if (!humans.has(u.id) || u.order) return;
    let { dx, dy } = u.keys;
    if (!dx && !dy) return;
    const l = Math.hypot(dx, dy) || 1;
    dx /= l;
    dy /= l;
    const node = nearestRouteNode(u.x, u.y, 3.5, u.f);
    let candidates = [];
    if (node) candidates = openNei(node.id, u.f).map((id) => AREA_BY_ID[id]);
    else {
      const here = nearestRoutePoint(u.x, u.y, u.f);
      if (here) candidates = [AREA_BY_ID[here.seg.a], AREA_BY_ID[here.seg.b]];
    }
    let best = null;
    let bestDot = 0.18;
    for (const a of candidates) {
      const ax = a.x - u.x;
      const ay = a.y - u.y;
      const al = Math.hypot(ax, ay) || 1;
      const dot = (ax / al) * dx + (ay / al) * dy;
      if (dot > bestDot) { bestDot = dot; best = a; }
    }
    if (best) startTrip(u, best);
  }

  function updateUnits(dt) {
    for (const id of UIDS) {
      const u = state.units[id];
      u.moving = false;
      if (inBattle(id)) {
        // 戦闘中や順番待ちの人は、そのエリアの真ん中へ寄る
        const at = AREA_BY_ID[encounterOf(id).areaId];
        const d = dist(u.x, u.y, at.x, at.y);
        if (d > 0.5 && !u.down) {
          const go = Math.min(d, F[u.f].spd * 3 * dt);
          u.x += ((at.x - u.x) / d) * go;
          u.y += ((at.y - u.y) / d) * go;
          u.route = null;
          u.routeKey = '';
          u.moving = true;
        }
        continue;
      }
      if (u.down) {
        if (state.t >= u.respawnAt) {
          const home = AREA_BY_ID[F[u.f].home];
          u.down = false;
          u.leftArea = null;
          u.trip = null;
          u.hp = u.maxHp;
          u.x = home.x;
          u.y = home.y;
          u.order = null;
          u.route = null;
          u.routeKey = '';
          u.lastShot = state.t;
        }
        continue;
      }
      const info = F[u.f];
      const slowed = state.t < u.slowUntil ? 0.62 : 1;
      keyboardRoute(u);
      const moved = moveAlongRoute(u, info.spd * slowed, dt);
      u.moving = moved;
      updateTrip(u);
      const a = u.area ? AREA_BY_ID[u.area] : null;
      if (a && a.id === info.home && state.owner[a.id] === u.f && !moved) {
        u.hp = Math.min(u.maxHp, u.hp + 7 * dt);
      }
    }
  }

  /* ---------- ai ---------- */
  function aiThink(dt) {
    for (const id of UIDS) {
      if (humans.has(id) || inBattle(id)) continue;
      const u = state.units[id];
      if (u.down) continue;
      u.thinkAt -= dt;
      if (u.thinkAt > 0) continue;
      u.thinkAt = 0.45 + Math.random() * 0.4;

      let foe = null;
      let bd = Infinity;
      for (const o of UIDS) {
        const e = state.units[o];
        if (e.f === u.f) continue;
        if (e.down) continue;
        if (!sameFightArea(u, e)) continue;
        const d = dist(u.x, u.y, e.x, e.y);
        if (d < bd) { bd = d; foe = e; }
      }
      const w = F[u.f].weapon;
      if (foe && bd < 230) {
        if (w.kind === 'beam' && bd < w.range * 0.5) {
          const dx = u.x - foe.x;
          const dy = u.y - foe.y;
          const l = Math.hypot(dx, dy) || 1;
          u.order = { x: clamp(u.x + (dx / l) * 130, 40, 1560), y: clamp(u.y + (dy / l) * 130, 40, 920) };
        } else if (w.kind === 'beam' && bd < w.range * 0.92) {
          u.order = null;
        } else {
          u.order = { x: foe.x, y: foe.y };
        }
        continue;
      }

      const claimed = new Map();
      for (const o of UIDS) {
        const mate = units[o];
        if (o !== id && mate.f === u.f && mate.goal) claimed.set(mate.goal, (claimed.get(mate.goal) || 0) + 1);
      }

      let tgt = null;
      let ts = -Infinity;
      for (const a of AREAS) {
        if (a.type === 'honkyo') continue;
        if (state.owner[a.id] === u.f) continue;
        const d = dist(u.x, u.y, a.x, a.y);
        const cap = state.capture[a.id];
        let s = a.value * 150 - d * 0.5;
        if (cap && cap.f === u.f) s += 130;
        const own = state.owner[a.id];
        if (own && own !== u.f) s += UIDS.some((o) => units[o].f === own && !units[o].down && units[o].area === a.id) ? -120 : 30;
        // 味方と同じ場所ばかり狙わないように散らばる
        s -= 220 * (claimed.get(a.id) || 0);
        if (s > ts) { ts = s; tgt = a; }
      }
      u.goal = tgt ? tgt.id : null;
      u.order = tgt ? { x: tgt.x + (Math.random() * 24 - 12), y: tgt.y + (Math.random() * 24 - 12) } : null;
    }
  }

  /* ---------- battle：行列制の団体戦 ---------- */
  // 同じエリアに2勢力以上がそろうと戦闘になる。戦うのは1対1で、残りは行列に並ぶ。
  // 行列は「守り側（所有者）」と「それ以外の勢力（到着順）」の2つ。勝った人は自分の行列の最後に並び直す。
  //3番目以降の人だけが撤退・突進できる。
  const turfBuff = (fid, areaId) => (owner[areaId] === fid ? HOME_TURF_BUFF : 1);
  const MOVE_FROM = 2; // 行列の添字（0=戦う人, 1=次の人, 2以降=撤退・突進できる）

  const canJoin = (u) => !u.down && !inBattle(u.id) && state.t >= u.readyAt;

  function enlist(enc, u) {
    enc.line.push(u.id); // 到着順
    u.order = null;
    u.trip = null;
    u.moving = false;
  }

  // 守り側は所有者。所有者がその場にいなければ、いちばん早くから並んでいる勢力
  function chooseDefender(enc) {
    const has = (f) => enc.line.some((id) => units[id].f === f);
    const own = owner[enc.areaId];
    if (own && has(own)) enc.defender = own;
    else if (!has(enc.defender)) enc.defender = enc.line.length ? units[enc.line[0]].f : null;
  }

  const isDefender = (enc, id) => units[id].f === enc.defender;
  const queueOf = (enc, id) => enc.line.filter((o) => isDefender(enc, o) === isDefender(enc, id));

  function gatherFighters() {
    const byArea = new Map(); // エリアID -> 新しく戦える人
    for (const id of UIDS) {
      const u = units[id];
      if (!canJoin(u)) continue;
      const area = fightAreaOf(u);
      if (u.leftArea && area?.id !== u.leftArea) u.leftArea = null;
      if (!area || area.id === u.leftArea) continue;
      if (!byArea.has(area.id)) byArea.set(area.id, []);
      byArea.get(area.id).push(u);
    }
    for (const [areaId, list] of byArea) {
      let enc = encounters.find((e) => e.areaId === areaId);
      if (!enc) {
        if (list.every((u) => u.f === list[0].f)) continue;
        enc = { areaId, line: [], defender: null, duel: null };
        encounters.push(enc);
      }
      for (const u of list) enlist(enc, u);
      if (!enc.duel) chooseDefender(enc);
    }
  }

  function startDuel(enc) {
    chooseDefender(enc);
    const a = enc.line.find((id) => isDefender(enc, id));
    const b = enc.line.find((id) => !isDefender(enc, id));
    if (!a || !b) return false;
    const gap = Math.max(20, Math.min(F[units[a].f].weapon.range, F[units[b].f].weapon.range) - 2);
    const side = (id, x, cd) => ({ id, x, cd, slow: 0 });
    enc.duel = {
      t: 0, intro: 0, over: false, overAt: 0, winner: null,
      sides: [side(a, BATTLE_W / 2 - gap / 2, 0.3), side(b, BATTLE_W / 2 + gap / 2, 0.5)],
    };
    return true;
  }

  function removeFromLine(enc, id) {
    const i = enc.line.indexOf(id);
    if (i >= 0) enc.line.splice(i, 1);
  }

  function battleAttack(att, def, areaId) {
    const a = units[att.id];
    const d = units[def.id];
    const w = F[a.f].weapon;
    if (att.cd > 0 || Math.abs(att.x - def.x) > w.range) return;
    att.cd = w.cd;
    const dmg = w.dmg * (20 / (20 + F[d.f].def)) * turfBuff(a.f, areaId);
    d.hp -= dmg;
    if (w.slow) def.slow = 1.3;
    events.push({ e: 'attack', from: att.id, to: def.id, dmg: Math.max(1, Math.round(dmg)) });
  }

  function updateDuel(enc, dt) {
    const duel = enc.duel;
    duel.t += dt;
    if (duel.over) {
      if (duel.t - duel.overAt < 1.6) return;
      // 勝った人は行列の最後へ
      if (enc.line.includes(duel.winner)) {
        removeFromLine(enc, duel.winner);
        enc.line.push(duel.winner);
      }
      enc.duel = null;
      return;
    }
    duel.intro += dt;
    if (duel.intro < 0.6) return;
    const [a, b] = duel.sides;
    for (const s of duel.sides) {
      s.slow = Math.max(0, s.slow - dt);
      s.cd = Math.max(0, s.cd - dt);
    }
    battleAttack(a, b, enc.areaId);
    battleAttack(b, a, enc.areaId);
    if (duel.t > 9) for (const s of duel.sides) units[s.id].hp -= (2 + (duel.t - 9) * 4) * dt;
    const ua = units[a.id];
    const ub = units[b.id];
    if (ua.hp > 0 && ub.hp > 0) return;
    const winner = ua.hp >= ub.hp ? ua : ub;
    const loser = winner === ua ? ub : ua;
    for (const s of duel.sides) s.wonBuff = turfBuff(units[s.id].f, enc.areaId) > 1;
    duel.over = true;
    duel.overAt = duel.t;
    duel.winner = winner.id;
    winner.hp = Math.max(1, winner.hp);
    removeFromLine(enc, loser.id);
    downUnit(loser, winner.f);
    emit('down');
  }

  function updateEncounters(dt) {
    gatherFighters();
    for (const enc of [...encounters]) {
      if (enc.duel) updateDuel(enc, dt);
      // 戦う相手がいなくなったら解散
      if (!enc.duel && !startDuel(enc)) encounters = encounters.filter((e) => e !== enc);
    }
    // AIは体力が少なくなったら、行列の後ろから撤退する
    for (const id of UIDS) {
      const u = units[id];
      if (humans.has(id) || !canMove(id) || u.hp > u.maxHp * 0.35) continue;
      const [to] = orderAreas(id, 'retreat');
      if (to) leaveLine(id, 'retreat', to.id);
    }
  }

  function linePosition(id) {
    const enc = encounterOf(id);
    return enc ? queueOf(enc, id).indexOf(id) : -1;
  }

  const canMove = (id) => linePosition(id) >= MOVE_FROM;

  function leaveLine(id, kind, areaId) {
    const u = units[id];
    const area = AREA_BY_ID[areaId];
    const enc = encounterOf(id);
    removeFromLine(enc, id);
    u.leftArea = enc.areaId;
    startTrip(u, area);
    log(`${u.name}が${area.name}へ${kind === 'retreat' ? '撤退' : '突進'}`, u.f, kind === 'retreat' ? '' : 'capture', u.f);
  }

  function orderAreas(pid, kind) {
    const u = units[pid];
    const fid = u.f;
    return AREAS
      .filter((a) => {
        if (blocked(a.id, fid) || a.id === encounterOf(pid)?.areaId) return false;
        const own = owner[a.id];
        if (kind === 'retreat') return own === fid || (a.id === F[fid].home && !own);
        return a.type !== 'honkyo' && !!own && own !== fid;
      })
      .map((a) => {
        const own = owner[a.id];
        const meta = `${AREA_TYPES[a.type].name} ・ ${kind === 'retreat' ? (own ? '自陣' : '本拠地') : F[own].short}`;
        return { id: a.id, name: a.label, face: own, meta, d: Math.hypot(a.x - u.x, a.y - u.y) };
      })
      .sort((p, q) => p.d - q.d || p.name.localeCompare(q.name, 'ja'))
      .map(({ d, ...item }) => item);
  }

  /* ---------- world ---------- */
  function step(dt) {
    if (state.phase !== 'playing') return;
    state.t += dt;
    aiThink(dt);
    updateUnits(dt);
    updateEncounters(dt);
    updateCapture(dt);
    const v = controlledValue();
    for (const f of FIDS) state.scores[f] += v[f] * dt;
    if (state.t >= DURATION) {
      state.t = DURATION;
      state.phase = 'over';
      encounters = [];
    }
  }

  /* ---------- players ---------- */
  function join(fid) {
    if (!F[fid] || state.phase !== 'playing') return null;
    const id = UIDS.find((x) => units[x].f === fid && !humans.has(x));
    if (!id) return null;
    humans.set(id, { pick: '', watch: '', notice: null });
    units[id].trip = null;
    units[id].order = null;
    units[id].goal = null;
    units[id].keys = { dx: 0, dy: 0 };
    log(`${units[id].name}が参戦。${F[fid].weapon.name}で街を奪え。`, fid);
    return id;
  }

  function leave(id) {
    if (!humans.delete(id)) return;
    units[id].order = null;
    if (state.phase === 'playing') log(`${units[id].name}はAIが引き継いだ`, units[id].f);
  }

  // クライアントから来る操作はすべてここで検証する
  function command(id, m) {
    const h = humans.get(id);
    const u = units[id];
    if (!h || state.phase !== 'playing') return;
    if (m.type === 'move') {
      if (inBattle(id) || u.down || !Number.isFinite(m.x) || !Number.isFinite(m.y)) return;
      requestMove(id, clamp(m.x, 30, WORLD_W - 30), clamp(m.y, 30, WORLD_H - 30));
    } else if (m.type === 'keys') {
      u.keys = { dx: Math.sign(Number(m.dx) || 0), dy: Math.sign(Number(m.dy) || 0) };
    } else if (m.type === 'watch') {
      h.watch = encounters.some((e) => e.areaId === m.area) ? m.area : '';
      h.pick = '';
    } else if (m.type === 'orderOpen') {
      h.pick = canMove(id) && (m.kind === 'retreat' || m.kind === 'advance') ? m.kind : '';
    } else if (m.type === 'order') {
      const kind = h.pick;
      if (!kind || !canMove(id) || !orderAreas(id, kind).some((a) => a.id === m.area)) return;
      h.pick = '';
      leaveLine(id, kind, m.area);
    }
  }

  /* ---------- views ---------- */
  function areaInfo(pid) {
    const me = units[pid];
    const fid = me.f;
    if (!me.area) return null;
    const a = AREA_BY_ID[me.area];
    const own = owner[a.id] || null;
    const present = [...new Set(UIDS.filter((id) => !units[id].down && units[id].area === a.id).map((id) => units[id].f))];
    const contested = present.length > 1;
    const ownerThere = !!own && present.includes(own);
    const status = a.type === 'honkyo' ? '攻撃・奪取 不可' : contested ? '交戦中' : own === fid ? '自陣' : ownerThere ? '敵が在陣' : '無人なら進入で取得';
    let note;
    if (a.type === 'honkyo') note = '自陣の本拠地。攻撃されず、止まっていると回復する。';
    else if (contested) note = '複数の勢力が入っている。1勢力だけになれば、その勢力の所有になる。';
    else if (own === fid) note = '自陣。ここを離れて無人になると、敵に取られる。';
    else if (ownerThere) note = `${F[own].name}がこのエリアにいる。倒すまで取れない。`;
    else if (own) note = `${F[own].name}の所有だが、ここにはいない。他の勢力がいなければ進入で奪える。`;
    else note = '誰も所有していない。他の勢力がいなければ、入った勢力の所有になる。';
    return { id: a.id, owner: own, status, note };
  }

  function result(pid) {
    const fid = units[pid].f;
    const value = controlledValue();
    const rows = FIDS.map((f) => ({ id: f, score: Math.round(state.scores[f]), areas: controlledCount(f), value: value[f] }))
      .sort((a, b) => b.score - a.score || b.value - a.value || b.areas - a.areas);
    const [top, second] = rows;
    const draw = top.score === second.score && top.value === second.value;
    const rank = rows.findIndex((r) => r.id === fid) + 1;
    return {
      rows, draw, winner: draw ? null : top.id,
      title: draw ? '混沌の幕切れ' : `${F[top.id].name}の天下`,
      lead: draw ? `${F[top.id].name}と${F[second.id].name}が並んだ。渋谷は誰のものでもない。`
        : `あなた（${units[pid].name}）の勢力は ${rank} 位。スコア ${Math.round(state.scores[fid])}。`,
    };
  }

  function battleView(pid) {
    // 画面を開いている場所の戦闘を返す（自分がいなければ観戦）
    const h = humans.get(pid);
    const enc = encounters.find((e) => e.areaId === h.watch);
    if (!enc || !enc.duel) return null;
    const me = units[pid];
    const joined = enc.line.includes(pid);
    const leftDefends = joined ? isDefender(enc, pid) : true;
    const duel = enc.duel;
    // 自分の勢力が戦っていれば左側に表示する
    let [first, second] = duel.sides;
    if (isDefender(enc, second.id) === leftDefends) [first, second] = [second, first];
    const view = (s, x) => {
      const u = units[s.id];
      return { id: s.id, buff: s.wonBuff ?? turfBuff(u.f, enc.areaId) > 1, hp: Math.max(0, u.hp), maxHp: u.maxHp, x, slow: s.slow > 0 };
    };
    const fighting = duel.sides.map((s) => s.id);
    const entry = (id) => ({ id, f: units[id].f, hp: Math.ceil(Math.max(0, units[id].hp)), fighting: fighting.includes(id) });
    const lines = [leftDefends, !leftDefends].map((defending) => ({
      title: !defending ? '挑戦側（到着順）' : owner[enc.areaId] === enc.defender ? '守り側（所有者）' : '守り側（先着）',
      units: enc.line.filter((id) => isDefender(enc, id) === defending).map(entry),
    }));
    const movable = joined && canMove(pid);
    if (!movable) h.pick = '';
    let outcome = null;
    if (duel.over) {
      const w = units[duel.winner];
      outcome = {
        text: duel.winner === pid ? '撃破' : `${w.name}の勝ち`,
        sub: `${w.name}は行列の最後に並び直す`,
        show: duel.t - duel.overAt > 0.5, won: isDefender(enc, w.id) === leftDefends,
      };
    }
    return {
      area: AREA_BY_ID[enc.areaId].name, intro: duel.intro,
      self: view(first, Math.min(first.x, second.x)), foe: view(second, Math.max(first.x, second.x)),
      areaId: enc.areaId, lines, position: joined ? linePosition(pid) + 1 : 0, canMove: movable,
      orderKind: h.pick, orders: h.pick ? orderAreas(pid, h.pick) : null,
      outcome,
    };
  }

  // 目的地の表示名。エリアの外なら、いちばん近いエリアの「付近」
  function placeName(p) {
    const near = AREAS.reduce((a, b) => (dist(p.x, p.y, a.x, a.y) <= dist(p.x, p.y, b.x, b.y) ? a : b));
    return dist(p.x, p.y, near.x, near.y) <= near.r + PRESENCE_PAD ? near.name : `${near.name}付近`;
  }

  function snapshot(pid) {
    const me = units[pid];
    const turf = {};
    for (const f of FIDS) turf[f] = { na: 0, kyoten: 0 };
    for (const a of AREAS) if (owner[a.id] && a.type !== 'honkyo') turf[owner[a.id]][a.type] += 1;
    const tags = [];
    if (me.down) tags.push(`ダウン中 あと${Math.max(0, me.respawnAt - state.t).toFixed(1)}s`);
    if (state.t < me.slowUntil) tags.push('減速');
    if (inBattle(pid)) tags.push('戦闘中：地図の⚔を押すと戦闘画面');
    if (me.area === F[me.f].home && owner[me.area] === me.f) tags.push('本拠地で回復中');
    const turfHere = me.area && AREA_BY_ID[me.area].type !== 'honkyo' && owner[me.area] === me.f;
    if (turfHere) tags.push('地の利 攻撃+20%');
    if (me.area) tags.push(`現在地: ${AREA_BY_ID[me.area].name}`);
    // [x, y, 体力, 状態ビット(1=ダウン 2=移動中 4=減速 8=人が操作 16=位置は非公開)]
    const us = UIDS.map((id) => {
      const u = units[id];
      const flags = (u.down ? 1 : 0) | (u.moving ? 2 : 0) | (state.t < u.slowUntil ? 4 : 0) | (humans.has(id) ? 8 : 0);
      if (u.f !== me.f) return [0, 0, Math.ceil(u.hp), (flags & 9) | 16]; // 16=位置は非公開
      return [Math.round(u.x * 10) / 10, Math.round(u.y * 10) / 10, Math.ceil(u.hp), flags];
    });
    return {
      type: 'state', phase: state.phase, t: state.t, remain: DURATION - state.t, units: us,
      order: me.order && !me.down ? me.order : null,
      dest: me.order && !me.down ? placeName(me.order) : '',
      returning: !!me.trip?.returning,
      notice: humans.get(pid)?.notice || null,
      scores: state.scores, turf, tags, area: areaInfo(pid),
      capture: state.capture, owner, log: state.log.filter((l) => !l.only || l.only === me.f).slice(0, 8),
      battle: battleView(pid),
      battles: encounters.filter((e) => e.duel).map((e) => ({ area: e.areaId, count: e.line.length, mine: e.line.includes(pid) })),
      result: state.phase === 'over' ? result(pid) : null,
    };
  }

  return {
    step, join, leave, command, snapshot,
    drainEvents() { const out = events; events = []; return out; },
    get over() { return state.phase === 'over'; },
    get humanCount() { return humans.size; },
    get counts() { return Object.fromEntries(FIDS.map((f) => [f, [...humans.keys()].filter((id) => units[id].f === f).length])); },
  };
}

module.exports = { createGame };
