/* ShibuyaTres — クライアント（表示と操作のみ。ゲームの計算はサーバー） */
(() => {
  'use strict';

  /* ---------- dom ---------- */
  const $ = (s) => document.querySelector(s);
  const mapEl = $('#map');
  const baseEl = $('#base');
  const edgesEl = $('#edges');
  const landmarksEl = $('#landmarks');
  const nodesEl = $('#nodes');
  const unitsEl = $('#units');
  const fxEl = $('#fx');
  const moveMark = $('#moveMark');
  const mapScroll = $('.map-scroll');
  const timeNow = $('#timeNow');
  const scoreStrip = $('#scoreStrip');
  const selfCard = $('#selfCard');
  const foeList = $('#foeList');
  const areaCard = $('#areaCard');
  const turfList = $('#turfList');
  const logList = $('#logList');
  const startScreen = $('#startScreen');
  const resultScreen = $('#resultScreen');
  const helpScreen = $('#helpScreen');
  const factionGrid = $('#factionGrid');

  /* ---------- サーバーから受け取る定義 ---------- */
  let FACTIONS = [];
  let F = {};
  let FIDS = [];
  let UNITS = [];
  let UIDS = [];
  let UNIT_BY_ID = {};
  let teamSize = 3;
  let worldScale = 1; // 地図の広さはサーバーから受け取る
  let worldW = 1600;
  let worldH = 960;
  let AREA_TYPES = {};
  let AREAS = [];
  let AREA_BY_ID = {};
  let EDGES = [];

  /* ---------- state ---------- */
  let state = null;
  let battle = null;
  let chosen = 'street';
  let counts = {};
  let stepAt = 0;
  let watching = ''; // 戦闘画面を開いている場所
  let marksKey = '';
  let noticeSeen = 0;
  let lastTs = 0;
  let hudAt = 0;
  const keys = new Set();
  const unitRefs = {};
  const nodeRefs = {};
  const arcCache = {};
  const fxEls = [];
  const fxState = [];
  let fxCount = 0;
  const DEFAULT_ZOOM = 1.3; // 開始時の拡大率（大きいほど地図が大きく見える）
  let sentKeys = '0,0';
  let orderHtml = '';

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const factionOf = (unitId) => UNIT_BY_ID[unitId].f;
  const unitName = (unitId) => `${F[factionOf(unitId)].name}${UNIT_BY_ID[unitId].n}`;
  const isFull = (fid) => (counts[fid] || 0) >= teamSize;

  /* ---------- network ---------- */
  const room = new URLSearchParams(location.search).get('room') || 'lobby';
  let socket = null;
  const netStatus = document.querySelector('#netStatus');

  function send(msg) {
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
  }

  function connect() {
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    socket = new WebSocket(`${scheme}://${location.host}/ws?room=${encodeURIComponent(room)}`);
    socket.addEventListener('message', (e) => onMessage(JSON.parse(e.data)));
    socket.addEventListener('close', () => {
      // 切れたら開始画面に戻して、つなぎ直す
      if (state) backToStart();
      $('#startBtn').disabled = true;
      netStatus.textContent = 'サーバーに接続しています…';
      setTimeout(connect, 2000);
    });
  }

  function onMessage(m) {
    if (m.type === 'welcome') {
      FACTIONS = m.factions;
      F = Object.fromEntries(FACTIONS.map((f) => [f.id, f]));
      FIDS = FACTIONS.map((f) => f.id);
      UNITS = m.units;
      UIDS = UNITS.map((u) => u.id);
      UNIT_BY_ID = Object.fromEntries(UNITS.map((u) => [u.id, u]));
      teamSize = m.teamSize;
      worldScale = m.worldScale;
      worldW = 1600 * worldScale;
      worldH = 960 * worldScale;
      AREA_TYPES = m.areaTypes;
      AREAS = m.areas;
      AREA_BY_ID = Object.fromEntries(AREAS.map((a) => [a.id, a]));
      EDGES = m.edges;
      $('#startBtn').disabled = false;
      netStatus.textContent = `部屋: ${room}（URLに ?room=名前 を付けると別の部屋）`;
      for (const el of document.querySelectorAll('.app-version')) el.textContent = `Ver.${m.version} Rev.${m.revision}`;
      renderFactionCards();
    } else if (m.type === 'lobby') {
      counts = m.counts;
      if (isFull(chosen)) chosen = FIDS.find((id) => !isFull(id)) || chosen;
      renderFactionCards();
    } else if (m.type === 'refused') {
      netStatus.textContent = m.reason;
    } else if (m.type === 'joined') {
      startView(m.unit);
    } else if (m.type === 'state' && state) {
      applyState(m);
    }
  }

  function startView(playerId) {
    state = { playerId, phase: 'joining', camera: 'follow', zoom: DEFAULT_ZOOM, camX: worldW / 2, camY: worldH / 2, units: null, owner: {} };
    battle = null;
    watching = '';
    noticeSeen = 0;
    notice = { text: '', until: 0 };
    startScreen.hidden = true;
    resultScreen.hidden = true;
    helpScreen.hidden = true;
    hideBattle();
    keys.clear();
    sentKeys = '0,0';
  }

  function applyState(s) {
    const first = !state.units;
    const prevOwner = state.owner;
    const units = {};
    for (const [index, id] of UIDS.entries()) {
      const [x, y, hp, flags] = s.units[index];
      const next = { x, y, hp, maxHp: F[factionOf(id)].hp, down: !!(flags & 1), moving: !!(flags & 2), slow: !!(flags & 4), human: !!(flags & 8), hidden: !!(flags & 16) };
      const old = first ? next : state.units[id];
      // 位置は少しずつ追いかける。復活などの大きな移動はすぐ反映
      const jump = first || Math.hypot(next.x - old.x, next.y - old.y) > 120;
      units[id] = { ...next, face: jump ? 1 : (Math.abs(next.x - old.tx) > 0.5 ? Math.sign(next.x - old.tx) : old.face), x: jump ? next.x : old.x, y: jump ? next.y : old.y, tx: next.x, ty: next.y };
    }
    Object.assign(state, {
      phase: s.phase, t: s.t, remain: s.remain, units, order: s.order, scores: s.scores, turf: s.turf,
      tags: s.tags, dest: s.dest, returning: s.returning, battles: s.battles, area: s.area, capture: s.capture, owner: s.owner, log: s.log,
    });
    if (first) {
      buildMap();
      setCameraMode('follow');
      renderDynamic();
    } else {
      for (const a of AREAS) if (prevOwner[a.id] !== s.owner[a.id]) syncOwner(a.id);
    }
    drawBattleMarks();
    if (s.notice && s.notice.n !== noticeSeen) {
      noticeSeen = s.notice.n;
      showNotice(s.notice.text);
    }
    if (watching && !s.battles.some((b) => b.area === watching)) watching = '';
    applyBattle(watching && s.battle && s.battle.areaId === watching ? s.battle : null);
    for (const e of s.events || []) applyEvent(e);
    if (first || s.phase === 'over' || performance.now() - hudAt > 100) {
      hudAt = performance.now();
      renderHud();
    }
    if (s.result) showResult(s.result);
  }

  function applyEvent(e) {
    if (e.e === 'sfx') sfx(e.name);
    else if (e.e === 'claim') pulseClaim(e.id);
    else if (e.e === 'fx') spawnFx(e, F[e.from].color, F[e.from].weapon.kind);
    else if (e.e === 'attack' && battle && [battle.self.id, battle.foe.id].includes(e.from)
      && [battle.self.id, battle.foe.id].includes(e.to)) playAttack(e);
  }

  function spawnFx(target, color, kind) {
    if (!fxEls.length) return;
    const i = fxCount++ % fxEls.length;
    const el = fxEls[i];
    el.setAttribute('cx', target.x.toFixed(1));
    el.setAttribute('cy', target.y.toFixed(1));
    el.setAttribute('fill', color);
    fxState[i] = { until: performance.now() + 160, r0: kind === 'aoe' ? 20 : 8, r1: kind === 'aoe' ? 40 : 22 };
  }

  /* ---------- sound ---------- */
  const audio = { ctx: null, on: true, last: 0 };

  function ensureAudio() {
    if (!audio.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audio.ctx = new AC();
    }
    if (audio.ctx && audio.ctx.state === 'suspended') audio.ctx.resume();
    return audio.ctx;
  }

  function tone(freq, dur, type = 'sine', gain = 0.05, delay = 0) {
    const ctx = audio.ctx;
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  function sfx(kind) {
    if (!audio.on || !audio.ctx) return;
    if (audio.ctx.state === 'suspended') audio.ctx.resume();
    if (kind === 'hit') {
      const now = performance.now();
      if (now - audio.last < 90) return;
      audio.last = now;
      tone(320, 0.05, 'square', 0.025);
    } else if (kind === 'capture') {
      tone(620, 0.12, 'triangle', 0.05);
      tone(930, 0.16, 'triangle', 0.04, 0.08);
    } else if (kind === 'down') {
      tone(180, 0.26, 'sawtooth', 0.05);
    } else if (kind === 'click') {
      tone(420, 0.05, 'sine', 0.035);
    } else if (kind === 'win') {
      tone(523, 0.16, 'triangle', 0.06);
      tone(659, 0.16, 'triangle', 0.06, 0.13);
      tone(784, 0.28, 'triangle', 0.06, 0.26);
    } else if (kind === 'lose') {
      tone(300, 0.22, 'sine', 0.05);
      tone(220, 0.34, 'sine', 0.05, 0.15);
    }
  }

  /* ---------- basemap: stylised Shibuya ---------- */
  function buildBasemap() {
    if (!baseEl) return;
    const roads = [
      { c: 'bm-road', d: 'M 400 690 L 600 635 L 760 592 L 900 558 L 1080 512 L 1250 462' },
      { c: 'bm-road', d: 'M 936 150 L 923 330 L 908 520 L 894 700 L 882 820' },
      { c: 'bm-road', d: 'M 450 360 L 620 338 L 780 332 L 945 338 L 1140 312' },
      { c: 'bm-road', d: 'M 715 392 L 650 348 L 588 306' },
      { c: 'bm-road', d: 'M 800 560 L 865 612 L 930 690 L 1000 790' },
    ];
    const minor = [
      'M 690 430 L 790 430 L 880 440',
      'M 640 520 L 760 525 L 870 530 L 960 540',
      'M 660 575 L 760 565 L 860 575 L 950 600',
      'M 700 300 L 720 420 L 710 520 L 700 620',
      'M 980 300 L 1000 420 L 1010 520',
      'M 560 620 L 640 600 L 700 600',
      'M 760 570 L 790 660 L 810 720',
      'M 850 230 L 900 280 L 930 360',
    ];
    const rail = 'M 872 190 L 864 330 L 852 470 L 844 600 L 840 780';
    const parks = [
      '615,185 715,172 772,238 752,292 655,300 592,245',
      '878,198 985,192 1022,286 958,336 880,300',
      '808,486 858,478 878,520 846,548 802,530',
    ];
    let h = '';
    h += `<defs>
      <radialGradient id="bm-city-glow" cx="50%" cy="50%" r="50%">
        <stop offset="0" stop-color="#193550" stop-opacity="0.82"></stop>
        <stop offset="0.48" stop-color="#102034" stop-opacity="0.36"></stop>
        <stop offset="1" stop-color="#06070d" stop-opacity="0"></stop>
      </radialGradient>
      <linearGradient id="bm-river-grad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#2879b5" stop-opacity="0.1"></stop>
        <stop offset="0.46" stop-color="#6ce6ff" stop-opacity="0.62"></stop>
        <stop offset="1" stop-color="#2573a5" stop-opacity="0.12"></stop>
      </linearGradient>
      <pattern id="bm-grid" width="44" height="44" patternUnits="userSpaceOnUse" patternTransform="rotate(16)">
        <path d="M 44 0 L 0 0 0 44" fill="none" stroke="#9bc8ff" stroke-opacity="0.05" stroke-width="1"></path>
      </pattern>
      <linearGradient id="bm-sky" x1="0" y1="0" x2="0.6" y2="1">
        <stop offset="0" stop-color="#0b1e2f"></stop>
        <stop offset="0.56" stop-color="#08121e"></stop>
        <stop offset="1" stop-color="#06070d"></stop>
      </linearGradient>
      <pattern id="bm-street-grid" width="58" height="42" patternUnits="userSpaceOnUse" patternTransform="rotate(16)">
        <rect x="4" y="4" width="44" height="30" rx="2.5" fill="#1c3855" fill-opacity="0.72" stroke="#7db9e8" stroke-opacity="0.2" stroke-width="0.8"></rect>
        <rect x="8" y="8" width="12" height="4" rx="1" fill="#bfe8ff" fill-opacity="0.12"></rect>
        <rect x="30" y="24" width="9" height="3" rx="1" fill="#ffcf8a" fill-opacity="0.1"></rect>
      </pattern>
      <clipPath id="bm-core-clip">
        <path d="M 425 315 L 760 255 L 1040 292 L 1218 448 L 1142 716 L 858 824 L 542 748 L 420 580 Z"></path>
      </clipPath>
    </defs>`;
    h += `<rect x="0" y="0" width="1600" height="960" fill="url(#bm-sky)"></rect>`;
    h += `<rect x="0" y="0" width="1600" height="960" fill="url(#bm-street-grid)" opacity="0.11"></rect>`;
    h += `<rect x="0" y="0" width="1600" height="960" fill="url(#bm-street-grid)" opacity="0.58" clip-path="url(#bm-core-clip)"></rect>`;
    h += `<rect x="0" y="0" width="1600" height="960" fill="url(#bm-grid)"></rect>`;
    h += `<ellipse class="bm-city-glow" cx="790" cy="515" rx="545" ry="405" fill="url(#bm-city-glow)"></ellipse>`;

    h += parks.map((pts) => `<polygon class="bm-park" points="${pts}"></polygon>`).join('');
    const river = 'M 690 566 C 760 602 822 620 884 656 C 946 692 1006 728 1092 764';
    h += `<path class="bm-river-glow" d="${river}"></path>`;
    h += `<path class="bm-river" d="${river}"></path>`;
    h += `<path class="bm-river-shimmer" d="${river}"></path>`;
    h += `<path class="bm-rail-bed" d="${rail}"></path>`;
    h += `<path class="bm-rail" d="${rail}"></path><path class="bm-rail bm-rail--thin" d="${rail}" transform="translate(10 0)"></path>`;

    for (const r of roads) {
      h += `<path class="bm-road-case" d="${r.d}"></path>`;
      h += `<path class="${r.c}" d="${r.d}"></path>`;
      h += `<path class="bm-road-line" d="${r.d}"></path>`;
      h += `<path class="bm-road-lights" d="${r.d}"></path>`;
    }
    for (const d of minor) {
      h += `<path class="bm-minor-case" d="${d}"></path>`;
      h += `<path class="bm-minor" d="${d}"></path>`;
    }

    h += `<g class="bm-station-complex">
      <rect class="bm-station" x="792" y="496" width="96" height="70" rx="9"></rect>
      <rect class="bm-station-deck" x="801" y="505" width="78" height="19" rx="4"></rect>
      ${[806, 820, 834, 848, 862].map((x) => `<rect class="bm-station-window" x="${x}" y="509" width="8" height="10" rx="1"></rect>`).join('')}
      <path class="bm-station-roof" d="M 786 505 Q 840 486 896 505"></path>
      <text class="bm-label bm-label--station" x="840" y="545">渋谷駅</text>
      <circle class="bm-station-pin" cx="840" cy="552" r="2.4"></circle>
    </g>`;
    h += `<g class="bm-train" transform="translate(848 612)">
      <rect class="bm-train-body" x="-9" y="0" width="18" height="76" rx="6"></rect>
      ${[7, 23, 39, 55].map((y) => `<rect class="bm-train-window" x="-5" y="${y}" width="10" height="8" rx="2"></rect>`).join('')}
      <circle class="bm-train-light" cx="0" cy="72" r="2.4"></circle>
    </g>`;
    h += `<text class="bm-label" x="470" y="352">井の頭通り</text>`;
    h += `<text class="bm-label" x="946" y="360" transform="rotate(90 946 360)">明治通り</text>`;
    h += `<text class="bm-label" x="500" y="668">国道246</text>`;
    h += `<text class="bm-label" x="672" y="205">代々木公園</text>`;
    h += `<text class="bm-label" x="884" y="260">明治神宮</text>`;
    h += `<text class="bm-label" x="948" y="706">渋谷川</text>`;
    h += `<text class="bm-coord" x="1468" y="916" text-anchor="end">35.6580 N / 139.7016 E</text>`;
    baseEl.innerHTML = `<g transform="scale(${worldScale})">${h}</g>`;
  }

  function buildLandmarks() {
    const at = (id, cls, content, ox = 0, oy = 0, scale = 1.08, color = '#9fc7ff') => {
      const a = AREA_BY_ID[id];
      if (!a) return '';
      return `<g class="lm ${cls}" style="--a:${color}" transform="translate(${(a.x + ox).toFixed(1)} ${(a.y + oy).toFixed(1)}) scale(${scale})"><ellipse class="lm-aura" cx="0" cy="0" rx="35" ry="25"></ellipse>${content}</g>`;
    };

    const windows = (xs, y, w, hh, gap = 0) => xs.map((x) => `<rect class="lm-window-lit" x="${x}" y="${y + gap}" width="${w}" height="${hh}" rx="1"></rect>`).join('');
    const spark = (x, y, r = 2.2) => `<circle class="lm-spark" cx="${x}" cy="${y}" r="${r}"></circle>`;

    return [
      at('scramble', 'lm--scramble', `
        <g transform="rotate(-14)">
          <ellipse class="lm-ground" cx="0" cy="0" rx="54" ry="34"></ellipse>
          <g class="lm-zebra">
            ${[-38, -28, -18, -8, 2, 12, 22, 32].map((x) => `<line x1="${x}" y1="-27" x2="${x + 7}" y2="27"></line>`).join('')}
            ${[-20, -10, 0, 10, 20].map((y) => `<line x1="-46" y1="${y}" x2="46" y2="${y - 3}"></line>`).join('')}
          </g>
          <path class="lm-flow" d="M -48 0 H 48 M 0 -30 V 30"></path>
          <path class="lm-beam" d="M 0 0 L -78 -40 M 0 0 L 80 -34 M 0 0 L 66 46 M 0 0 L -68 46"></path>
          <circle class="lm-beacon-ring" r="13"></circle>
          <circle class="lm-beacon" r="4.5"></circle>
          ${spark(-45, -24, 1.7)}${spark(54, -18, 1.4)}${spark(-38, 30, 1.2)}
        </g>`, 0, 0, 1.22, '#78e6ff'),

      at('hachiko', 'lm--hachiko', `
        <circle class="lm-plaza" cx="0" cy="0" r="24"></circle>
        <circle class="lm-plaza-ring" cx="0" cy="0" r="29"></circle>
        <g class="lm-statue" transform="translate(-16 -58) scale(1.28)">
          <rect class="lm-plinth" x="0" y="30" width="30" height="7" rx="1.5"></rect>
          <path class="lm-dog" d="M 7 30 L 8 22 Q 6 17 11 14 L 12 7 Q 14 4 16 7 L 17 14 Q 23 17 23 23 L 22 30 L 17 30 L 16 23 L 11 23 L 10 30 Z"></path>
          <path class="lm-dog" d="M 8 21 Q 2 18 3 12 Q 8 14 9 18"></path>
          <path class="lm-dog" d="M 17 14 Q 20 12 23 16"></path>
          <circle class="lm-dog-eye" cx="16" cy="8" r="1.5"></circle>
        </g>
        <path class="lm-spot" d="M -18 20 L -4 8 M 16 18 L 4 7"></path>
        ${spark(27, -23, 1.5)}${spark(-25, -20, 1.2)}`, 0, 0, 1.16, '#e6b375'),

      at('shibuya109', 'lm--109', `
        <g transform="translate(-15 -84)">
          <rect class="lm-tower-glow" x="-6" y="-4" width="42" height="92" rx="7"></rect>
          <path class="lm-tower" d="M 2 0 H 28 L 30 86 H 0 Z"></path>
          <path class="lm-tower-glass" d="M 5 6 H 25 L 26 82 H 4 Z"></path>
          <line class="lm-strip" x1="5" y1="8" x2="4" y2="82"></line>
          <line class="lm-strip" x1="25" y1="8" x2="26" y2="82"></line>
          <rect class="lm-sign" x="3" y="10" width="24" height="15" rx="3"></rect>
          <text class="lm-sign-text lm-sign-text--109" x="15" y="21">109</text>
          <rect class="lm-band" x="1" y="33" width="28" height="2.6"></rect>
          <rect class="lm-band" x="1" y="60" width="28" height="2.6"></rect>
          ${windows([7, 14, 21], 40, 3, 4)}
          ${windows([7, 14, 21], 50, 3, 4)}
          ${windows([7, 14, 21], 66, 3, 4)}
          <path class="lm-antenna" d="M 15 -2 V -12"></path>
          <circle class="lm-spark" cx="15" cy="-14" r="2.3"></circle>
        </g>`, 0, 0, 1.08, '#ff62b0'),

      at('hikarie', 'lm--hikarie', `
        <g transform="translate(-14 -96)">
          <path class="lm-tower-glow" d="M -4 8 L 32 -4 L 34 94 L -2 94 Z"></path>
          <path class="lm-tower" d="M 0 10 L 24 0 L 24 92 L 0 92 Z"></path>
          <path class="lm-tower-glass" d="M 4 14 L 20 7 L 20 88 L 4 88 Z"></path>
          ${[25, 39, 53, 67, 80].map((y) => `<line class="lm-window" x1="4" y1="${y}" x2="20" y2="${y - 2}"></line>`).join('')}
          <path class="lm-edge" d="M 24 4 L 24 92"></path>
          <rect class="lm-sign" x="20" y="38" width="13" height="4" rx="1"></rect>
          <path class="lm-antenna" d="M 12 10 L 12 -8"></path>
          <circle class="lm-spark" cx="12" cy="-10" r="2"></circle>
        </g>`, 0, 0, 1.08, '#66dcff'),

      at('miyashita', 'lm--miyashita', `
        <g transform="translate(-43 -12)">
          <path class="lm-deck" d="M 0 13 Q 43 -3 86 13 L 86 27 Q 43 11 0 27 Z"></path>
          <path class="lm-deck-edge" d="M 0 13 Q 43 -3 86 13"></path>
          <path class="lm-ramp" d="M 10 22 Q 24 8 38 21 T 66 21"></path>
          ${[[8, 8, 8], [30, -2, 9], [58, 2, 8], [78, 8, 7]].map(([x, y, r]) => `<line class="lm-trunk" x1="${x}" y1="20" x2="${x}" y2="${y + 7}"></line><circle class="lm-tree" cx="${x}" cy="${y}" r="${r}"></circle>`).join('')}
          <text class="lm-brand" x="44" y="43">MIYASHITA</text>
        </g>`, 0, 0, 1.14, '#75e6ad'),

      at('yoyogi_park', 'lm--yoyogi', `
        <g transform="translate(0 -8)">
          ${[[-27, -4, 10], [-5, -15, 13], [20, -6, 9], [39, 2, 7]].map(([x, y, r]) => `<line class="lm-trunk" x1="${x}" y1="${y + 12}" x2="${x}" y2="${y + 22}"></line><circle class="lm-tree" cx="${x}" cy="${y}" r="${r}"></circle>`).join('')}
          <path class="lm-forest-line" d="M -42 25 Q -10 14 22 24 T 58 22"></path>
          ${spark(-15, -25, 1.2)}${spark(33, -14, 1.1)}
        </g>`, 0, 0, 1.14, '#7be3a0'),

      at('stream', 'lm--stream', `
        <g transform="translate(-40 -8)">
          <path class="lm-water" d="M -8 30 C 10 23 24 36 42 29 S 72 23 88 30"></path>
          <rect class="lm-tower-glow" x="-3" y="-20" width="68" height="34" rx="7"></rect>
          <path class="lm-tower" d="M 0 -14 H 60 V 15 H 0 Z"></path>
          <path class="lm-tower-glass" d="M 4 -10 H 56 V 9 H 4 Z"></path>
          ${[10, 19, 28, 37, 46, 55].map((x) => `<line class="lm-window" x1="${x}" y1="-8" x2="${x}" y2="7"></line>`).join('')}
          <rect class="lm-sign" x="26" y="-1" width="34" height="6" rx="1.5"></rect>
          <text class="lm-sign-text" x="43" y="4">STREAM</text>
          <path class="lm-edge" d="M 0 15 H 60"></path>
          ${spark(69, -8, 1.5)}
        </g>`, 0, 0, 1.1, '#63dbff'),

      at('parco', 'lm--parco', `
        <g transform="translate(-15 -48)">
          <rect class="lm-tower-glow" x="-4" y="-3" width="38" height="54" rx="5"></rect>
          <rect class="lm-tower" x="0" y="0" width="30" height="48" rx="2"></rect>
          <rect class="lm-tower-glass" x="4" y="5" width="22" height="15" rx="1"></rect>
          <rect class="lm-sign" x="4" y="25" width="22" height="8" rx="1"></rect>
          <text class="lm-sign-text" x="15" y="32">PARCO</text>
          <rect class="lm-band" x="2" y="39" width="26" height="2.4"></rect>
          <path class="lm-edge" d="M 3 43 H 27"></path>
        </g>`, 0, 0, 1.06, '#ff8b4d'),

      at('shibuya_st', 'lm--station', `
        <g transform="translate(-48 -26)">
          <path class="lm-station-roof" d="M -9 5 Q 46 -15 103 5"></path>
          <rect class="lm-station-body" x="0" y="5" width="94" height="22" rx="5"></rect>
          ${windows([8, 21, 34, 47, 60, 73, 84], 10, 7, 9)}
          <rect class="lm-train-body" x="8" y="12" width="78" height="9" rx="4"></rect>
          ${[14, 26, 38, 50, 62, 74].map((x) => `<rect class="lm-train-window" x="${x}" y="14" width="6" height="4" rx="1"></rect>`).join('')}
          <path class="lm-rail-line" d="M -8 34 H 102"></path>
          <text class="lm-sign-text" x="47" y="24">SHIBUYA STA.</text>
          <g transform="translate(76 -50)">
            <rect class="lm-tower-glow" x="-5" y="-4" width="26" height="57" rx="4"></rect>
            <rect class="lm-tower" x="0" y="0" width="16" height="50" rx="2"></rect>
            <rect class="lm-tower-glass" x="3" y="4" width="10" height="34" rx="1"></rect>
            <rect class="lm-sign" x="-2" y="39" width="20" height="6" rx="1"></rect>
            <text class="lm-sign-text" x="8" y="44">SKY</text>
            <path class="lm-antenna" d="M 8 0 V -12"></path>
            <circle class="lm-spark" cx="8" cy="-14" r="2"></circle>
          </g>
        </g>`, 0, 0, 1.04, '#ffd36f'),

      at('center', 'lm--center', `
        <g transform="translate(0 -43)">
          <path class="lm-gate" d="M -35 34 V 10 Q -35 -18 0 -18 Q 35 -18 35 10 V 34"></path>
          <path class="lm-gate-inner" d="M -27 34 V 11 Q -27 -10 0 -10 Q 27 -10 27 11 V 34"></path>
          <rect class="lm-gate-sign" x="-30" y="-7" width="60" height="13" rx="2"></rect>
          <text class="lm-sign-text lm-sign-text--gate" x="0" y="3">センター街</text>
          <circle class="lm-lantern" cx="-35" cy="9" r="3.2"></circle>
          <circle class="lm-lantern" cx="35" cy="9" r="3.2"></circle>
          ${spark(-35, 9, 1.2)}${spark(35, 9, 1.2)}
        </g>`, 0, 0, 1.02, '#ff9b58'),

      at('meiji', 'lm--meiji', `
        <g transform="translate(0 -30)">
          <path class="lm-torii" d="M -45 -2 Q 0 -13 45 -2"></path>
          <path class="lm-torii" d="M -36 7 H 36"></path>
          <path class="lm-torii" d="M -27 7 V 32 M 27 7 V 32"></path>
          <path class="lm-torii" d="M 0 -3 V 6"></path>
          <path class="lm-torii lm-torii--faint" d="M -52 36 H 52 M -42 42 H 42"></path>
          <circle class="lm-lantern" cx="-30" cy="23" r="2.6"></circle>
          <circle class="lm-lantern" cx="30" cy="23" r="2.6"></circle>
        </g>`, 0, 0, 1.16, '#e7c78e'),
    ].join('');
  }

  /* ---------- render: static map ---------- */
  function buildMap() {
    buildBasemap();
    let eh = '';
    for (const [from, to] of EDGES) {
      const a = AREA_BY_ID[from];
      const b = AREA_BY_ID[to];
      const at = `x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"`;
      eh += `<g class="route-link">${['edge-bed', 'edge-halo', 'edge', 'edge-flow'].map((c) => `<line class="${c}" ${at}></line>`).join('')}</g>`;
    }
    edgesEl.innerHTML = eh;
    if (landmarksEl) landmarksEl.innerHTML = buildLandmarks();

    let nh = '';
    for (const a of AREAS) {
      const r = a.r;
      nh += `<g class="node is-${a.type}" data-id="${a.id}" transform="translate(${a.x.toFixed(1)} ${a.y.toFixed(1)})">`;
      nh += `<circle class="owner-glow" r="${r + 9}"></circle>`;
      nh += `<circle class="owner-frame" r="${r + 6}" pathLength="100"></circle>`;
      nh += `<circle class="cap-arc" r="${r + 6}" pathLength="100" stroke-dasharray="0 100" opacity="0"></circle>`;
      nh += `<circle class="core" r="${r - 5}" fill="#0c0e18"></circle>`;
      if (a.type !== 'na') nh += `<text class="val" y="1">${a.value}</text>`;
      nh += `<circle class="owner-tick" r="${r + 3}" stroke="transparent"></circle>`;
      nh += `<text class="name" y="${r + 19}">${a.label || a.name}</text>`;
      nh += `</g>`;
    }
    nodesEl.innerHTML = nh;

    nodesEl.querySelectorAll('.node').forEach((g) => {
      const id = g.getAttribute('data-id');
      nodeRefs[id] = {
        g,
        core: g.querySelector('.core'),
        arc: g.querySelector('.cap-arc'),
        tick: g.querySelector('.owner-tick'),
        frame: g.querySelector('.owner-frame'),
        glow: g.querySelector('.owner-glow'),
        claimTimer: 0,
      };
      g.insertAdjacentHTML('beforeend', `<title>${AREA_BY_ID[id].name}</title>`);
    });
    Object.keys(arcCache).forEach((k) => delete arcCache[k]);

    fxEl.innerHTML = Array.from({ length: 12 }, () => '<circle class="fx" r="0" opacity="0"></circle>').join('');
    fxEls.length = 0;
    fxState.length = 0;
    fxEl.querySelectorAll('.fx').forEach((el) => {
      fxEls.push(el);
      fxState.push(null);
    });

    const drawOrder = UIDS.filter((id) => id !== state.playerId).concat([state.playerId]);
    // 自分のキャラ：腰が原点。脚と腕は2つの関節で曲がる
    const limb = (cls, x, y, a, b, end = '') => `<g class="${cls} upper">
        <path d="M ${x} ${y} v ${a}"></path>
        <g class="lower"><path d="M ${x} ${y + a} v ${b}"></path>${end}</g>
      </g>`;
    const shoe = (x) => `<path class="w-shoe" d="M ${x - 1} 16 h 7"></path>`;
    const fist = (x) => `<circle class="w-fist" cx="${x}" cy="4" r="3"></circle>`;
    const gear = {
      street: '<path class="w-pipe" d="M -3 1 L 16 -9"></path>',
      tech: '',
      culture: '<rect class="w-can" x="-2" y="-3" width="6" height="10" rx="2"></rect><circle class="w-mist" cx="10" cy="-3" r="2.4"></circle><circle class="w-mist w-mist-2" cx="15" cy="-6" r="1.8"></circle>',
    };
    // 上下に歩くときの姿（back=true で背中側）。少し斜めを向き、奥の手足は暗くする
    const bootLimb = (cls) => `<g class="upper ${cls}"><path></path><path class="w-shoe"></path></g>`;
    const armLimb = (cls, extra = '') => `<g class="upper ${cls}"><path></path><circle class="w-fist" r="3"></circle>${extra}</g>`;
    const facing = (fid, back) => `<g class="${back ? 'v-back' : 'v-front'}" display="none">
        ${bootLimb('f-leg-far w-far')}
        <g class="f-far">${armLimb('f-arm-far w-far')}</g>
        ${bootLimb('f-leg-near')}
        <g class="f-body">
          <path class="w-jacket" d="M -11 -14 Q -3 -18 7 -15 L 5 1 L -6 2 Z"></path>
          <path class="w-side" d="M 7 -15 L 10 -12 L 7 0 L 5 1 Z"></path>
          ${back
            ? '<path class="w-hood" d="M -7 -15 Q 0 -9 6 -15"></path><circle class="w-emblem" cx="-1" cy="-6" r="3"></circle>'
            : '<path class="w-stripe" d="M 2 -15 L 0 1"></path><path class="w-stripe" d="M -9 -12 L -5 -4"></path>'}
          <circle class="w-head" cx="${back ? 0 : 2}" cy="-20" r="5.5"></circle>
          ${back
            ? '<path class="w-cap" d="M -6 -21 q 0 -8 6 -8 q 6 0 6 8 z"></path>'
            : '<path class="w-cap" d="M -4 -21 q 5 -10 12 -1 l 4 2 l -9 -1 z"></path><path class="w-visor" d="M 1 -19 h 6.5"></path>'}
        </g>
        <g class="f-near">${armLimb('f-arm-near', `<g class="f-gear">${gear[fid]}</g>`)}</g>
      </g>`;
    const walkerFor = (fid) => `<ellipse class="w-ground" cy="0" rx="22" ry="7"></ellipse>
      <g class="walker">
        <g class="v-side">
        <g class="w-wind"><path d="M -14 -14 h -13"></path><path d="M -16 -3 h -18"></path><path d="M -13 8 h -12"></path></g>
        <g class="w-body">
          ${limb('leg leg-b w-far', -2, 0, 8, 8, shoe(-2))}
          ${limb('arm arm-b w-far', -3, -12, 8, 8, fist(-3))}
          <path class="w-scarf" d="M 0 -14 q -9 -1 -17 3 q 8 0 15 2 z"></path>
          <path class="w-jacket" d="M -7 -15 L 8 -15 L 5 1 L -4 1 Z"></path>
          <path class="w-stripe" d="M 2 -13 L 1 0"></path>
          <circle class="w-head" cx="2" cy="-20" r="5.5"></circle>
          <path class="w-cap" d="M -4 -21 q 6 -9 12 -1 l 5 1 h -17 z"></path>
          <path class="w-visor" d="M 2 -19.5 h 6"></path>
          ${limb('leg leg-a', 2, 0, 8, 8, shoe(2))}
          ${limb('arm arm-a', 3, -12, 8, 8, `${fist(3)}<g transform="translate(3 4)">${gear[fid]}</g>`)}
        </g>
        </g>
        ${facing(fid, false)}
        ${facing(fid, true)}
        ${fid === 'tech' ? '<g class="w-drone"><path d="M -23 -27 h 12"></path><circle cx="-17" cy="-24" r="3.5"></circle></g>' : ''}
      </g>`;
    unitsEl.innerHTML = drawOrder.map((id) => {
      const f = F[factionOf(id)];
      const me = id === state.playerId;
      if (!me) {
        return `<g class="unit is-mini" data-u="${id}"><circle class="u-body" r="7" fill="${f.color}"></circle></g>`;
      }
      return `<g class="unit" data-u="${id}" style="--fc:${f.color}">
      <circle class="u-halo" r="23"></circle>
      <circle class="u-body" r="14" fill="${f.color}"></circle>
      <circle class="u-ring" r="14" fill="none"></circle>
      ${me ? walkerFor(f.id) : ''}
      <rect class="u-hp-bg" x="-19" y="-35" width="38" height="5" rx="2.5"></rect>
      <rect class="u-hp" x="-19" y="-35" width="38" height="5" rx="2.5" fill="${f.color}"></rect>
      <text class="u-tag" y="30">YOU</text>
      <g class="u-dest" display="none"><rect y="-12" height="24" rx="12"></rect><text y="4.5"></text></g>
    </g>`;
    }).join('');
    UIDS.forEach((id) => { unitRefs[id] = unitsEl.querySelector(`.unit[data-u="${id}"]`); });

    for (const a of AREAS) syncOwner(a.id);
  }

  function pulseClaim(areaId) {
    const ref = nodeRefs[areaId];
    if (!ref) return;
    ref.g.classList.remove('is-claiming');
    ref.g.getBoundingClientRect();
    ref.g.classList.add('is-claiming');
    clearTimeout(ref.claimTimer);
    ref.claimTimer = setTimeout(() => ref.g.classList.remove('is-claiming'), 720);
  }

  function syncOwner(areaId) {
    const ref = nodeRefs[areaId];
    if (!ref) return;
    const owner = state.owner[areaId];
    const color = owner ? F[owner].color : 'transparent';
    ref.g.style.setProperty('--owner-color', color);
    ref.tick.setAttribute('stroke', color);
    ref.core.setAttribute('fill', owner ? color : '#0c0e18');
    ref.core.setAttribute('fill-opacity', owner ? '0.2' : '1');
    ref.g.classList.toggle('is-owned', !!owner);
    if (owner) ref.g.setAttribute('data-owner', owner);
    else ref.g.removeAttribute('data-owner');
  }

  function renderArcs() {
    for (const a of AREAS) {
      const cap = state.capture[a.id];
      const key = cap ? `${cap.f}:${Math.round(cap.p * 100)}` : '';
      if (arcCache[a.id] === key) continue;
      arcCache[a.id] = key;
      const ref = nodeRefs[a.id];
      if (!ref) continue;
      if (!cap) {
        ref.arc.setAttribute('stroke-dasharray', '0 100');
        ref.arc.setAttribute('opacity', '0');
      } else {
        ref.arc.setAttribute('stroke', F[cap.f].color);
        ref.arc.setAttribute('stroke-dasharray', `${(cap.p * 100).toFixed(1)} 100`);
        ref.arc.setAttribute('opacity', '0.9');
      }
    }
  }

  /* ---------- render: units & camera ---------- */
  // 歩く手足は CSS に頼らず、毎フレーム指定する（端末の設定やブラウザの違いに左右されない）
  // 足の運びは実際に進んだ距離に合わせるので、足が滑って見えない
  const STRIDE = 22; // 左右1歩ずつで進む距離
  let walkPhase = 0;
  let walkLast = null;
  let heading = { x: 1, y: 0 };
  let view = 'side';
  let facingSign = 1;
  let movedSeenAt = -1e9;

  // [周期内の位置, 角度] を直線でつなぐ
  function keyframe(t, points) {
    const x = ((t % 1) + 1) % 1;
    for (let i = 1; i < points.length; i += 1) {
      const [t0, a0] = points[i - 1];
      const [t1, a1] = points[i];
      if (x <= t1) return a0 + ((a1 - a0) * (x - t0)) / (t1 - t0);
    }
    return points[points.length - 1][1];
  }

  function poseSide(g, walking) {
    const side = g.querySelector('.v-side');
    const set = (sel, angle, x, y) => side.querySelector(sel).setAttribute('transform', `rotate(${angle.toFixed(1)} ${x} ${y})`);
    for (const [name, offset, hip, shoulder, rest] of [['a', 0, 2, 3, [-14, -18]], ['b', 0.5, -2, -3, [16, 20]]]) {
      const t = walkPhase + offset;
      const thigh = walking ? keyframe(t, [[0, -42], [0.5, 34], [0.75, -12], [1, -42]]) : rest[0];
      const knee = walking ? keyframe(t, [[0, 6], [0.25, 16], [0.5, 14], [0.75, 80], [1, 6]]) : 8;
      const arm = walking ? keyframe(t + 0.5, [[0, -55], [0.5, 52], [1, -55]]) : rest[1];
      set(`.leg-${name}.upper`, thigh, hip, 0);
      set(`.leg-${name} .lower`, knee, hip, 8);
      set(`.arm-${name}.upper`, arm, shoulder, -12);
      set(`.arm-${name} .lower`, -35, shoulder, -4);
    }
    const bob = walking ? -2.5 * Math.abs(Math.sin(walkPhase * Math.PI * 2)) + 1.5 : 0;
    side.querySelector('.w-body').setAttribute('transform', `translate(0 ${bob.toFixed(2)}) rotate(${walking ? 5 : 0})`);
  }

  // 正面・背中の斜め歩き。前に出す足は持ち上げて踏み込み、体は軸足に乗って沈む
  function poseFacing(root, walking, back) {
    const toward = back ? -1 : 1; // 画面の下へ歩くときは、前に出た足が下に来る
    const num = (v) => v.toFixed(1);
    // reach: 1=前に出し切った位置、-1=後ろ。lift: 足を上げる高さ
    const step = (t) => {
      const x = ((t % 1) + 1) % 1;
      if (x < 0.45) {
        const k = x / 0.45;
        return { reach: -Math.cos(k * Math.PI), lift: Math.sin(k * Math.PI) };
      }
      return { reach: 1 - 2 * ((x - 0.45) / 0.55), lift: 0 };
    };
    const legs = [['near', 0, -5], ['far', 0.5, 4]];
    for (const [name, offset, hip] of legs) {
      const { reach, lift } = walking ? step(walkPhase + offset) : { reach: name === 'near' ? 0.4 : -0.3, lift: 0 };
      const fx = hip * 1.35 + reach * 3; // 進む側へ少し斜めに踏み出す
      const fy = 15.5 + reach * toward * 3.5 - lift * 9;
      const kx = hip * 1.3 + reach * 1.5 + lift * (hip < 0 ? -3 : 3);
      const ky = 8 - lift * 4;
      const [leg, boot] = root.querySelector(`.f-leg-${name}`).children;
      leg.setAttribute('d', `M ${num(hip * 0.8)} 0 L ${num(kx)} ${num(ky)} L ${num(fx)} ${num(fy)}`);
      boot.setAttribute('d', `M ${num(fx - 1.5)} ${num(fy)} l 6 ${back ? -1.5 : 2}`);
    }
    for (const [name, offset, sx, sy] of [['near', 0.5, -10, -12], ['far', 0, 8, -13]]) {
      const reach = walking ? Math.cos((walkPhase + offset) * Math.PI * 2) : 0.2;
      const out = sx < 0 ? -1 : 1;
      const ex = sx + out * (4 - reach * 1.5);
      const ey = sy + 7 + reach * toward * 1.5;
      const hx = sx + out * 2 + reach * 3;
      const hy = sy + 13 + reach * toward * 5;
      const arm = root.querySelector(`.f-arm-${name}`);
      arm.querySelector('path').setAttribute('d', `M ${sx} ${sy} L ${num(ex)} ${num(ey)} L ${num(hx)} ${num(hy)}`);
      const fist = arm.querySelector('.w-fist');
      fist.setAttribute('cx', num(hx));
      fist.setAttribute('cy', num(hy));
      const gearEl = arm.querySelector('.f-gear');
      if (gearEl) gearEl.setAttribute('transform', `translate(${num(hx)} ${num(hy)}) scale(-1 1)`); // 持ち物は体の外側へ向ける
    }
    // 着地の直後にぐっと沈み、体重を軸足の側へ乗せる
    const wave = walking ? Math.sin(walkPhase * Math.PI * 2) : 0;
    const dip = walking ? Math.pow(Math.abs(Math.cos(walkPhase * Math.PI * 2)), 3) * 3.5 - 1 : 0;
    const sway = wave * 2.5;
    const lean = `translate(${num(sway)} ${num(dip)}) rotate(${num(wave * 4)})`;
    for (const sel of ['.f-body', '.f-near', '.f-far']) root.querySelector(sel).setAttribute('transform', lean);
  }

  function animateSelf(g, u) {
    const now = performance.now();
    const dx = walkLast ? u.x - walkLast.x : 0;
    const dy = walkLast ? u.y - walkLast.y : 0;
    walkLast = { x: u.x, y: u.y };
    const moved = Math.hypot(dx, dy);
    if (moved > 0.02 && moved < 60 && !u.down) { // 復活などの瞬間移動は数えない
      movedSeenAt = now;
      walkPhase = (walkPhase + moved / STRIDE) % 1;
      // 進行方向をならして、細かい揺れで向きが変わらないようにする
      heading.x += (dx / moved - heading.x) * 0.12;
      heading.y += (dy / moved - heading.y) * 0.12;
      const ax = Math.abs(heading.x);
      const ay = Math.abs(heading.y);
      if (ay > ax * 1.25) view = heading.y > 0 ? 'front' : 'back';
      else if (ax > ay * 0.8) view = 'side';
    }
    const walking = !u.down && now - movedSeenAt < 250;
    g.classList.toggle('is-walking', walking);
    // 上下に歩くときも、左右どちら寄りかで斜めの向きを変える（小さな揺れでは反転しない）
    if (heading.x < -0.15) facingSign = -1;
    else if (heading.x > 0.15) facingSign = 1;
    const mirror = 1.5 * facingSign;
    g.querySelector('.walker').setAttribute('transform', `translate(0 -24) scale(${mirror} 1.5)`);
    for (const name of ['side', 'front', 'back']) g.querySelector(`.v-${name}`).setAttribute('display', name === view ? 'inline' : 'none');
    if (view === 'side') poseSide(g, walking);
    else poseFacing(g.querySelector(`.v-${view}`), walking, view === 'back');

    // 歩いている間は、頭の上に目的地を出す
    const sign = g.querySelector('.u-dest');
    const message = now < notice.until ? notice.text : '';
    const show = !u.down && (!!message || (walking && !!state.dest));
    sign.setAttribute('display', show ? 'inline' : 'none');
    if (show) {
      const text = message || (state.returning ? `↩ ${state.dest}へ戻る` : `→ ${state.dest}`);
      const label = sign.querySelector('text');
      if (label.textContent !== text) label.textContent = text;
      const width = label.getComputedTextLength() + 22;
      const box = sign.querySelector('rect');
      box.setAttribute('x', (-width / 2).toFixed(1));
      box.setAttribute('width', width.toFixed(1));
      sign.setAttribute('transform', `translate(0 -94) scale(${Math.max(1, markScale() * 0.85).toFixed(2)})`);
    }

    if (!walking || now - stepAt < 700) return;
    stepAt = now;
    const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    dot.setAttribute('class', 'footstep');
    dot.setAttribute('cx', (u.x - heading.x * 8).toFixed(1));
    dot.setAttribute('cy', (u.y - heading.y * 8).toFixed(1));
    dot.setAttribute('r', '5');
    dot.setAttribute('stroke', F[factionOf(state.playerId)].color);
    unitsEl.insertBefore(dot, g);
    setTimeout(() => dot.remove(), 650);
  }

  function renderUnits() {
    const placed = [];
    // 自分を先に置き、重なる仲間は周りにずらして表示する
    for (const id of [state.playerId, ...UIDS.filter((x) => x !== state.playerId)]) {
      const u = state.units[id];
      const g = unitRefs[id];
      if (!g) continue;
      const near = u.down || u.hidden ? 0 : placed.filter((p) => Math.hypot(p.x - u.x, p.y - u.y) < 10).length;
      if (!u.down && !u.hidden) placed.push({ x: u.x, y: u.y });
      // 重なった人は渦巻き状に広げる
      const angle = near * 2.4;
      const spread = near ? 30 + Math.sqrt(near) * 8 : 0; // 自分の手足が隠れないように間を空ける
      const ox = Math.cos(angle) * spread;
      const oy = Math.sin(angle) * spread;
      g.setAttribute('transform', `translate(${(u.x + ox).toFixed(1)} ${(u.y + oy).toFixed(1)})`);
      if (id !== state.playerId) {
        g.classList.toggle('is-down', u.down || u.hidden);
        continue;
      }
      const pct = clamp(u.hp / u.maxHp, 0, 1);
      g.querySelector('.u-hp').setAttribute('width', (38 * pct).toFixed(1));
      g.classList.toggle('is-down', u.down);
      g.classList.toggle('is-player', id === state.playerId);
      if (id === state.playerId) animateSelf(g, u);
      g.classList.toggle('is-slow', u.slow);
      g.classList.toggle('is-hit', u.slow && u.hp < u.maxHp * 0.3);
    }
    if (state.order) {
      moveMark.setAttribute('cx', state.order.x.toFixed(1));
      moveMark.setAttribute('cy', state.order.y.toFixed(1));
      moveMark.setAttribute('opacity', '0.7');
    } else {
      moveMark.setAttribute('opacity', '0');
    }
    for (let i = 0; i < fxEls.length; i++) {
      const fx = fxState[i];
      if (!fx) continue;
      const el = fxEls[i];
      const k = clamp(1 - (fx.until - performance.now()) / 160, 0, 1);
      el.setAttribute('r', (fx.r0 + (fx.r1 - fx.r0) * k).toFixed(1));
      el.setAttribute('opacity', (0.7 * (1 - k)).toFixed(3));
      if (performance.now() >= fx.until) fxState[i] = null;
    }
  }

  const MIN_VIEW_W = 260;

  function viewMetrics() {
    const rect = mapScroll.getBoundingClientRect();
    const cw = Math.max(1, rect.width);
    const ch = Math.max(1, rect.height);
    const aspect = cw / ch;
    const fitW = Math.max(worldW, worldH * aspect); // マップ全体が収まる幅
    let followW = clamp(cw * 1.05, 520, 1150);
    if (followW / aspect > worldH) followW = worldH * aspect;
    return { aspect, fitW, followW };
  }

  function currentViewW(m) {
    if (state.camera === 'overview') return m.fitW;
    return clamp(m.followW / state.zoom, Math.min(MIN_VIEW_W, m.fitW), m.fitW);
  }

  function clampCenter(c, view, size) {
    return view >= size ? size / 2 : clamp(c, view / 2, size - view / 2);
  }

  function renderCamera() {
    const m = viewMetrics();
    const viewW = currentViewW(m);
    const viewH = viewW / m.aspect;
    const u = state.units[state.playerId];
    let cx = u.x;
    let cy = u.y;
    if (state.camera === 'overview') { cx = worldW / 2; cy = worldH / 2; }
    else if (state.camera === 'free') { cx = state.camX; cy = state.camY; }
    cx = clampCenter(cx, viewW, worldW);
    cy = clampCenter(cy, viewH, worldH);
    if (state.camera === 'free') { state.camX = cx; state.camY = cy; }
    mapEl.setAttribute('viewBox', `${(cx - viewW / 2).toFixed(1)} ${(cy - viewH / 2).toFixed(1)} ${viewW.toFixed(1)} ${viewH.toFixed(1)}`);
  }

  function setCameraMode(mode) {
    state.camera = mode;
    $('#camBtn').textContent = mode === 'follow' ? '全体' : '追従';
  }

  /* 画面上の点(clientX, clientY)をつかんだまま、拡大率を factor 倍して (dx, dy) ずらす */
  function moveCamera(clientX, clientY, factor, dx = 0, dy = 0) {
    if (!state) return;
    const m = viewMetrics();
    const box = mapEl.viewBox.baseVal;
    const rect = mapEl.getBoundingClientRect();
    if (!box || !rect.width || !rect.height) return;
    const oldW = currentViewW(m);
    const newW = clamp(oldW / factor, Math.min(MIN_VIEW_W, m.fitW), m.fitW);
    const panned = dx !== 0 || dy !== 0;
    if (!panned && Math.abs(newW - oldW) < 0.01) return;

    // 追従中の拡大縮小は追従のまま。ずらしたら自由視点になる
    if (state.camera !== 'follow' || panned) {
      const px = (clientX - rect.left) / rect.width - 0.5;
      const py = (clientY - rect.top) / rect.height - 0.5;
      const oldH = oldW / m.aspect;
      const newH = newW / m.aspect;
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      state.camX = cx + px * (oldW - newW) - dx * (newW / rect.width);
      state.camY = cy + py * (oldH - newH) - dy * (newH / rect.height);
      if (state.camera !== 'free') setCameraMode('free');
    }
    state.zoom = m.followW / newW;
    renderCamera();
  }

  function zoomAtCenter(factor) {
    const r = mapEl.getBoundingClientRect();
    moveCamera(r.left + r.width / 2, r.top + r.height / 2, factor);
  }

  /* ---------- render: hud ---------- */
  function fmtTime(sec) {
    const s = Math.max(0, Math.ceil(sec));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function renderHud() {
    const mine = factionOf(state.playerId);
    if (!state) return;
    timeNow.textContent = fmtTime(state.remain);
    scoreStrip.innerHTML = FACTIONS.map((f) => {
      const cls = ['score-item'];
      if (mine === f.id) cls.push('is-you');
      return `<div class="${cls.join(' ')}" data-f="${f.id}" style="color:${f.color}">
        <span class="score-dot"></span>
        <span class="score-name">${f.name}</span>
        <span class="score-short">${f.short}</span>
        <span class="score-val">${Math.round(state.scores[f.id])}</span>
      </div>`;
    }).join('');

    const me = state.units[state.playerId];
    const info = F[mine];
    const w = info.weapon;
    const hpPct = clamp((me.hp / me.maxHp) * 100, 0, 100);
    const tags = state.tags;

    selfCard.innerHTML = `
      <div class="self-head">
        <span class="self-name" style="color:${info.color}">${unitName(state.playerId)}</span>
        <span class="hp-num">${Math.max(0, Math.ceil(me.hp))} / ${me.maxHp}</span>
      </div>
      <div class="hp-track"><div class="hp-fill" style="width:${hpPct.toFixed(1)}%;background:${info.color}"></div></div>
      <div class="weapon-line">
        <span class="weapon-name">${w.name}</span>
        <span class="weapon-kind">${w.kind === 'melee' ? '近接' : w.kind === 'beam' ? '遠距離' : '範囲'}</span>
      </div>
      <div class="stat-grid">
        <span>攻撃力 <b>${w.dmg}</b></span>
        <span>間合い <b>${w.range}</b></span>
        <span>手数 <b>${w.cd.toFixed(2)}s</b></span>
        <span>防御 <b>${info.def}</b></span>
        <span>速度 <b>${info.spd}</b></span>
        <span>体力 <b>${info.hp}</b></span>
      </div>
      <p class="weapon-desc">${w.desc}</p>
      <div class="status-tags">${tags.map((t) => `<span class="status-tag">${t}</span>`).join('')}</div>`;

    foeList.innerHTML = FACTIONS.filter((f) => f.id !== mine).map((f) => {
      const team = UIDS.filter((id) => factionOf(id) === f.id).map((id) => state.units[id]);
      const alive = team.filter((u) => !u.down).length;
      const people = team.filter((u) => u.human).length;
      return `<div class="foe-row" data-f="${f.id}">
        <span class="foe-dot" style="background:${f.color}"></span>
        <span class="foe-name">${f.name}<em class="foe-weapon">${f.weapon.name}</em></span>
        <span class="foe-state">${alive}/${team.length}人${people ? `（プレイヤー${people}）` : ''}</span>
        <span class="foe-bar"><i style="width:${((alive / team.length) * 100).toFixed(0)}%;background:${f.color}"></i></span>
      </div>`;
    }).join('');
    const turf = state.turf;
    turfList.innerHTML = FACTIONS.map((f) => `<div class="turf-row${mine === f.id ? ' is-you' : ''}" data-f="${f.id}">
        <span class="turf-dot" style="background:${f.color}"></span>
        <span class="turf-name">${f.name}</span>
        <span class="turf-stat"><b>${turf[f.id].na}</b><small>なわばり</small></span>
        <span class="turf-stat"><b>${turf[f.id].kyoten}</b><small>拠点</small></span>
      </div>`).join('');

    if (state.area) {
      const a = AREA_BY_ID[state.area.id];
      const { owner, status, note } = state.area;
      areaCard.innerHTML = `
        <div class="area-head">
          <span class="area-name">${a.name}</span>
          <span class="area-value">価値 <b>${a.value}</b></span>
        </div>
        <div class="area-meta">
          <span class="type-tag" data-type="${a.type}">${AREA_TYPES[a.type].name}</span>
          <span>支配: ${owner ? `<span class="owner-tag" data-f="${owner}">${F[owner].name}</span>` : '<span class="owner-tag" data-f="none">混沌</span>'}</span>
          <span>${status}</span>
        </div>
        <p class="cap-line faint">${note}</p>`;
    } else {
      areaCard.innerHTML = `<div class="area-head"><span class="area-name">エリア外</span><span class="area-value">移動中</span></div>
        <p class="cap-line faint">光るルートに沿って移動し、無人エリアに入ると取得できる。</p>`;
    }

    logList.innerHTML = state.log.slice(0, 8).map((e) => {
      const f = e.faction ? `data-f="${e.faction}"` : '';
      const k = e.kind === 'capture' ? ' score' : '';
      return `<li class="${k}" ${f}><span class="r">${Math.floor(e.t)}s</span><span class="txt">${e.text}</span></li>`;
    }).join('');
  }

  /* ---------- 戦闘の目印と開閉 ---------- */
  function markScale() {
    const ctm = mapEl.getScreenCTM();
    return ctm ? clamp(1 / ctm.a, 0.6, 4) : 1;
  }

  // 頭の上に一時的に出すメッセージ。消えたら向かう場所の表示に戻る
  let notice = { text: '', until: 0 };
  function showNotice(text) {
    notice = { text, until: performance.now() + 1500 };
  }

  function drawBattleMarks() {
    let layer = mapEl.querySelector('#battleMarks');
    if (!layer) {
      layer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      layer.id = 'battleMarks';
      mapEl.appendChild(layer);
      marksKey = '';
    }
    const key = JSON.stringify(state.battles);
    if (key === marksKey) return;
    marksKey = key;
    layer.innerHTML = state.battles.map((b) => `<g class="battle-mark${b.mine ? ' is-mine' : ''}" data-area="${b.area}">
      <g class="mark-face"><rect x="-32" y="-15" width="64" height="30" rx="15"></rect><text y="5">⚔\uFE0E ${b.count}人</text></g></g>`).join('');
    placeBattleMarks();
  }

  function placeBattleMarks() {
    const k = markScale();
    for (const el of mapEl.querySelectorAll('.battle-mark')) {
      const a = AREA_BY_ID[el.getAttribute('data-area')];
      el.setAttribute('transform', `translate(${a.x} ${a.y - a.r - 14 * k}) scale(${k})`);
    }
  }

  // 押した場所が戦闘中なら、そのエリアIDを返す
  function battleAt(p) {
    const k = markScale();
    return (state.battles || []).map((b) => AREA_BY_ID[b.area]).find((a) => (
      Math.hypot(p.x - a.x, p.y - a.y) <= Math.max(a.r + 14, 24 * k)
      || (Math.abs(p.x - a.x) <= 34 * k && Math.abs(p.y - (a.y - a.r - 14 * k)) <= 18 * k)
    ))?.id;
  }

  function openBattle(areaId) {
    watching = areaId;
    keys.clear();
    sendKeys();
    send({ type: 'watch', area: areaId });
    sfx('click');
  }

  function closeBattleScreen() {
    watching = '';
    send({ type: 'watch', area: '' });
    applyBattle(null);
  }

  function renderDynamic() {
    placeBattleMarks();
    renderCamera();
    renderUnits();
    renderArcs();
  }

  /* ---------- loop ---------- */
  function frame(ts) {
    const dt = lastTs ? Math.min(0.08, (ts - lastTs) / 1000) : 0.016;
    lastTs = ts;
    if (state && state.units && state.phase === 'playing') {
      const k = Math.min(1, dt * 18);
      for (const id of UIDS) {
        const u = state.units[id];
        u.x += (u.tx - u.x) * k;
        u.y += (u.ty - u.y) * k;
      }
      if (battle) {
        if (!battle.outcome) battle.intro += dt;
        renderBattle();
      }
      renderDynamic();
    }
    requestAnimationFrame(frame);
  }

  function showResult(r) {
    hideBattle();
    battle = null;
    const titleEl = $('#resultTitle');
    titleEl.textContent = r.title;
    titleEl.style.color = r.winner ? F[r.winner].color : '';
    $('#resultLead').textContent = r.lead;
    $('#resultScores').innerHTML = r.rows.map((row) => `
      <li>
        <span class="score-dot" style="background:${F[row.id].color}"></span>
        <span>${F[row.id].name} <span style="color:var(--text-faint);font-size:var(--text-xs)">支配 ${row.areas} ／ 価値 ${row.value}${row.id === factionOf(state.playerId) ? ' ／ YOU' : ''}</span></span>
        <b>${row.score}</b>
      </li>`).join('');
    resultScreen.hidden = false;
    sfx(r.winner === factionOf(state.playerId) ? 'win' : 'lose');
  }

  function backToStart() {
    state = null;
    battle = null;
    hideBattle();
    resultScreen.hidden = true;
    startScreen.hidden = false;
    renderFactionCards();
  }

  /* ---------- battle screen ---------- */
  const battleScreen = $('#battleScreen');
  const arenaEl = $('#arena');
  const dmgLayer = $('#dmgLayer');
  const battleResultBox = $('#battleResult');
  const battleFxEl = $('#battleFx');
  const battleOrderPicker = $('#battleOrderPicker');
  const battleOrderList = $('#battleOrderList');
  const battleOrderTitle = $('#battleOrderTitle');
  const battleOrderNote = $('#battleOrderNote');
  const advanceSub = $('#advanceSub');
  const retreatSub = $('#retreatSub');
  const BATTLE_W = 560;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  function svgNode(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) for (const k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  }

  function fighterMarkup(id, dir) {
    const kind = F[id].weapon.kind;
    const skin = `fs-skin--${id}`;
    let hair = '<path class="fs-hair" d="M -5 -92 q 8 -7 18 -2 q 3 2 2 5 q -9 -6 -20 -1 z"></path>';
    let accessory = '';
    if (id === 'street') {
      accessory = '<path class="fs-cap" d="M -7 -92 q 10 -9 22 -3 l 1 5 l -24 0 z"></path>'
        + '<path class="fs-cap-brim" d="M 8 -91 l 10 3 l -1 3 l -10 -2 z"></path>';
    } else if (id === 'tech') {
      hair = '<path class="fs-hair" d="M -5 -93 q 8 -6 17 -1 l 1 4 q -9 -4 -18 0 z"></path>';
      accessory = '<path class="fs-visor" d="M 1 -89 q 7 -2 12 1 l 0 3 q -7 1 -12 0 z"></path>'
        + '<path class="fs-headset" d="M -6 -86 l 5 0"></path>';
    } else {
      hair = '<path class="fs-hair" d="M -6 -93 q 9 -8 20 -2 q 2 5 -1 7 q -8 -7 -18 -1 z"></path>';
      accessory = '<path class="fs-headphone" d="M -6 -91 a 11 11 0 0 1 20 -1"></path>'
        + '<circle class="fs-headphone-cup" cx="-5" cy="-84" r="3.2"></circle>';
    }
    let gear = '';
    if (kind === 'melee') {
      gear = '<line class="fs-weapon-grip" x1="18" y1="-54" x2="28" y2="-58"></line>'
        + '<line class="fs-weapon-pipe" x1="24" y1="-56" x2="51" y2="-72"></line>'
        + '<circle class="fs-weapon-tip" cx="52" cy="-73" r="2.1"></circle>';
    } else if (kind === 'beam') {
      gear = '<path class="fs-drone-tether" d="M 20 -58 L 28 -94"></path>'
        + '<g class="fs-drone"><line class="fs-drone-rotor" x1="15" y1="-103" x2="43" y2="-103"></line>'
        + '<line class="fs-drone-rotor" x1="19" y1="-97" x2="39" y2="-97"></line>'
        + '<circle class="fs-drone" cx="29" cy="-100" r="6"></circle>'
        + '<circle class="fs-drone-eye" cx="32" cy="-101" r="1.8"></circle></g>';
    } else {
      gear = '<rect class="fs-can" x="17" y="-61" width="11" height="17" rx="3"></rect>'
        + '<rect class="fs-can-band" x="17" y="-54" width="11" height="2.4"></rect>'
        + '<line class="fs-can-nozzle" x1="28" y1="-57" x2="37" y2="-60"></line>';
    }
    return `<g class="fs-art" transform="translate(0 250) scale(${dir} 1)">`
      + '<g class="fs-bob"><g class="fs-pose">'
      + '<ellipse class="fs-shadow" cx="0" cy="2" rx="29" ry="5"></ellipse>'
      + '<path class="fs-leg-back" d="M -4 -38 L -8 -22 L -15 -4"></path>'
      + '<path class="fs-shoe fs-shoe--back" d="M -23 -4 q 5 -3 10 0 l 1 4 l -12 0 z"></path>'
      + '<path class="fs-arm fs-arm--back" d="M -7 -66 L -14 -55 L -12 -45"></path>'
      + `<circle class="fs-skin ${skin} fs-hand" cx="-12" cy="-44" r="3.2"></circle>`
      + '<path class="fs-leg-front" d="M 5 -38 L 9 -22 L 16 -4"></path>'
      + '<path class="fs-shoe" d="M 9 -4 q 8 -4 14 1 l 0 4 l -15 0 z"></path>'
      + '<path class="fs-jacket" d="M -13 -68 Q -16 -53 -10 -39 L 10 -39 Q 15 -55 12 -68 Q 0 -74 -13 -68 Z"></path>'
      + '<path class="fs-jacket-panel" d="M 1 -69 L 12 -67 Q 15 -54 10 -40 L 2 -40 Z"></path>'
      + '<path class="fs-jacket-line" d="M -6 -66 L -9 -44"></path>'
      + '<path class="fs-belt" d="M -10 -42 L 10 -42"></path>'
      + '<rect class="fs-neck" x="0" y="-77" width="8" height="10" rx="3"></rect>'
      + `<ellipse class="fs-head-shape fs-skin ${skin}" cx="4" cy="-85" rx="8.4" ry="9.6"></ellipse>`
      + `<circle class="fs-ear fs-skin ${skin}" cx="-4" cy="-84" r="2.4"></circle>`
      + '<circle class="fs-eye" cx="8" cy="-86" r="1.05"></circle>'
      + '<path class="fs-brow" d="M 5 -89.5 q 3 -1 6 0"></path>'
      + '<path class="fs-nose" d="M 11.5 -85 l 2.8 2 l -2.8 1"></path>'
      + '<path class="fs-mouth" d="M 7 -80.5 q 3 1 5 0"></path>'
      + hair + accessory
      + '<path class="fs-arm" d="M 7 -66 L 16 -58 L 20 -53"></path>'
      + `<circle class="fs-skin ${skin} fs-hand" cx="20" cy="-52" r="3.4"></circle>`
      + gear
      + '</g></g></g>'
      + '<g class="fs-hud">'
      + `<text class="fs-tag" x="0" y="280">${F[id].short}</text>`
      + '</g>';
  }

  function flashUnit(f, cls, ms) {
    const el = f === battle.self ? $('#fSelf') : $('#fFoe');
    if (!el) return;
    el.classList.add(cls);
    setTimeout(() => el.classList.remove(cls), ms);
  }

  let arenaImpactTimer = 0;
  function impactArena(color, strong) {
    if (!arenaEl) return;
    arenaEl.style.setProperty('--impact-color', color);
    arenaEl.classList.remove('is-impact', 'is-impact-strong');
    void arenaEl.offsetWidth;
    arenaEl.classList.add(strong ? 'is-impact-strong' : 'is-impact');
    clearTimeout(arenaImpactTimer);
    arenaImpactTimer = setTimeout(() => {
      arenaEl.classList.remove('is-impact', 'is-impact-strong');
    }, strong ? 440 : 320);
  }

  function battleViewPositions() {
    const center = (battle.self.x + battle.foe.x) / 2;
    const gap = Math.abs(battle.self.x - battle.foe.x);
    const shown = Math.max(gap, 74);
    return { sx: center - shown / 2, fx: center + shown / 2 };
  }

  function spawnAttackFx(kind, att, def) {
    const view = battleViewPositions();
    if (!battleFxEl) return;
    const color = F[factionOf(att.id)].color;
    const dir = att === battle.self ? 1 : -1;
    const ax = (att === battle.self ? view.sx : view.fx) + dir * 26;
    const ay = 190;
    const dx = def === battle.self ? view.sx : view.fx;
    const dy = 192;
    const g = svgNode('g');
    if (kind === 'beam') {
      const bx = (att === battle.self ? view.sx : view.fx) - dir * 8;
      const by = 156;
      const tx = (def === battle.self ? view.sx : view.fx) + dir * 12;
      const ty = 200;
      const soft = svgNode('line', { x1: bx, y1: by, x2: tx, y2: ty, stroke: color, class: 'fx-beam fx-beam-soft' });
      soft.appendChild(svgNode('animate', { attributeName: 'opacity', values: '0.55;0.4;0', keyTimes: '0;0.4;1', dur: '0.3s', fill: 'freeze' }));
      g.appendChild(soft);
      const core = svgNode('line', { x1: bx, y1: by, x2: tx, y2: ty, stroke: color, class: 'fx-beam' });
      core.appendChild(svgNode('animate', { attributeName: 'opacity', values: '1;1;0', keyTimes: '0;0.45;1', dur: '0.28s', fill: 'freeze' }));
      g.appendChild(core);
      const hot = svgNode('line', { x1: bx, y1: by, x2: tx, y2: ty, stroke: '#ffffff', class: 'fx-beam fx-beam-hot' });
      hot.appendChild(svgNode('animate', { attributeName: 'opacity', values: '0.9;0.8;0', keyTimes: '0;0.35;1', dur: '0.26s', fill: 'freeze' }));
      g.appendChild(hot);
      const muzzle = svgNode('circle', { cx: bx, cy: by, r: '3', fill: '#ffffff', class: 'fx-impact' });
      muzzle.appendChild(svgNode('animate', { attributeName: 'r', from: '3', to: '10', dur: '0.2s', fill: 'freeze' }));
      muzzle.appendChild(svgNode('animate', { attributeName: 'opacity', from: '0.9', to: '0', dur: '0.2s', fill: 'freeze' }));
      g.appendChild(muzzle);
      const ring = svgNode('circle', { cx: tx, cy: ty, r: '4', fill: 'none', stroke: color, 'stroke-width': '2.6', class: 'fx-impact' });
      ring.appendChild(svgNode('animate', { attributeName: 'r', from: '4', to: '20', dur: '0.3s', fill: 'freeze' }));
      ring.appendChild(svgNode('animate', { attributeName: 'opacity', from: '0.9', to: '0', dur: '0.3s', fill: 'freeze' }));
      g.appendChild(ring);
      const spark = svgNode('circle', { cx: tx, cy: ty, r: '2', fill: '#ffffff', class: 'fx-impact' });
      spark.appendChild(svgNode('animate', { attributeName: 'r', from: '2', to: '7', dur: '0.22s', fill: 'freeze' }));
      spark.appendChild(svgNode('animate', { attributeName: 'opacity', from: '1', to: '0', dur: '0.22s', fill: 'freeze' }));
      g.appendChild(spark);
    } else if (kind === 'aoe') {
      for (let i = 0; i < 2; i++) {
        const wave = svgNode('circle', { cx: dx, cy: dy, r: '8', fill: 'none', stroke: color, 'stroke-width': '3', opacity: '0.85' });
        wave.appendChild(svgNode('animate', { attributeName: 'r', from: '8', to: '52', dur: '0.5s', begin: `${i * 0.09}s`, fill: 'freeze' }));
        wave.appendChild(svgNode('animate', { attributeName: 'opacity', from: '0.85', to: '0', dur: '0.5s', begin: `${i * 0.09}s`, fill: 'freeze' }));
        g.appendChild(wave);
      }
    } else {
      const ar = 24;
      const arc = svgNode('path', {
        d: `M ${(dx - ar * dir).toFixed(1)} ${dy + 18} Q ${dx.toFixed(1)} ${dy - 34} ${(dx + ar * dir).toFixed(1)} ${dy + 6}`,
        stroke: color, class: 'fx-slash', 'stroke-dasharray': '90',
      });
      arc.appendChild(svgNode('animate', { attributeName: 'stroke-dashoffset', from: '90', to: '0', dur: '0.22s', fill: 'freeze' }));
      arc.appendChild(svgNode('animate', { attributeName: 'opacity', values: '1;1;0', keyTimes: '0;0.6;1', dur: '0.3s', fill: 'freeze' }));
      g.appendChild(arc);
      const spark = svgNode('circle', { cx: dx, cy: dy, r: '2', fill: '#fff6e8', class: 'fx-impact' });
      spark.appendChild(svgNode('animate', { attributeName: 'r', from: '2', to: '13', dur: '0.24s', fill: 'freeze' }));
      spark.appendChild(svgNode('animate', { attributeName: 'opacity', from: '0.9', to: '0', dur: '0.24s', fill: 'freeze' }));
      g.appendChild(spark);
    }
    for (let i = 0; i < 7; i++) {
      const ang = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.7;
      const dist0 = 3 + Math.random() * 4;
      const dist1 = 12 + Math.random() * 19;
      const shard = svgNode('line', {
        x1: (dx + Math.cos(ang) * dist0).toFixed(1),
        y1: (dy + Math.sin(ang) * dist0).toFixed(1),
        x2: (dx + Math.cos(ang) * dist0).toFixed(1),
        y2: (dy + Math.sin(ang) * dist0).toFixed(1),
        stroke: i % 3 === 0 ? '#ffffff' : color,
        'stroke-width': i % 2 === 0 ? '1.8' : '1.2',
        'stroke-linecap': 'round',
        class: 'fx-shard',
      });
      shard.appendChild(svgNode('animate', {
        attributeName: 'x2',
        from: (dx + Math.cos(ang) * dist0).toFixed(1),
        to: (dx + Math.cos(ang) * dist1).toFixed(1),
        dur: '0.28s', fill: 'freeze',
      }));
      shard.appendChild(svgNode('animate', {
        attributeName: 'y2',
        from: (dy + Math.sin(ang) * dist0).toFixed(1),
        to: (dy + Math.sin(ang) * dist1).toFixed(1),
        dur: '0.28s', fill: 'freeze',
      }));
      shard.appendChild(svgNode('animate', {
        attributeName: 'opacity', values: '1;0.9;0', keyTimes: '0;0.45;1',
        dur: '0.3s', fill: 'freeze',
      }));
      g.appendChild(shard);
    }
    g.querySelectorAll('animate, animateTransform').forEach((a) => a.setAttribute('begin', 'indefinite'));
    battleFxEl.appendChild(g);
    g.querySelectorAll('animate, animateTransform').forEach((a) => {
      try { a.beginElement(); } catch (e) { /* noop */ }
    });
    setTimeout(() => g.remove(), 620);
  }
  function addDamageNumber(x, amount, slowed, color) {
    if (!dmgLayer) return;
    const el = svgNode('text', {
      x: x.toFixed(1), y: '160', fill: color, class: 'dmg',
    });
    el.textContent = slowed ? `-${amount} 減速` : `-${amount}`;
    const move = svgNode('animateTransform', {
      attributeName: 'transform', type: 'translate', from: '0 0', to: '0 -38', dur: '0.72s', fill: 'freeze',
    });
    const fade = svgNode('animate', {
      attributeName: 'opacity', values: '0;1;1;0', keyTimes: '0;0.12;0.62;1', dur: '0.72s', fill: 'freeze',
    });
    move.setAttribute('begin', 'indefinite');
    fade.setAttribute('begin', 'indefinite');
    el.appendChild(move);
    el.appendChild(fade);
    dmgLayer.appendChild(el);
    try { move.beginElement(); fade.beginElement(); } catch (e) { /* noop */ }
    setTimeout(() => el.remove(), 800);
  }

  function playAttack(e) {
    const mine = e.from === battle.self.id;
    const att = mine ? battle.self : battle.foe;
    const def = mine ? battle.foe : battle.self;
    const w = F[factionOf(att.id)].weapon;
    spawnAttackFx(w.kind, att, def);
    impactArena(F[factionOf(att.id)].color, w.kind === 'beam' || w.kind === 'aoe');
    flashUnit(att, 'is-attacking', 210);
    flashUnit(def, 'is-hit', 160);
    const view = battleViewPositions();
    addDamageNumber(def === battle.self ? view.sx : view.fx, e.dmg, !!w.slow, F[factionOf(att.id)].color);
    sfx('hit');
  }

  function showBattle(b) {
    const pid = factionOf(b.self.id);
    const foeId = factionOf(b.foe.id);
    document.body.classList.add('in-battle');
    battleScreen.hidden = false;
    battleResultBox.hidden = true;
    battleOrderPicker.hidden = true;
    $('#battleArea').textContent = b.area;
    for (const [sel, id] of [['#battleSelfHead', pid], ['#battleFoeHead', foeId]]) {
      const head = $(sel);
      head.querySelector('.bh-name').textContent = unitName(sel === '#battleSelfHead' ? b.self.id : b.foe.id);
      head.querySelector('.bh-name').style.color = F[id].color;
      head.querySelector('.bh-weapon').textContent = F[id].weapon.name;
    }
    for (const [sel, id, dir] of [['#fSelf', pid, 1], ['#fFoe', foeId, -1]]) {
      const el = $(sel);
      el.style.setProperty('--fc', F[id].color);
      el.classList.remove('is-down', 'is-slow', 'is-attacking', 'is-hit');
      el.innerHTML = fighterMarkup(id, dir);
    }
    $('#bbSelfFill').style.background = F[pid].color;
    $('#bbFoeFill').style.background = F[foeId].color;
    dmgLayer.innerHTML = '';
    sfx('click');
  }

  function hideBattle() {
    battleScreen.hidden = true;
    battleOrderPicker.hidden = true;
    document.body.classList.remove('in-battle');
  }

  function applyBattle(next) {
    if (!next) {
      if (battle) { hideBattle(); keys.clear(); sendKeys(); }
      battle = null;
      queueKey = '';
      return;
    }
    const fresh = !battle || battle.foe.id !== next.foe.id || battle.self.id !== next.self.id;
    const hadOutcome = !fresh && battle.outcome;
    const intro = fresh ? next.intro : Math.max(battle.intro, next.intro);
    battle = { ...next, intro };
    if (fresh) showBattle(battle);
    for (const [sel, side] of [['#battleSelfHead', next.self], ['#battleFoeHead', next.foe]]) {
      $(sel).querySelector('.bh-weapon').textContent = F[factionOf(side.id)].weapon.name + (side.buff ? '・地の利+20%' : '');
    }

    const note = next.canMove ? null : (next.position ? '3番目以降で使える' : '観戦中は使えない');
    if (advanceSub) advanceSub.textContent = note || '敵陣のエリアへ';
    if (retreatSub) retreatSub.textContent = note || '自陣のエリアへ';
    document.querySelectorAll('.battle-moves button').forEach((b) => { b.disabled = !next.canMove; });

    const linesHtml = (next.position ? `<p>あなたは行列の <b>${next.position}</b> 番目</p>` : '<p>観戦中</p>') + next.lines.map((line) => `<ol><li class="line-title">${line.title}</li>`
      + line.units.map((u, n) => (n >= 5 && u.id !== state.playerId ? '' : `<li style="--fc:${F[u.f].color}" class="${u.fighting ? 'is-fighting' : ''}${u.id === state.playerId ? ' is-me' : ''}">`
        + `<span>${n + 1}. ${unitName(u.id)}${u.id === state.playerId ? '（自分）' : ''}</span><small>${u.fighting ? '対戦中' : `HP ${u.hp}`}</small></li>`)).join('')
      + (line.units.length > 5 ? `<li class="line-title">全${line.units.length}人</li>` : '')
      + '</ol>').join('');
    const linesEl = $('#battleLines');
    if (linesEl.dataset.html !== linesHtml) linesEl.innerHTML = linesEl.dataset.html = linesHtml;

    battleOrderPicker.hidden = !next.orderKind || !!next.outcome;
    if (next.orderKind) {
      const retreat = next.orderKind === 'retreat';
      battleOrderTitle.textContent = retreat ? '撤退先（自陣）' : '突進先（敵陣）';
      battleOrderNote.textContent = '現在地から近い順。選んでいる間も戦闘は続きます。';
      const html = next.orders.length
        ? next.orders.map((o) => `<button class="op-item" type="button" data-area="${o.id}">`
          + `<span class="op-dot" style="background:${F[o.face].color}"></span>`
          + `<span class="op-name">${o.name}</span>`
          + `<span class="op-meta">${o.meta}</span></button>`).join('')
        : `<p class="op-empty">${retreat ? '自陣のエリアがない' : '敵陣のエリアがない'}</p>`;
      if (html !== orderHtml) battleOrderList.innerHTML = orderHtml = html;
    } else {
      orderHtml = '';
    }

    const o = next.outcome;
    if (o) {
      const text = $('#battleResultText');
      text.textContent = o.text;
      text.style.color = o.won ? F[factionOf(state.playerId)].color : '#ff7a7a';
      $('#battleResultSub').textContent = o.sub;
      if (!hadOutcome && next.position) sfx(o.won ? 'win' : 'lose');
    }
    battleResultBox.hidden = !(o && o.show);
  }

  // 並んでいる人を、戦っている2人の後ろに人数分描く
  let queueKey = '';
  function renderQueues() {
    const sides = battle.lines.map((line) => line.units.filter((u) => !u.fighting));
    const key = sides.map((list) => list.map((u) => u.id).join()).join('|');
    if (key === queueKey) return;
    queueKey = key;
    const COLS = 10;
    $('#queueLayer').innerHTML = sides.map((list, side) => {
      if (!list.length) return '';
      const dir = side ? -1 : 1;
      const front = side ? 378 : 182; // 戦っている2人のすぐ後ろ
      const people = list.map((u, n) => {
        const x = front - dir * (n % COLS) * 18;
        const y = 254 - Math.floor(n / COLS) * 29;
        const me = u.id === state.playerId;
        return `<g class="queue-man${me ? ' is-me' : ''}" transform="translate(${x} ${y})" fill="${F[u.f].color}">`
          + '<circle cy="-21" r="4.5"></circle><path d="M -6 -15 h 12 l -1 9 h -2 l -1 8 h -4 l -1 -8 h -2 z"></path>'
          + `${me ? '<text y="-29">YOU</text>' : ''}</g>`;
      }).join('');
      return `${people}<text class="queue-count" x="${side ? 470 : 90}" y="50" fill="${F[list[0].f].color}">待ち ${list.length}人</text>`;
    }).join('');
  }

  function renderBattle() {
    if (!battle) return;
    const enter = Math.min(1, (battle.intro || 0) / 0.6);
    const eased = 1 - Math.pow(1 - enter, 3);
    const view = battleViewPositions();
    renderQueues();
    const selfX = -150 + (view.sx + 150) * eased;
    const foeX = 710 + (view.fx - 710) * eased;
    const setUnit = (el, f, viewX) => {
      el.setAttribute('transform', `translate(${viewX.toFixed(1)} 0)`);
      el.classList.toggle('is-slow', f.slow);
      el.classList.toggle('is-down', f.hp <= 0);
      el.classList.toggle('is-entering', enter < 0.98);
    };
    setUnit($('#fSelf'), battle.self, selfX);
    setUnit($('#fFoe'), battle.foe, foeX);
    const pct = (f) => Math.max(0, Math.min(1, f.hp / f.maxHp)) * 100;
    $('#bbSelfFill').style.width = `${pct(battle.self)}%`;
    $('#bbFoeFill').style.width = `${pct(battle.foe)}%`;
    $('#bbSelfNum').textContent = `${Math.max(0, Math.ceil(battle.self.hp))} / ${battle.self.maxHp}`;
    $('#bbFoeNum').textContent = `${Math.max(0, Math.ceil(battle.foe.hp))} / ${battle.foe.maxHp}`;
  }

  /* ---------- input ---------- */
  const MOVE_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'w', 'a', 's', 'd', 'W', 'A', 'S', 'D'];

  function sendKeys() {
    const has = (...list) => list.some((k) => keys.has(k));
    const dx = (has('ArrowRight', 'd', 'D') ? 1 : 0) - (has('ArrowLeft', 'a', 'A') ? 1 : 0);
    const dy = (has('ArrowDown', 's', 'S') ? 1 : 0) - (has('ArrowUp', 'w', 'W') ? 1 : 0);
    if (`${dx},${dy}` === sentKeys) return;
    sentKeys = `${dx},${dy}`;
    send({ type: 'keys', dx, dy });
  }

  document.addEventListener('keydown', (e) => {
    if (MOVE_KEYS.includes(e.key)) {
      if (state && state.phase === 'playing') e.preventDefault();
      keys.add(e.key);
      sendKeys();
    }
    if (e.key === 'Escape') {
      if (battle && battle.orderKind) send({ type: 'orderOpen', kind: '' });
      else if (!helpScreen.hidden) openHelp(false);
      else if (battle) closeBattleScreen();
    }
  });
  document.addEventListener('keyup', (e) => { keys.delete(e.key); sendKeys(); });
  window.addEventListener('blur', () => { keys.clear(); sendKeys(); });

  function pointerToMap(ev) {
    const pt = mapEl.createSVGPoint();
    pt.x = ev.clientX;
    pt.y = ev.clientY;
    const ctm = mapEl.getScreenCTM();
    if (!ctm) return null;
    const p = pt.matrixTransform(ctm.inverse());
    return { x: clamp(p.x, 30, worldW - 30), y: clamp(p.y, 30, worldH - 30) };
  }

  const pointers = new Map(); // 押されている指・マウスボタン
  let gestured = false;       // 2本指操作をしたら、全部離すまで移動させない

  // クリック・タップ：戦闘の目印なら画面を開き、それ以外は移動の指示
  function orderAt(ev) {
    const p = pointerToMap(ev);
    if (!p) return;
    ensureAudio();
    const hit = battleAt(p);
    if (hit) {
      openBattle(hit);
      return;
    }
    send({ type: 'move', x: Math.round(p.x), y: Math.round(p.y) });
    sfx('click');
  }

  function pinchInfo() {
    const [a, b] = [...pointers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
  }

  mapScroll.addEventListener('pointerdown', (ev) => {
    if (!state || state.phase !== 'playing' || !state.units) return;
    if (ev.target.closest && ev.target.closest('button')) return;
    if (ev.button === 1) ev.preventDefault(); // 中ボタンの自動スクロールを止める
    const pan = ev.pointerType === 'mouse' && (ev.button === 1 || ev.button === 2);
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY, sx: ev.clientX, sy: ev.clientY, pan, drag: false });
    mapScroll.setPointerCapture(ev.pointerId);
    if (pointers.size >= 2) gestured = true; // 移動は指やボタンを離すまで待つ（ドラッグは視点移動）
  });

  mapScroll.addEventListener('pointermove', (ev) => {
    const pt = pointers.get(ev.pointerId);
    if (!pt || !state || state.phase !== 'playing' || !state.units) return;
    const prev = pointers.size >= 2 ? pinchInfo() : null;
    const dx = ev.clientX - pt.x;
    const dy = ev.clientY - pt.y;
    pt.x = ev.clientX;
    pt.y = ev.clientY;
    if (prev) {
      const now = pinchInfo();
      const factor = prev.d > 10 && now.d > 10 ? now.d / prev.d : 1;
      moveCamera(prev.x, prev.y, factor, now.x - prev.x, now.y - prev.y);
    } else if (pt.pan) {
      moveCamera(pt.x, pt.y, 1, dx, dy);
    } else if (pt.drag) {
      moveCamera(pt.x, pt.y, 1, dx, dy);
    } else if (Math.hypot(pt.x - pt.sx, pt.y - pt.sy) > 8) { // 少しのぶれはクリック扱い
      pt.drag = true;
      moveCamera(pt.x, pt.y, 1, pt.x - pt.sx, pt.y - pt.sy);
    }
  });

  function releasePointer(ev) {
    const pt = pointers.get(ev.pointerId);
    if (!pt) return;
    pointers.delete(ev.pointerId);
    const tap = ev.type === 'pointerup' && !pt.pan && !pt.drag && !gestured;
    if (tap && state && state.phase === 'playing') orderAt(ev);
    if (pointers.size === 0) gestured = false;
  }
  mapScroll.addEventListener('pointerup', releasePointer);
  mapScroll.addEventListener('pointercancel', releasePointer);
  mapScroll.addEventListener('lostpointercapture', releasePointer);

  mapScroll.addEventListener('wheel', (ev) => {
    if (!state || state.phase !== 'playing' || !state.units) return;
    ev.preventDefault();
    const unit = ev.deltaMode === 1 ? 16 : 1;
    const delta = clamp(ev.deltaY * unit, -120, 120);
    // トラックパッドのピンチは ctrlKey 付きの小さな値で届く
    moveCamera(ev.clientX, ev.clientY, Math.exp(-delta * (ev.ctrlKey ? 0.01 : 0.0018)));
  }, { passive: false });

  document.addEventListener('keydown', (e) => {
    if (!state || state.phase !== 'playing' || !state.units || battle || !helpScreen.hidden) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '+' || e.key === '=' || e.key === ';') zoomAtCenter(1.2);
    else if (e.key === '-') zoomAtCenter(1 / 1.2);
    else if (e.key === '0') { state.zoom = DEFAULT_ZOOM; setCameraMode('follow'); }
  });

  $('#zoomIn').addEventListener('click', () => zoomAtCenter(1.3));
  $('#zoomOut').addEventListener('click', () => zoomAtCenter(1 / 1.3));

  mapScroll.addEventListener('contextmenu', (e) => e.preventDefault());

  /* ---------- start screen ---------- */
  function renderFactionCards() {
    factionGrid.innerHTML = FACTIONS.map((f) => `
      <button class="faction-card ${f.id === chosen ? 'is-chosen' : ''}" type="button" data-f="${f.id}" ${isFull(f.id) ? 'disabled' : ''} style="--fc-color:${f.color}">
        <span class="fct-head">
          <span class="fct-dot" style="background:${f.color}"></span>
          <span class="fct-name">${f.name}</span>
          <span class="fct-perk">${isFull(f.id) ? '満員' : f.perk}${counts[f.id] ? `（${counts[f.id]}/${teamSize}人）` : ''}</span>
        </span>
        <span class="fct-weapon">${f.weapon.name}</span>
        <span class="fct-desc">${f.weapon.desc}</span>
        <span class="fct-stats">
          <span>体力 <b>${f.hp}</b></span>
          <span>攻撃 <b>${f.weapon.dmg}</b></span>
          <span>間合い <b>${f.weapon.range}</b></span>
          <span>防御 <b>${f.def}</b></span>
          <span>速度 <b>${f.spd}</b></span>
        </span>
      </button>`).join('');
  }

  factionGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-f]');
    if (!btn) return;
    chosen = btn.getAttribute('data-f');
    renderFactionCards();
    ensureAudio();
    sfx('click');
  });

  $('#startBtn').addEventListener('click', () => {
    ensureAudio();
    send({ type: 'join', faction: chosen });
  });

  $('#againBtn').addEventListener('click', () => {
    send({ type: 'quit' });
    backToStart();
  });

  $('#camBtn').addEventListener('click', () => {
    if (!state || !state.units) return;
    if (state.camera === 'follow') setCameraMode('overview');
    else {
      state.zoom = Math.max(1, state.zoom); // 引きすぎた状態のまま追従に戻らないように
      setCameraMode('follow');
    }
    sfx('click');
  });

  $('#soundBtn').addEventListener('click', (e) => {
    audio.on = !audio.on;
    e.currentTarget.setAttribute('aria-pressed', String(audio.on));
    e.currentTarget.textContent = audio.on ? '♪' : '×';
    if (audio.on) { ensureAudio(); sfx('click'); }
  });

  const rulesToggle = $('#rulesToggle');
  const rulesBox = $('#rulesBox');
  rulesToggle.addEventListener('click', () => {
    const open = rulesBox.hidden;
    rulesBox.hidden = !open;
    rulesToggle.setAttribute('aria-expanded', String(open));
    rulesToggle.textContent = open ? 'ルールを閉じる' : 'ルールを見る';
  });

  const helpBody = $('#helpBody');
  const rulesContent = $('#rulesContent');
  if (rulesContent) helpBody.innerHTML = rulesContent.innerHTML;

  function openHelp(open) {
    helpScreen.hidden = !open;
    if (!open) $('#helpBtn').focus();
  }
  document.querySelectorAll('.battle-moves button').forEach((btn) => {
    btn.addEventListener('click', () => send({ type: 'orderOpen', kind: btn.getAttribute('data-order') }));
  });
  $('#battleOrderClose').addEventListener('click', () => send({ type: 'orderOpen', kind: '' }));
  battleOrderList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-area]');
    if (!btn) return;
    send({ type: 'order', area: btn.getAttribute('data-area') });
    closeBattleScreen(); // 離脱したら地図に戻る
  });
  $('#battleExit').addEventListener('click', closeBattleScreen);
  $('#battleClose').addEventListener('click', closeBattleScreen);
  $('#helpBtn').addEventListener('click', () => openHelp(true));
  $('#helpClose').addEventListener('click', () => openHelp(false));
  helpScreen.addEventListener('click', (e) => { if (e.target === helpScreen) openHelp(false); });
  $('#resultRulesBtn').addEventListener('click', () => openHelp(true));

  $('#startBtn').disabled = true;
  netStatus.textContent = 'サーバーに接続しています…';
  connect();
  requestAnimationFrame(frame);
})();
