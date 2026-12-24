'use strict';
// 勢力・エリア定義と地図の生成（サーバー専用。クライアントには結果だけ送る）
  const DURATION = 180;
  const CAP_TIME = { na: 1.6, kyoten: 2.4, honkyo: 3.2 };
  const PRESENCE_PAD = 46;
  const TAKEDOWN_BONUS = 15;
  const RESPAWN = 5;

  const FACTIONS = [
    {
      id: 'street', name: 'ストリート派', tag: 'STREET', short: 'STR', color: '#ff6a2b', cssVar: '--street',
      perk: '機動力', perkDesc: '足が速く、近接火力が高い', home: 'yoyogi_park',
      hp: 130, def: 5, spd: 11.8,
      weapon: { name: '鉄パイプ', kind: 'melee', dmg: 15, range: 54, cd: 0.62, desc: '間合いに入れば一方的に殴れる近距離型。' },
    },
    {
      id: 'tech', name: 'テック派', tag: 'TECH', short: 'TEC', color: '#2fd4e6', cssVar: '--tech',
      perk: '情報戦', perkDesc: '遠距離から削るが打たれ弱い', home: 'stream',
      hp: 100, def: 2, spd: 9.3,
      weapon: { name: '監視ドローン', kind: 'beam', dmg: 8, range: 170, cd: 0.42, desc: '長い間合いで一方的に撃つ。近づかれると脆い。' },
    },
    {
      id: 'culture', name: 'カルチャー派', tag: 'CULTURE', short: 'CUL', color: '#b96bff', cssVar: '--culture',
      perk: '拡散', perkDesc: '範囲攻撃と減速で足を止める', home: 'maruyamacho',
      hp: 112, def: 3, spd: 10.2,
      weapon: { name: '音波スプレー', kind: 'aoe', dmg: 7, range: 96, cd: 0.58, slow: true, desc: '範囲内の敵をまとめて削り、動きを鈍らせる。' },
    },
  ];
  const F = Object.fromEntries(FACTIONS.map((f) => [f.id, f]));
  const FIDS = FACTIONS.map((f) => f.id);

  const AREA_TYPES = {
    na:     { key: 'na',     name: 'なわばり', value: 1, threshold: 1, r: 15 },
    kyoten: { key: 'kyoten', name: '拠点',     value: 2, threshold: 2, r: 30 },
    honkyo: { key: 'honkyo', name: '本拠地',   value: 3, threshold: 3, r: 38 },
  };

  const AREA_SEED = [
    { id: 'center', name: 'センター街', type: 'kyoten', gx: 3, gy: 4 },
    { id: 'stream', name: '渋谷ストリーム', type: 'honkyo', gx: 6, gy: 4, home: 'tech' },
    { id: 'maruyamacho', name: '円山町', type: 'honkyo', gx: 0, gy: 3, home: 'culture' },
    { id: 'scramble', name: 'スクランブル交差点', type: 'kyoten', gx: 4, gy: 4, label: 'スクランブル', value: 3 },
    { id: 'hachiko', name: 'ハチ公前', type: 'kyoten', gx: 3, gy: 5 },
    { id: 'shibuya_st', name: '渋谷駅', type: 'kyoten', gx: 4, gy: 5 },
    { id: 'dogenzaka', name: '道玄坂', type: 'kyoten', gx: 1, gy: 3 },
    { id: 'udagawa', name: '宇田川町', type: 'kyoten', gx: 1, gy: 4 },
    { id: 'jinnan', name: '神南', type: 'kyoten', gx: 3, gy: 2 },
    { id: 'koen_dori', name: '公園通り', type: 'kyoten', gx: 4, gy: 1 },
    { id: 'miyamasuzaka', name: '宮益坂', type: 'kyoten', gx: 5, gy: 3 },
    { id: 'hikarie', name: '渋谷ヒカリエ', type: 'kyoten', gx: 6, gy: 3 },
    { id: 'yoyogi_park', name: '代々木公園', type: 'honkyo', gx: 0, gy: 1, home: 'street' },
    { id: 'sakuragaoka', name: '桜丘', type: 'kyoten', gx: 5, gy: 6 },
    { id: 'okushibu', name: '奥渋', type: 'kyoten', gx: 1, gy: 0 },
    { id: 'uehara', name: '上原', type: 'na', gx: 0, gy: 0 },
    { id: 'kamiyama', name: '神山町', type: 'na', gx: 2, gy: 0 },
    { id: 'shoto', name: '松濤', type: 'na', gx: 3, gy: 0 },
    { id: 'yoyogi_koen_st', name: '代々木公園駅', type: 'na', gx: 0, gy: 2 },
    { id: 'udagawa_kami', name: '宇田川町上', type: 'na', gx: 1, gy: 1 },
    { id: 'dogenzaka_kami', name: '道玄坂上', type: 'na', gx: 2, gy: 1 },
    { id: 'bunka_mura', name: '文化村通り', type: 'na', gx: 1, gy: 2 },
    { id: 'organ_zaka', name: 'オルガン坂', type: 'na', gx: 2, gy: 3 },
    { id: 'spain_zaka', name: 'スペイン坂', type: 'na', gx: 3, gy: 3 },
    { id: 'center_east', name: 'センター街東', type: 'na', gx: 1, gy: 5 },
    { id: 'parco', name: '渋谷パルコ', type: 'na', gx: 2, gy: 5 },
    { id: 'shibuya109', name: '渋谷109', type: 'na', gx: 2, gy: 4 },
    { id: 'miyashita', name: '宮下公園', type: 'na', gx: 4, gy: 3 },
    { id: 'station_east', name: '渋谷駅東', type: 'na', gx: 7, gy: 4 },
    { id: 'station_south', name: '渋谷駅南', type: 'na', gx: 6, gy: 5 },
    { id: 'namikibashi', name: '並木橋', type: 'na', gx: 5, gy: 5 },
    { id: 'sakuragaoka_cho', name: '桜丘町', type: 'na', gx: 6, gy: 6 },
    { id: 'shinsen', name: '神泉町', type: 'na', gx: 0, gy: 4 },
    { id: 'uguisudani', name: '鶯谷町', type: 'na', gx: 0, gy: 5 },
    { id: 'hatsuyama', name: '鉢山町', type: 'na', gx: 0, gy: 6 },
    { id: 'nanpeidai', name: '南平台町', type: 'na', gx: 1, gy: 6 },
    { id: 'sarugaku', name: '猿楽町', type: 'na', gx: 1, gy: 7 },
    { id: 'daikanyama', name: '代官山', type: 'na', gx: 6, gy: 7 },
    { id: 'harajuku', name: '原宿駅', type: 'na', gx: 5, gy: 0 },
    { id: 'jingumae', name: '神宮前', type: 'na', gx: 6, gy: 0 },
    { id: 'kita_sando', name: '北参道', type: 'na', gx: 7, gy: 1 },
    { id: 'omotesando', name: '表参道', type: 'na', gx: 6, gy: 2 },
    { id: 'aoyama_gakuin', name: '青山学院', type: 'na', gx: 7, gy: 2 },
    { id: 'inokashira', name: '井の頭通り', type: 'na', gx: 2, gy: 6 },
    { id: 'tamagawa', name: '玉川通り', type: 'na', gx: 3, gy: 6 },
    { id: 'meiji', name: '明治通り', type: 'na', gx: 3, gy: 7 },
    { id: 'koshu', name: '甲州街道', type: 'na', gx: 4, gy: 6 },
    { id: 'roppongi', name: '六本木通り', type: 'na', gx: 7, gy: 7 },
    { id: 'nhk', name: 'NHK前', type: 'na', gx: 2, gy: 7 },
    { id: 'ebisu_nishi', name: '恵比寿西', type: 'na', gx: 4, gy: 7 },
    { id: 'scramble_sq', name: '渋谷スクランブルスクエア', type: 'kyoten', gx: 4, gy: 4, label: 'スクランブルSQ' },
    { id: 'mark_city', name: '渋谷マークシティ', type: 'kyoten', gx: 4, gy: 5, label: 'マークシティ' },
    { id: 'fukuras', name: '渋谷フクラス', type: 'kyoten', gx: 5, gy: 4 },
    { id: 'modi', name: '渋谷MODI', type: 'kyoten', gx: 4, gy: 3 },
    { id: 'tower_records', name: 'タワーレコード', type: 'kyoten', gx: 3, gy: 3 },
    { id: 'cat_street', name: 'キャットストリート', type: 'kyoten', gx: 6, gy: 6, label: 'キャットストリート' },
    { id: 'nonbei', name: 'のんべい横丁', type: 'kyoten', gx: 3, gy: 4 },
    { id: 'aoyama_dori', name: '青山通り', type: 'kyoten', gx: 7, gy: 3 },
    { id: 'ebisu_st', name: '恵比寿駅', type: 'kyoten', gx: 2, gy: 7 },
    { id: 'nakameguro', name: '中目黒駅', type: 'kyoten', gx: 0, gy: 7 },
    { id: 'tomigaya', name: '富ヶ谷', type: 'na', gx: 6, gy: 1 },
    { id: 'motoyoyogi', name: '元代々木', type: 'na', gx: 7, gy: 0 },
    { id: 'nishihara', name: '西原', type: 'na', gx: 6, gy: 0 },
    { id: 'sendagaya', name: '千駄ヶ谷', type: 'na', gx: 8, gy: 0 },
    { id: 'hatsudai', name: '初台', type: 'na', gx: 3, gy: 0 },
    { id: 'sasazuka', name: '笹塚', type: 'na', gx: 2, gy: 0 },
    { id: 'higashi', name: '東', type: 'na', gx: 7, gy: 7 },
    { id: 'ebisu_minami', name: '恵比寿南', type: 'na', gx: 3, gy: 8 },
    { id: 'ikejiri', name: '池尻大橋', type: 'na', gx: 0, gy: 6 },
    { id: 'wakabayashi', name: '若林', type: 'na', gx: 1, gy: 8 },
    { id: 'taishido', name: '太子堂', type: 'na', gx: 2, gy: 8 },
    { id: 'shimouma', name: '下馬', type: 'na', gx: 0, gy: 8 },
    { id: 'yoyogi', name: '代々木', type: 'na', gx: 6, gy: 0 },
    { id: 'yoyogi_kami', name: '代々木上原', type: 'na', gx: 0, gy: 0 },
    { id: 'nishibori', name: '西堀', type: 'na', gx: 1, gy: 2 },
    { id: 'jinnan_minami', name: '神南南', type: 'na', gx: 3, gy: 3 },
    { id: 'sakuragaoka_nishi', name: '桜丘西', type: 'na', gx: 5, gy: 6 },
    { id: 'shibuya_nishi', name: '渋谷西', type: 'na', gx: 3, gy: 4 },
    { id: 'shibuya_higashi', name: '渋谷東', type: 'na', gx: 5, gy: 5 },
    { id: 'dogenzaka_shita', name: '道玄坂下', type: 'na', gx: 1, gy: 5 },
    { id: 'udagawa_naka', name: '宇田川中', type: 'na', gx: 1, gy: 3 },
    { id: 'kamiyama_minami', name: '神山町南', type: 'na', gx: 2, gy: 2 },
    { id: 'shoto_kami', name: '松濤上', type: 'na', gx: 2, gy: 1 },
    { id: 'okushibu_kita', name: '奥渋北', type: 'na', gx: 0, gy: 1 },
    { id: 'yoyogi_koen_minami', name: '代々木公園南', type: 'na', gx: 4, gy: 0 },
    { id: 'harajuku_kita', name: '原宿北', type: 'na', gx: 7, gy: 1 },
    { id: 'jingumae_nishi', name: '神宮前西', type: 'na', gx: 8, gy: 1 },
    { id: 'omotesando_nishi', name: '表参道西', type: 'na', gx: 7, gy: 2 },
    { id: 'kita_sando_higashi', name: '北参道東', type: 'na', gx: 8, gy: 2 },
    { id: 'aoyama_minami', name: '青山南', type: 'na', gx: 8, gy: 4 },
    { id: 'sakura_terrace', name: '桜丘テラス', type: 'na', gx: 5, gy: 5 },
    { id: 'hatsuyama_kami', name: '鉢山上', type: 'na', gx: 0, gy: 5 },
    { id: 'nanpeidai_minami', name: '南平台南', type: 'na', gx: 1, gy: 6 },
    { id: 'sarugaku_nishi', name: '猿楽町西', type: 'na', gx: 1, gy: 4 },
    { id: 'daikanyama_kita', name: '代官山北', type: 'na', gx: 4, gy: 8 },
    { id: 'nakameguro_nishi', name: '中目黒西', type: 'na', gx: 0, gy: 7 },
    { id: 'ebisu_higashi', name: '恵比寿東', type: 'na', gx: 4, gy: 7 },
    { id: 'shinsen_higashi', name: '神泉町東', type: 'na', gx: 5, gy: 7 },
    { id: 'uguisudani_minami', name: '鶯谷町南', type: 'na', gx: 1, gy: 7 },
    { id: 'station_west', name: '渋谷駅西', type: 'na', gx: 3, gy: 5 },
  ];

  const hashStr = (str) => {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) % 9973;
    return h;
  };

  const MAP_POS = {
    center: [735, 470],
    stream: [900, 600],
    maruyamacho: [640, 560],
    scramble: [810, 520],
    hachiko: [780, 560],
    shibuya_st: [835, 545],
    dogenzaka: [700, 555],
    udagawa: [700, 455],
    jinnan: [770, 405],
    koen_dori: [725, 375],
    miyamasuzaka: [895, 465],
    hikarie: [930, 515],
    yoyogi_park: [675, 230],
    sakuragaoka: [855, 610],
    okushibu: [600, 405],
    uehara: [520, 290],
    kamiyama: [760, 330],
    shoto: [655, 345],
    yoyogi_koen_st: [730, 300],
    udagawa_kami: [680, 410],
    dogenzaka_kami: [670, 505],
    bunka_mura: [545, 455],
    organ_zaka: [585, 435],
    spain_zaka: [630, 480],
    center_east: [905, 420],
    parco: [715, 510],
    shibuya109: [765, 495],
    miyashita: [875, 530],
    station_east: [930, 565],
    station_south: [865, 585],
    namikibashi: [705, 600],
    sakuragaoka_cho: [815, 625],
    shinsen: [770, 650],
    uguisudani: [675, 580],
    hatsuyama: [665, 635],
    nanpeidai: [650, 525],
    sarugaku: [615, 505],
    daikanyama: [600, 650],
    harajuku: [960, 290],
    jingumae: [985, 360],
    kita_sando: [1010, 325],
    omotesando: [1025, 405],
    aoyama_gakuin: [1085, 455],
    inokashira: [790, 330],
    tamagawa: [600, 590],
    meiji: [830, 240],
    koshu: [560, 540],
    roppongi: [1140, 520],
    nhk: [850, 290],
    ebisu_nishi: [545, 650],
    scramble_sq: [845, 450],
    mark_city: [820, 600],
    fukuras: [885, 490],
    modi: [760, 410],
    tower_records: [735, 435],
    cat_street: [885, 650],
    nonbei: [755, 475],
    aoyama_dori: [1030, 500],
    ebisu_st: [640, 700],
    nakameguro: [575, 745],
    tomigaya: [870, 290],
    motoyoyogi: [925, 265],
    nishihara: [860, 190],
    sendagaya: [1000, 230],
    hatsudai: [610, 160],
    sasazuka: [525, 175],
    higashi: [930, 730],
    ebisu_minami: [690, 745],
    ikejiri: [475, 675],
    wakabayashi: [545, 785],
    taishido: [700, 790],
    shimouma: [505, 790],
    yoyogi: [805, 135],
    yoyogi_kami: [455, 245],
    nishibori: [625, 385],
    jinnan_minami: [755, 445],
    sakuragaoka_nishi: [820, 655],
    shibuya_nishi: [770, 555],
    shibuya_higashi: [885, 575],
    dogenzaka_shita: [665, 590],
    udagawa_naka: [660, 435],
    kamiyama_minami: [730, 365],
    shoto_kami: [690, 295],
    okushibu_kita: [580, 335],
    yoyogi_koen_minami: [760, 255],
    harajuku_kita: [955, 335],
    jingumae_nishi: [1005, 335],
    omotesando_nishi: [980, 435],
    kita_sando_higashi: [1055, 300],
    aoyama_minami: [1085, 535],
    sakura_terrace: [795, 645],
    hatsuyama_kami: [620, 630],
    nanpeidai_minami: [625, 565],
    sarugaku_nishi: [580, 470],
    daikanyama_kita: [650, 625],
    nakameguro_nishi: [535, 710],
    ebisu_higashi: [735, 720],
    shinsen_higashi: [820, 690],
    uguisudani_minami: [655, 650],
    station_west: [795, 585],
  };

  const POS_LIST = Object.values(MAP_POS);
  const POS_BOX = POS_LIST.reduce((b, p) => ({
    minX: Math.min(b.minX, p[0]), maxX: Math.max(b.maxX, p[0]),
    minY: Math.min(b.minY, p[1]), maxY: Math.max(b.maxY, p[1]),
  }), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity });
  const spreadPos = (p) => [
    270 + ((p[0] - POS_BOX.minX) / (POS_BOX.maxX - POS_BOX.minX)) * 1120,
    130 + ((p[1] - POS_BOX.minY) / (POS_BOX.maxY - POS_BOX.minY)) * 720,
  ];

  const AREAS = AREA_SEED.map((a) => {
    const t = AREA_TYPES[a.type];
    const raw = MAP_POS[a.id] || [140 + a.gx * 185, 100 + a.gy * 115];
    const p = spreadPos(raw);
    return {
      ...a,
      label: a.label || a.name,
      value: a.value != null ? a.value : t.value,
      threshold: a.threshold != null ? a.threshold : t.threshold,
      r: t.r,
      x: p[0],
      y: p[1],
    };
  });
  const AREA_BY_ID = Object.fromEntries(AREAS.map((a) => [a.id, a]));

  // keep real-world anchors but push labels apart so the map stays readable
  (function relaxAnchors() {
    const anchors = new Map(AREAS.map((a) => [a.id, { x: a.x, y: a.y }]));
    for (let iter = 0; iter < 360; iter++) {
      for (let i = 0; i < AREAS.length; i++) {
        for (let j = i + 1; j < AREAS.length; j++) {
          const a = AREAS[i];
          const b = AREAS[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d = Math.hypot(dx, dy) || 0.01;
          const minGap = a.r + b.r + 26;
          if (d >= minGap) continue;
          const push = (minGap - d) * 0.5;
          const ux = dx / d;
          const uy = dy / d;
          a.x -= ux * push;
          a.y -= uy * push;
          b.x += ux * push;
          b.y += uy * push;
        }
      }
      for (const a of AREAS) {
        const h = anchors.get(a.id);
        a.x += (h.x - a.x) * 0.035;
        a.y += (h.y - a.y) * 0.035;
        a.x = Math.max(120, Math.min(1480, a.x));
        a.y = Math.max(90, Math.min(880, a.y));
      }
    }
    for (const a of AREAS) {
      a.x = Math.round(a.x);
      a.y = Math.round(a.y);
    }
  })();

  const LINKS = [
    ['scramble', 'hachiko'], ['scramble', 'center'], ['scramble', 'shibuya_st'],
    ['center', 'parco'], ['maruyamacho', 'dogenzaka'], ['stream', 'station_east'],
    ['hikarie', 'shibuya_st'], ['miyamasuzaka', 'hikarie'], ['koen_dori', 'jinnan'],
    ['yoyogi_park', 'okushibu'], ['daikanyama', 'namikibashi'], ['center_east', 'shinsen'],
  ];

  const NEI = {};
  (function buildAdjacency() {
    const K = 3;
    const MAXD = 340;
    AREAS.forEach((a) => { NEI[a.id] = new Set(); });
    for (const a of AREAS) {
      const near = AREAS
        .filter((b) => b.id !== a.id)
        .map((b) => ({ id: b.id, d: Math.hypot(a.x - b.x, a.y - b.y) }))
        .sort((p, q) => p.d - q.d)
        .slice(0, K)
        .filter((o) => o.d <= MAXD);
      near.forEach((o) => { NEI[a.id].add(o.id); NEI[o.id].add(a.id); });
    }
    LINKS.forEach(([x, y]) => {
      if (NEI[x] && NEI[y]) { NEI[x].add(y); NEI[y].add(x); }
    });
    const seen = new Set();
    const comps = [];
    for (const a of AREAS) {
      if (seen.has(a.id)) continue;
      const stack = [a.id];
      const comp = [];
      seen.add(a.id);
      while (stack.length) {
        const id = stack.pop();
        comp.push(id);
        NEI[id].forEach((n) => { if (!seen.has(n)) { seen.add(n); stack.push(n); } });
      }
      comps.push(comp);
    }
    while (comps.length > 1) {
      let best = null;
      for (let i = 1; i < comps.length; i++) {
        for (const x of comps[0]) {
          for (const y of comps[i]) {
            const d = Math.hypot(AREA_BY_ID[x].x - AREA_BY_ID[y].x, AREA_BY_ID[x].y - AREA_BY_ID[y].y);
            if (!best || d < best.d) best = { x, y, d, i };
          }
        }
      }
      NEI[best.x].add(best.y);
      NEI[best.y].add(best.x);
      comps[0] = comps[0].concat(comps[best.i]);
      comps.splice(best.i, 1);
    }
  })();
  const nei = (id) => Array.from(NEI[id] || []);

  // エリア同士の間隔の倍率。道のつながりを決めた後に座標だけを広げる
  const WORLD_SCALE = 1.3;
  const WORLD_W = 1600 * WORLD_SCALE;
  const WORLD_H = 960 * WORLD_SCALE;
  for (const a of AREAS) {
    a.x = Math.round(a.x * WORLD_SCALE);
    a.y = Math.round(a.y * WORLD_SCALE);
  }

  const ROUTE_SEGMENTS = (() => {
    const seen = new Set();
    const list = [];
    for (const a of AREAS) {
      for (const nid of nei(a.id)) {
        const key = [a.id, nid].sort().join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        const b = AREA_BY_ID[nid];
        list.push({ key, a: a.id, b: b.id, ax: a.x, ay: a.y, bx: b.x, by: b.y });
      }
    }
    return list;
  })();

  const TEAM_SIZE = 30;
  const UNITS = FIDS.flatMap((f) => Array.from({ length: TEAM_SIZE }, (_, i) => ({ id: `${f}${i + 1}`, f, n: i + 1 })));
  const UIDS = UNITS.map((u) => u.id);

  module.exports = { WORLD_SCALE, WORLD_W, WORLD_H, TEAM_SIZE, UNITS, UIDS, DURATION, TAKEDOWN_BONUS, RESPAWN, PRESENCE_PAD, FACTIONS, F, FIDS, AREA_TYPES, AREAS, AREA_BY_ID, nei, ROUTE_SEGMENTS };
