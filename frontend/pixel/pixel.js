'use strict';

// ==================================================================
// 設定
// ==================================================================
const API = '/api';
const REFRESH_MS = 2000;
const T = 16; // 一格的像素大小（邏輯像素）
const ROOM_W = 12; // 每間房間佔的格數（含左邊共用的牆）
const COLS = 3; // 每組每排 3 間，一組共 6 間
const BLOCK_H = 22; // 一組的高度：上排房間 0–9、走廊 10–12、下排房間 13–22（第 22 列和下一組共用）
const CORRIDOR_W = 4; // 左側直走廊（含外牆）的寬度，用來連接每一組的橫走廊
const MARGIN = 5; // 房子四周的草地格數
const SPEED = 100; // 角色速度（邏輯像素 / 秒）
const REACH = 24; // 離電器多近可以操作

const NAME = { 'Air Conditioner': '冷氣', Refrigerator: '冰箱', Lights: '電燈', 'Washing Machine': '洗衣機', 'Water Heater': '熱水器', Oven: '烤箱' };
const ROOM = { 'Living Room A': '客廳 A', 'Living Room B': '客廳 B', 'Bedroom A': '臥室 A', 'Bedroom B': '臥室 B', Kitchen: '廚房', Bathroom: '浴室' };
const STATES = { off: '已關閉', on: '運作中', delayed: '已延後', reduced: '降載中', faulted: '故障' };
const ADJUST = { none: '不可調整', delay: '可延後', reduce: '可降載' };

// 房間裡放電器的位置（房間內的相對座標），沿著牆邊排，中間留給家具
const SLOTS = [
  [2, 1], [4, 1], [8, 1], [10, 1],
  [1, 3], [11, 3], [1, 5], [11, 5], [1, 7], [11, 7],
  [3, 8], [9, 8],
];

// 地板種類
const F = { GRASS: 0, WALL: 1, WOOD: 2, CARPET: 3, KITCHEN: 4, BATH: 5, LIGHTWOOD: 6, HALL: 7, DOOR: 8, PATH: 9, VOID: 10 };

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n) => (Number.isFinite(n) ? n.toLocaleString('zh-TW') : '—');
const roomName = (name) => ROOM[name] || name;
const applName = (name) => NAME[name] || name;

// ==================================================================
// 狀態
// ==================================================================
const canvas = $('world');
const ctx = canvas.getContext('2d');

const ui = {
  status: null,
  world: null,
  signature: '',
  player: { x: 0, y: 0, dir: 'down', moving: false, step: 0 },
  keys: new Set(),
  path: null,
  pathTarget: null, // 走到後要開啟的電器 id
  stuck: 0,
  cam: { x: 0, y: 0, ready: false },
  zoom: 3,
  nearId: null,
  hoverId: null,
  cardId: null,
  drawer: null,
  busy: false,
  offline: false,
  toastTimer: null,
  roomId: null,
};

// 固定的亂數：同一格每次畫出來都一樣
function rand(x, y, salt = 0) {
  let h = (x * 374761393 + y * 668265263 + salt * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// ==================================================================
// API
// ==================================================================
async function request(path, options = {}) {
  const res = await fetch(API + path, {
    ...options,
    headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    cache: 'no-store',
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    let msg = typeof data?.message === 'string' ? data.message : `操作失敗（${res.status}）`;
    if (Array.isArray(data?.details) && data.details.length) msg += '：' + data.details.join('、');
    throw new Error(msg);
  }
  return data;
}
const json = (method, data) => ({ method, body: JSON.stringify(data) });

// 送出操作前已在途的輪詢，不得用舊資料覆蓋操作或重置結果。
let statusVersion = 0;
async function refresh() {
  const version = statusVersion;
  try {
    const status = await request('/status');
    if (version !== statusVersion) return;
    applyStatus(status);
    setOffline(false);
  } catch {
    if (version === statusVersion) setOffline(true);
  }
}

// 執行操作：成功後用回傳的狀態（或重新抓）重畫整個畫面
async function perform(path, options, success) {
  if (ui.busy) return null;
  statusVersion++;
  ui.busy = true;
  document.body.classList.add('busy');
  try {
    const result = await request(path, options);
    const status = result && Array.isArray(result.appliances) && Array.isArray(result.rooms) ? result : await request('/status');
    applyStatus(status);
    setOffline(false);
    toast(success);
    if (ui.drawer === 'decisions') void renderDecisions();
    return result ?? true;
  } catch (err) {
    toast(err instanceof Error ? err.message : '操作失敗', true);
    return null;
  } finally {
    ui.busy = false;
    document.body.classList.remove('busy');
  }
}

function applyStatus(status) {
  ui.status = status;
  const sig = JSON.stringify([status.rooms.map((r) => [r.id, r.name]), status.appliances.map((a) => [a.id, a.roomId, a.name])]);
  if (sig !== ui.signature) {
    ui.signature = sig;
    buildWorld(status);
  }
  if (ui.cardId && !findAppliance(ui.cardId)) ui.cardId = null;
  renderHud();
  renderRoomPanel();
  renderCard();
}

function findAppliance(id) {
  return ui.status?.appliances.find((a) => a.id === id) || null;
}
function findRoom(id) {
  return ui.status?.rooms.find((r) => r.id === id) || null;
}

// ==================================================================
// 地圖
// ==================================================================
function roomKind(name) {
  const n = String(name).toLowerCase();
  if (/living|客廳/.test(n)) return 'living';
  if (/bed|臥/.test(n)) return 'bedroom';
  if (/kitchen|廚/.test(n)) return 'kitchen';
  if (/bath|浴|廁/.test(n)) return 'bathroom';
  return 'other';
}

function applianceKind(name) {
  const n = String(name).toLowerCase();
  if (/air ?con|冷氣|空調/.test(n)) return 'ac';
  if (/fridge|refrigerator|冰箱/.test(n)) return 'fridge';
  if (/light|lamp|燈/.test(n)) return 'lamp';
  if (/water heater|熱水/.test(n)) return 'heater';
  if (/oven|烤箱/.test(n)) return 'oven';
  if (/wash|洗衣/.test(n)) return 'washer';
  if (/tv|television|電視/.test(n)) return 'tv';
  if (/fan|風扇/.test(n)) return 'fan';
  return 'generic';
}

const FLOOR_OF = { living: F.WOOD, bedroom: F.CARPET, kitchen: F.KITCHEN, bathroom: F.BATH, other: F.LIGHTWOOD };

function buildWorld(status) {
  // 上排放客廳、廚房這類公共空間，下排放臥室、浴室；其他房間補到比較短的那一排
  const topRow = [], bottomRow = [];
  for (const room of [...status.rooms].sort((a, b) => a.id - b.id)) {
    const kind = roomKind(room.name);
    if (kind === 'living' || kind === 'kitchen') topRow.push(room);
    else if (kind === 'bedroom' || kind === 'bathroom') bottomRow.push(room);
    else (topRow.length <= bottomRow.length ? topRow : bottomRow).push(room);
  }
  // 每排滿 3 間就開新的一組，放在下面
  const blocks = Math.max(1, Math.ceil(Math.max(topRow.length, bottomRow.length) / COLS));
  const hw = CORRIDOR_W + COLS * ROOM_W; // 房子寬度（不含最右邊那道牆）
  const houseH = blocks * BLOCK_H + 1;
  const W = MARGIN * 2 + hw + 1;
  const H = MARGIN * 2 + houseH;
  const w = {
    W, H, blocks, hw, houseH,
    floor: new Uint8Array(W * H),
    solid: new Uint8Array(W * H),
    room: new Int32Array(W * H),
    kind: new Map(), // roomId → kind
    rooms: [], // { id, name, x0, y0, kind }
    decor: [],
    appl: new Map(), // applianceId → { tx, ty, kind }
    trees: [],
    spawn: { x: (MARGIN + 2) * T + 8, y: (MARGIN + 11) * T + 12 },
  };
  const idx = (x, y) => y * W + x;
  const set = (x, y, floor, solid, roomId = 0) => {
    w.floor[idx(x, y)] = floor;
    w.solid[idx(x, y)] = solid ? 1 : 0;
    w.room[idx(x, y)] = roomId;
  };

  // 先全部鋪草地，房子範圍先全部當牆
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) set(x, y, F.GRASS, false);
  const hx = MARGIN, hy = MARGIN;
  for (let y = hy; y < hy + houseH; y++) for (let x = hx; x <= hx + hw; x++) set(x, y, F.WALL, true);

  // 每一組的橫走廊
  for (let b = 0; b < blocks; b++) {
    const yb = hy + b * BLOCK_H;
    for (let y = yb + 10; y <= yb + 12; y++) for (let x = hx + 1; x < hx + hw; x++) set(x, y, F.HALL, false);
  }
  // 左側直走廊：從第一組的走廊通到最後一組的走廊
  for (let y = hy + 10; y <= hy + (blocks - 1) * BLOCK_H + 12; y++) for (let x = hx + 1; x < hx + CORRIDOR_W; x++) set(x, y, F.HALL, false);

  // 房間：第 k 間放在第 floor(k/3) 組、第 k%3 欄，上排或下排由房間類型決定
  for (let i = 0; i < blocks * COLS * 2; i++) {
    const top = i % 2 === 0;
    const k = Math.floor(i / 2);
    const room = (top ? topRow : bottomRow)[k];
    const yb = hy + Math.floor(k / COLS) * BLOCK_H;
    const x0 = hx + CORRIDOR_W + (k % COLS) * ROOM_W;
    const y0 = yb + (top ? 0 : 13);
    if (!room) {
      // 沒有房間的位置畫成空地（不能走）
      for (let y = y0 + 1; y <= y0 + 8; y++) for (let x = x0 + 1; x <= x0 + 11; x++) set(x, y, F.VOID, true);
      continue;
    }
    const kind = roomKind(room.name);
    w.kind.set(room.id, kind);
    w.rooms.push({ id: room.id, name: room.name, x0, y0, kind, top });
    for (let y = y0 + 1; y <= y0 + 8; y++) for (let x = x0 + 1; x <= x0 + 11; x++) set(x, y, FLOOR_OF[kind], false, room.id);
    const doorY = top ? y0 + 9 : y0;
    for (let x = x0 + 5; x <= x0 + 7; x++) set(x, doorY, F.DOOR, false, 0);
    placeDecor(w, kind, x0, y0, set);
  }

  // 大門和門外的小路
  set(hx, hy + 11, F.DOOR, false);
  for (let x = 0; x < hx; x++) set(x, hy + 11, F.PATH, false);

  // 電器
  const byRoom = new Map();
  for (const a of [...status.appliances].sort((p, q) => p.id - q.id)) {
    if (!byRoom.has(a.roomId)) byRoom.set(a.roomId, []);
    byRoom.get(a.roomId).push(a);
  }
  for (const r of w.rooms) {
    (byRoom.get(r.id) || []).slice(0, SLOTS.length).forEach((a, i) => {
      const tx = r.x0 + SLOTS[i][0];
      const ty = r.y0 + SLOTS[i][1];
      w.appl.set(a.id, { tx, ty, kind: applianceKind(a.name), roomId: r.id });
      w.solid[idx(tx, ty)] = 1;
    });
  }

  // 樹：種在草地上，避開大門前的小路
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (w.floor[idx(x, y)] !== F.GRASS) continue;
      const nearHouse = x >= hx - 1 && x <= hx + hw + 1 && y >= hy - 1 && y <= hy + houseH;
      const nearPath = Math.abs(y - (hy + 11)) <= 1 && x < hx;
      if (nearHouse || nearPath) continue;
      const border = x === 0 || y === 0 || x === W - 1 || y === H - 1;
      if (border || rand(x, y, 7) < 0.12) {
        w.trees.push({ x, y });
        w.solid[idx(x, y)] = 1;
      }
    }
  }

  ui.world = w;
  w.staticCanvas = renderStatic(w);

  // 角色若站在不能走的地方（例如房間被刪），送回大門口
  const p = ui.player;
  if (!ui.cam.ready || collides(p.x, p.y)) {
    p.x = w.spawn.x;
    p.y = w.spawn.y;
  }
  ui.path = null;
}

// 家具：都放在房間中間（相對座標 x 3–9、y 3–6），四周留一圈走道
function placeDecor(w, kind, x0, y0, set) {
  const add = (item) => {
    w.decor.push({ ...item, x: x0 + item.x, y: y0 + item.y });
    if (item.solid) {
      for (let y = 0; y < item.h; y++) for (let x = 0; x < item.w; x++) w.solid[(y0 + item.y + y) * w.W + x0 + item.x + x] = 1;
    }
  };
  if (kind === 'living') {
    add({ type: 'rug', x: 3, y: 3, w: 7, h: 4, color: '#b5523b' });
    add({ type: 'table', x: 5, y: 4, w: 3, h: 1, solid: true });
    add({ type: 'sofa', x: 4, y: 6, w: 5, h: 1, solid: true });
    add({ type: 'plant', x: 9, y: 3, w: 1, h: 1, solid: true });
  } else if (kind === 'bedroom') {
    add({ type: 'bed', x: 3, y: 3, w: 2, h: 3, solid: true });
    add({ type: 'nightstand', x: 5, y: 3, w: 1, h: 1, solid: true });
    add({ type: 'rug', x: 6, y: 4, w: 4, h: 3, color: '#7d6bb3' });
    add({ type: 'desk', x: 7, y: 3, w: 2, h: 1, solid: true });
  } else if (kind === 'kitchen') {
    add({ type: 'counter', x: 3, y: 3, w: 7, h: 1, solid: true });
    add({ type: 'dining', x: 5, y: 5, w: 3, h: 2, solid: true });
  } else if (kind === 'bathroom') {
    add({ type: 'tub', x: 3, y: 3, w: 3, h: 2, solid: true });
    add({ type: 'sink', x: 8, y: 3, w: 1, h: 1, solid: true });
    add({ type: 'toilet', x: 9, y: 3, w: 1, h: 1, solid: true });
    add({ type: 'rug', x: 5, y: 6, w: 3, h: 1, color: '#5aa3a8' });
  } else {
    add({ type: 'rug', x: 4, y: 4, w: 5, h: 2, color: '#a08350' });
    add({ type: 'shelf', x: 6, y: 3, w: 3, h: 1, solid: true });
    add({ type: 'plant', x: 3, y: 3, w: 1, h: 1, solid: true });
  }
}

// ==================================================================
// 靜態畫面（地板、牆、家具、樹）：地圖變動時才重畫一次
// ==================================================================
const WALLPAPER = { living: '#efe0c8', bedroom: '#dfe1f2', kitchen: '#f1ecd6', bathroom: '#dceff0', other: '#ece2cf', hall: '#e9dfcf' };

function renderStatic(w) {
  const c = document.createElement('canvas');
  c.width = w.W * T;
  c.height = w.H * T;
  const g = c.getContext('2d');
  const r = (x, y, ww, hh, color) => { g.fillStyle = color; g.fillRect(x, y, ww, hh); };

  for (let ty = 0; ty < w.H; ty++) {
    for (let tx = 0; tx < w.W; tx++) {
      const f = w.floor[ty * w.W + tx];
      const px = tx * T, py = ty * T;
      switch (f) {
        case F.GRASS: {
          r(px, py, T, T, '#6aa84f');
          for (let i = 0; i < 6; i++) {
            const gx = Math.floor(rand(tx, ty, i) * 15), gy = Math.floor(rand(tx, ty, i + 9) * 15);
            r(px + gx, py + gy, 1, 2, rand(tx, ty, i + 20) < 0.5 ? '#5a9443' : '#7cbc5e');
          }
          if (rand(tx, ty, 3) < 0.06) {
            const fx = px + 4 + Math.floor(rand(tx, ty, 4) * 8), fy = py + 4 + Math.floor(rand(tx, ty, 5) * 8);
            const petal = ['#ffd6e7', '#fff2a8', '#ffffff'][Math.floor(rand(tx, ty, 6) * 3)];
            r(fx - 1, fy, 3, 1, petal); r(fx, fy - 1, 1, 3, petal); r(fx, fy, 1, 1, '#f0a030');
          }
          break;
        }
        case F.PATH:
          r(px, py, T, T, '#cdb98f');
          r(px + 2, py + 3, 5, 4, '#bba77c'); r(px + 9, py + 9, 5, 4, '#bba77c'); r(px + 10, py + 2, 3, 3, '#d9c7a0');
          break;
        case F.WOOD:
        case F.LIGHTWOOD: {
          const base = f === F.WOOD ? '#c08a5b' : '#d9bf93';
          const line = f === F.WOOD ? '#a67449' : '#c2a477';
          r(px, py, T, T, base);
          for (let i = 0; i < 4; i++) {
            r(px, py + i * 4 + 3, T, 1, line);
            const seam = (Math.floor(rand(tx, ty, i) * 12) + (i % 2) * 6) % 16;
            r(px + seam, py + i * 4, 1, 3, line);
          }
          break;
        }
        case F.CARPET:
          r(px, py, T, T, '#9fb0d6');
          for (let i = 0; i < 8; i++) r(px + ((i * 5 + ty * 3) % 16), py + ((i * 7 + tx) % 16), 1, 1, '#8c9dc4');
          break;
        case F.KITCHEN:
          for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) r(px + x * 8, py + y * 8, 8, 8, (x + y) % 2 ? '#d8ceb2' : '#f0e9d6');
          break;
        case F.BATH:
          r(px, py, T, T, '#bfe3e6');
          r(px, py + 7, T, 1, '#9fcfd4'); r(px + 7, py, 1, T, '#9fcfd4');
          r(px, py + 15, T, 1, '#9fcfd4'); r(px + 15, py, 1, T, '#9fcfd4');
          break;
        case F.HALL:
          r(px, py, T, T, '#ddd2bf');
          r(px, py + 15, T, 1, '#cbbfa9'); r(px + 15, py, 1, T, '#cbbfa9');
          break;
        case F.DOOR:
          r(px, py, T, T, '#c9a77a');
          r(px + 1, py + 1, 14, 14, '#d8b98d');
          r(px, py + 7, T, 2, '#a8835a');
          break;
        case F.VOID:
          r(px, py, T, T, '#3a3346');
          break;
        case F.WALL:
          drawWall(g, w, tx, ty);
          break;
      }
    }
  }

  // 走廊上的長地毯與大門地墊
  const hx = MARGIN, hy = MARGIN;
  const runnerBottom = (hy + (w.blocks - 1) * BLOCK_H + 11) * T + 13;
  r((hx + 2) * T + 3, (hy + 11) * T + 3, 10, runnerBottom - (hy + 11) * T - 3, '#8a4f3c');
  r((hx + 2) * T + 5, (hy + 11) * T + 5, 6, runnerBottom - (hy + 11) * T - 7, '#a8644c');
  for (let b = 0; b < w.blocks; b++) {
    const y = (hy + b * BLOCK_H + 11) * T;
    r((hx + 2) * T + 3, y + 3, (w.hw - 3) * T - 3, 10, '#8a4f3c');
    r((hx + 2) * T + 5, y + 5, (w.hw - 3) * T - 7, 6, '#a8644c');
  }
  r(hx * T + 2, (hy + 11) * T + 2, 12, 12, '#6b8f4e');

  for (const d of w.decor) drawDecor(g, d);
  for (const t of w.trees) drawTree(g, t.x * T, t.y * T, rand(t.x, t.y, 11));
  return c;
}

function drawWall(g, w, tx, ty) {
  const px = tx * T, py = ty * T;
  const below = ty + 1 < w.H ? w.floor[(ty + 1) * w.W + tx] : F.GRASS;
  const isWallBelow = below === F.WALL || below === F.VOID || below === F.GRASS;
  g.fillStyle = '#5b4a6b';
  g.fillRect(px, py, T, T);
  g.fillStyle = '#4b3c5a';
  g.fillRect(px, py + 15, T, 1);
  g.fillRect(px + 15, py, 1, T);
  if (!isWallBelow) {
    // 牆的正面（3/4 視角）：壁紙＋踢腳板
    const roomId = w.room[(ty + 1) * w.W + tx];
    const kind = roomId ? w.kind.get(roomId) : 'hall';
    g.fillStyle = WALLPAPER[kind] || WALLPAPER.hall;
    g.fillRect(px, py + 5, T, 11);
    g.fillStyle = 'rgba(0,0,0,.06)';
    for (let x = 0; x < T; x += 4) g.fillRect(px + x, py + 5, 1, 9);
    g.fillStyle = '#8a6f55';
    g.fillRect(px, py + 14, T, 2);
    g.fillStyle = '#3f3150';
    g.fillRect(px, py + 4, T, 1);
  }
}

function drawTree(g, x, y, v) {
  const r = (a, b, c, d, color) => { g.fillStyle = color; g.fillRect(x + a, y + b, c, d); };
  r(3, 13, 10, 3, 'rgba(0,0,0,.2)');
  r(6, 10, 4, 5, '#7a5232');
  const leaf = v < 0.5 ? '#3f7d3a' : '#4a8a3c';
  r(2, 2, 12, 9, leaf); r(4, 0, 8, 12, leaf); r(1, 4, 14, 5, leaf);
  r(4, 2, 4, 3, '#5fa34e'); r(9, 5, 3, 2, '#5fa34e');
  r(2, 9, 12, 2, '#336a30');
}

function drawDecor(g, d) {
  const x = d.x * T, y = d.y * T, W = d.w * T, H = d.h * T;
  const r = (a, b, c, e, color) => { g.fillStyle = color; g.fillRect(x + a, y + b, c, e); };
  switch (d.type) {
    case 'rug':
      r(2, 2, W - 4, H - 4, d.color);
      r(4, 4, W - 8, H - 8, 'rgba(255,255,255,.15)');
      r(6, 6, W - 12, H - 12, d.color);
      break;
    case 'sofa':
      r(0, 2, W, 14, '#3d6f8f'); r(0, 0, W, 6, '#2f5a76'); r(0, 2, 4, 14, '#2f5a76'); r(W - 4, 2, 4, 14, '#2f5a76');
      for (let i = 1; i < d.w; i++) r(i * T, 7, 1, 7, '#2f5a76');
      r(0, 15, W, 1, 'rgba(0,0,0,.3)');
      break;
    case 'table':
      r(1, 3, W - 2, 10, '#8a5a36'); r(2, 4, W - 4, 7, '#a06a40'); r(W / 2 - 3, 5, 6, 4, '#f2efe6');
      break;
    case 'plant':
      r(4, 10, 8, 6, '#b5764a'); r(5, 9, 6, 2, '#8f5a36');
      r(3, 2, 10, 8, '#4f9a45'); r(6, 0, 4, 4, '#5fb052'); r(1, 5, 4, 3, '#4f9a45'); r(11, 4, 4, 3, '#4f9a45');
      break;
    case 'bed':
      r(0, 0, W, H, '#7a5232'); r(2, 2, W - 4, H - 3, '#f4f1e8');
      r(4, 4, 10, 6, '#ffffff'); r(18, 4, 10, 6, '#ffffff');
      r(2, 14, W - 4, H - 16, '#d96c6c'); r(2, 14, W - 4, 2, '#b85454');
      break;
    case 'nightstand':
    case 'desk':
      r(1, 2, W - 2, 12, '#8a5a36'); r(2, 3, W - 4, 4, '#a06a40'); r(W / 2 - 1, 9, 2, 2, '#e8c070');
      if (d.type === 'desk') { r(4, -2, 8, 6, '#2b2f45'); r(5, -1, 6, 4, '#6cc4ff'); }
      break;
    case 'counter':
      r(0, -4, W, 20, '#9c9488'); r(0, -4, W, 6, '#d9d4cb');
      for (let i = 0; i < d.w; i++) r(i * T + 4, 6, 8, 1, '#7d766b');
      r(T * 2 + 3, -3, 10, 4, '#a9b7c6'); // 水槽
      break;
    case 'dining':
      r(0, 2, W, H - 4, '#8a5a36'); r(1, 3, W - 2, H - 7, '#a87447');
      r(6, -2, 6, 4, '#c9a06a'); r(W - 12, -2, 6, 4, '#c9a06a'); r(6, H - 2, 6, 4, '#c9a06a'); r(W - 12, H - 2, 6, 4, '#c9a06a');
      r(W / 2 - 3, H / 2 - 4, 6, 6, '#f2efe6');
      break;
    case 'tub':
      r(0, 0, W, H, '#e9eef2'); r(3, 3, W - 6, H - 6, '#9fd8f0'); r(5, 5, 6, 3, '#c4ecfb'); r(W - 6, 2, 3, 3, '#a9b7c6');
      break;
    case 'sink':
      r(1, 0, 14, 12, '#e9eef2'); r(3, 3, 10, 6, '#b8dbe8'); r(7, 0, 2, 3, '#a9b7c6'); r(4, -6, 8, 6, '#c7e6f2');
      break;
    case 'toilet':
      r(3, 0, 10, 5, '#e9eef2'); r(2, 5, 12, 9, '#f4f6f8'); r(4, 7, 8, 5, '#dde4ea');
      break;
    case 'shelf':
      r(0, -6, W, 20, '#7a5232'); r(2, -4, W - 4, 4, '#5d3e25'); r(2, 3, W - 4, 4, '#5d3e25');
      ['#d96c6c', '#6cc4ff', '#ffcd4b', '#5fd38d'].forEach((col, i) => r(4 + i * 9, -4, 4, 4, col));
      break;
  }
}

// ==================================================================
// 電器與角色（每一格動畫都要重畫）
// ==================================================================
function drawAppliance(g, a, pos, t) {
  const x = pos.tx * T, y = pos.ty * T;
  const r = (dx, dy, w, h, color) => { g.fillStyle = color; g.fillRect(x + dx, y + dy, w, h); };
  const on = a.state === 'on' || a.state === 'reduced';
  const faulted = a.state === 'faulted';
  const blink = Math.floor(t * 4) % 2 === 0;

  r(1, 14, 14, 2, 'rgba(0,0,0,.22)');
  switch (pos.kind) {
    case 'fridge':
      r(2, -9, 12, 24, '#5c6b7a'); r(3, -8, 10, 22, '#eef2f5'); r(3, -1, 10, 1, '#9aa7b5');
      r(11, -6, 1, 4, '#9aa7b5'); r(11, 2, 1, 6, '#9aa7b5');
      r(4, -7, 2, 1, on ? '#5fd38d' : '#64748b');
      break;
    case 'ac': {
      r(2, -7, 12, 22, '#5c6b7a'); r(3, -6, 10, 20, '#f4f6f8');
      for (let i = 0; i < 4; i++) r(4, 4 + i * 2, 8, 1, '#b8c2cc');
      r(5, -4, 6, 3, on ? '#1f3b57' : '#4b5563');
      if (on) {
        r(6, -3, 1, 1, '#6cc4ff'); r(8, -3, 2, 1, a.state === 'reduced' ? '#ffa24c' : '#6cc4ff');
        const n = a.state === 'reduced' ? 2 : 4;
        for (let i = 0; i < n; i++) {
          const phase = (t * 1.2 + i / n) % 1;
          r(3 + i * 3, 15 + Math.floor(phase * 10), 2, 1, `rgba(140,210,255,${1 - phase})`);
        }
      }
      break;
    }
    case 'lamp':
      r(4, 13, 8, 2, '#5d4a38'); r(7, -2, 2, 15, '#6b5a48');
      r(3, -8, 10, 6, '#8a6f45'); r(4, -7, 8, 5, on ? '#fff1a8' : '#d8cfae');
      if (on) r(5, -6, 3, 2, '#ffffff');
      break;
    case 'heater':
      r(3, -7, 10, 21, '#7d8a99'); r(4, -6, 8, 19, '#d9dde3'); r(4, -2, 8, 2, '#d96c6c');
      r(6, 4, 4, 4, '#2b2f45'); r(7, 5, 2, 2, on ? '#ff6b6b' : '#64748b');
      if (on) {
        for (let i = 0; i < 3; i++) {
          const phase = (t * 0.8 + i / 3) % 1;
          r(5 + i * 3, -9 - Math.floor(phase * 8), 1, 2, `rgba(255,255,255,${0.8 * (1 - phase)})`);
        }
      }
      break;
    case 'oven':
      r(1, 0, 14, 15, '#1f2430'); r(2, 1, 12, 13, '#3a4150');
      r(3, 2, 2, 2, '#9aa7b5'); r(7, 2, 2, 2, '#9aa7b5'); r(11, 2, 2, 2, '#9aa7b5');
      r(3, 6, 10, 6, '#111318');
      if (on) {
        const flick = Math.floor(t * 6) % 2 ? '#f59e0b' : '#fbbf24';
        r(4, 7, 8, 4, flick); r(4, 10, 8, 1, '#ef4444');
      }
      break;
    case 'washer': {
      r(1, -1, 14, 16, '#7d8a99'); r(2, 0, 12, 14, '#f1f5f9'); r(3, 1, 4, 1, '#94a3b8'); r(11, 1, 2, 1, on ? '#5fd38d' : '#64748b');
      r(4, 4, 8, 8, '#94a3b8'); r(5, 5, 6, 6, '#93c5fd');
      if (on) {
        const ang = t * 8;
        r(7 + Math.round(Math.cos(ang) * 2), 7 + Math.round(Math.sin(ang) * 2), 2, 2, '#ffffff');
      }
      break;
    }
    case 'tv':
      r(1, -4, 14, 12, '#1f2430'); r(2, -3, 12, 9, on ? '#6cc4ff' : '#2b3040'); r(5, 8, 6, 6, '#3a4150');
      break;
    case 'fan': {
      r(7, 4, 2, 10, '#6b7280'); r(4, 13, 8, 2, '#4b5563'); r(3, -6, 10, 10, '#cbd5e1');
      const spin = on ? Math.floor(t * 10) % 2 : 0;
      if (spin) { r(7, -5, 2, 8, '#64748b'); r(4, -2, 8, 2, '#64748b'); } else { r(5, -4, 2, 2, '#64748b'); r(9, -4, 2, 2, '#64748b'); r(5, 0, 2, 2, '#64748b'); r(9, 0, 2, 2, '#64748b'); }
      break;
    }
    default:
      r(2, 0, 12, 15, '#4b5563'); r(3, 1, 10, 13, '#9aa7b5'); r(4, 3, 8, 5, on ? '#5fd38d' : '#2b3040');
  }

  if (faulted) {
    if (blink) { g.fillStyle = 'rgba(255,60,60,.35)'; g.fillRect(x, y - 10, T, 26); }
    const sx = Math.floor(rand(Math.floor(t * 8), pos.tx, 2) * 12);
    r(2 + sx, -4 + Math.floor(rand(Math.floor(t * 8), pos.ty, 3) * 10), 2, 2, '#fff36b');
  }
}

// 狀態泡泡：延後、降載、故障、優先
function drawBadges(g, a, pos, t) {
  const x = pos.tx * T, y = pos.ty * T - 22;
  const bob = Math.round(Math.sin(t * 3) * 1);
  const bubble = (bx, color, icon) => {
    const by = y + bob;
    g.fillStyle = '#1b1d2a'; g.fillRect(bx - 1, by - 1, 11, 11); g.fillRect(bx + 3, by + 10, 3, 2);
    g.fillStyle = color; g.fillRect(bx, by, 9, 9);
    g.fillStyle = '#1b1d2a';
    icon(bx, by);
  };
  const icons = [];
  if (a.state === 'delayed') icons.push(['#6cc4ff', (bx, by) => { g.fillRect(bx + 4, by + 2, 1, 4); g.fillRect(bx + 4, by + 5, 3, 1); }]);
  if (a.state === 'reduced') icons.push(['#ffa24c', (bx, by) => { g.fillRect(bx + 2, by + 3, 5, 1); g.fillRect(bx + 3, by + 4, 3, 1); g.fillRect(bx + 4, by + 5, 1, 1); }]);
  if (a.state === 'faulted') icons.push(['#ff6b6b', (bx, by) => { g.fillRect(bx + 4, by + 1, 1, 5); g.fillRect(bx + 4, by + 7, 1, 1); }]);
  if (a.priorityOrder != null) icons.push(['#ffcd4b', (bx, by) => { g.fillRect(bx + 4, by + 1, 1, 7); g.fillRect(bx + 1, by + 4, 7, 1); g.fillRect(bx + 3, by + 3, 3, 3); }]);
  icons.forEach(([color, icon], i) => bubble(x + 3 + (i - (icons.length - 1) / 2) * 12, color, icon));
}

function drawPlayer(g, p, t) {
  const x = Math.round(p.x), y = Math.round(p.y);
  const frame = p.moving ? Math.floor(p.step * 8) % 4 : 0;
  const bob = frame === 1 || frame === 3 ? -1 : 0;
  const r = (dx, dy, w, h, color) => { g.fillStyle = color; g.fillRect(x + dx, y + dy + bob, w, h); };
  g.fillStyle = 'rgba(0,0,0,.25)'; g.fillRect(x - 5, y - 1, 10, 2);

  const skin = '#f2c49b', hair = '#3b2a20', shirt = '#4f7cff', pants = '#2b3555', shoe = '#1b1d2a';
  // 腳
  const legL = frame === 1 ? -1 : 0, legR = frame === 3 ? -1 : 0;
  if (p.dir === 'left' || p.dir === 'right') {
    const front = frame === 1 ? 2 : frame === 3 ? -2 : 0;
    r(-3 + front, -6, 3, 5, pants); r(0 - front, -6, 3, 5, pants);
    r(-3 + front, -2, 3, 1, shoe); r(0 - front, -2, 3, 1, shoe);
  } else {
    r(-4, -6 + legL, 3, 5 - legL, pants); r(1, -6 + legR, 3, 5 - legR, pants);
    r(-4, -2, 3, 1, shoe); r(1, -2, 3, 1, shoe);
  }
  // 身體與手
  r(-5, -12, 10, 7, shirt); r(-5, -12, 10, 1, '#6b93ff');
  if (p.dir === 'left') r(-2, -10, 3, 5, skin);
  else if (p.dir === 'right') r(-1, -10, 3, 5, skin);
  else { r(-7, -11, 2, 5, skin); r(5, -11, 2, 5, skin); }
  // 頭
  r(-5, -20, 10, 8, skin);
  r(-5, -21, 10, 3, hair);
  if (p.dir === 'up') r(-5, -20, 10, 7, hair);
  else if (p.dir === 'left') { r(1, -20, 4, 5, hair); r(-4, -16, 1, 2, '#1b1d2a'); }
  else if (p.dir === 'right') { r(-5, -20, 4, 5, hair); r(3, -16, 1, 2, '#1b1d2a'); }
  else { r(-5, -20, 1, 4, hair); r(4, -20, 1, 4, hair); r(-3, -16, 1, 2, '#1b1d2a'); r(2, -16, 1, 2, '#1b1d2a'); r(-1, -13, 2, 1, '#d99a7a'); }
}

// ==================================================================
// 移動與碰撞
// ==================================================================
function solidAt(tx, ty) {
  const w = ui.world;
  if (!w || tx < 0 || ty < 0 || tx >= w.W || ty >= w.H) return true;
  return w.solid[ty * w.W + tx] === 1;
}

// 角色的碰撞範圍是腳底的小方塊
function collides(x, y) {
  const pts = [[x - 4, y - 5], [x + 3, y - 5], [x - 4, y - 1], [x + 3, y - 1]];
  return pts.some(([px, py]) => solidAt(Math.floor(px / T), Math.floor(py / T)));
}

function tryMove(dx, dy) {
  const p = ui.player;
  let moved = false;
  if (dx && !collides(p.x + dx, p.y)) { p.x += dx; moved = true; }
  if (dy && !collides(p.x, p.y + dy)) { p.y += dy; moved = true; }
  return moved;
}

// 點地圖時用 BFS 找路（四方向）
function findPath(sx, sy, goals) {
  const w = ui.world;
  const goalSet = new Set(goals.map(([x, y]) => y * w.W + x));
  const start = sy * w.W + sx;
  const prev = new Int32Array(w.W * w.H).fill(-2);
  prev[start] = -1;
  const queue = [start];
  for (let qi = 0; qi < queue.length; qi++) {
    const cur = queue[qi];
    if (goalSet.has(cur)) {
      const path = [];
      for (let n = cur; n !== -1; n = prev[n]) path.push([n % w.W, Math.floor(n / w.W)]);
      return path.reverse();
    }
    const cx = cur % w.W, cy = Math.floor(cur / w.W);
    for (const [ddx, ddy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + ddx, ny = cy + ddy;
      if (solidAt(nx, ny)) continue;
      const ni = ny * w.W + nx;
      if (prev[ni] !== -2) continue;
      prev[ni] = cur;
      queue.push(ni);
    }
  }
  return null;
}

function walkToTile(tx, ty, applianceId = null) {
  const p = ui.player;
  const sx = Math.floor(p.x / T), sy = Math.floor((p.y - 3) / T);
  let path;
  if (applianceId == null) {
    path = findPath(sx, sy, [[tx, ty]]);
  } else {
    // 優先站在電器旁邊；站在正下方會把電器擋住，只有繞太遠時才站下面
    const open = (list) => list.filter(([x, y]) => !solidAt(x, y));
    const side = findPath(sx, sy, open([[tx + 1, ty], [tx - 1, ty]]));
    const other = findPath(sx, sy, open([[tx, ty + 1], [tx, ty - 1]]));
    path = side && (!other || side.length <= other.length + 4) ? side : other;
  }
  if (!path) { toast('走不到那裡', true); return; }
  ui.path = path;
  ui.pathTarget = applianceId;
  ui.stuck = 0;
}

function walkToAppliance(id) {
  const pos = ui.world?.appl.get(id);
  if (!pos) { openCard(id); return; }
  if (ui.nearId === id) { openCard(id); return; }
  walkToTile(pos.tx, pos.ty, id);
}

function update(dt) {
  const p = ui.player;
  let dx = 0, dy = 0;
  if (ui.keys.has('left')) dx -= 1;
  if (ui.keys.has('right')) dx += 1;
  if (ui.keys.has('up')) dy -= 1;
  if (ui.keys.has('down')) dy += 1;

  p.moving = false;
  if (dx || dy) {
    ui.path = null;
    const len = Math.hypot(dx, dy);
    const dist = SPEED * dt;
    tryMove((dx / len) * dist, (dy / len) * dist);
    p.dir = Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'up' : 'down';
    p.moving = true;
  } else if (ui.path) {
    const [tx, ty] = ui.path[0];
    const gx = tx * T + 8, gy = ty * T + 12;
    const vx = gx - p.x, vy = gy - p.y;
    const d = Math.hypot(vx, vy);
    const step = SPEED * dt;
    if (d <= step) {
      p.x = gx; p.y = gy;
      ui.path.shift();
      if (!ui.path.length) {
        ui.path = null;
        if (ui.pathTarget != null) {
          const pos = ui.world.appl.get(ui.pathTarget);
          if (pos) faceTo(pos);
          openCard(ui.pathTarget);
          ui.pathTarget = null;
        }
      }
    } else {
      const moved = tryMove((vx / d) * step, (vy / d) * step);
      ui.stuck = moved ? 0 : ui.stuck + dt;
      if (ui.stuck > 0.4) ui.path = null;
    }
    if (d > 0.5) p.dir = Math.abs(vx) > Math.abs(vy) ? (vx < 0 ? 'left' : 'right') : vy < 0 ? 'up' : 'down';
    p.moving = true;
  }
  if (p.moving) p.step += dt;

  // 找最近的電器
  let best = null, bestD = REACH;
  for (const [id, pos] of ui.world.appl) {
    const d = Math.hypot(pos.tx * T + 8 - p.x, pos.ty * T + 10 - (p.y - 4));
    if (d < bestD) { bestD = d; best = id; }
  }
  if (best !== ui.nearId) {
    ui.nearId = best;
    updateHint();
  }
  // 走遠了就關掉卡片
  if (ui.cardId != null && ui.world.appl.has(ui.cardId) && ui.nearId !== ui.cardId && !ui.path) {
    const pos = ui.world.appl.get(ui.cardId);
    if (Math.hypot(pos.tx * T + 8 - p.x, pos.ty * T + 10 - p.y) > REACH * 2.5) closeCard();
  }

  const roomId = ui.world.room[Math.floor((p.y - 3) / T) * ui.world.W + Math.floor(p.x / T)] || null;
  if (roomId !== ui.roomId) {
    ui.roomId = roomId;
    renderRoomPanel();
  }
}

function faceTo(pos) {
  const p = ui.player;
  const vx = pos.tx * T + 8 - p.x, vy = pos.ty * T + 8 - p.y;
  p.dir = Math.abs(vx) > Math.abs(vy) ? (vx < 0 ? 'left' : 'right') : vy < 0 ? 'up' : 'down';
}

// ==================================================================
// 畫面
// ==================================================================
function screenScale() {
  return ui.zoom * (window.devicePixelRatio || 1);
}

function resize() {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(innerWidth * dpr);
  canvas.height = Math.floor(innerHeight * dpr);
}

function render(t) {
  const w = ui.world;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#4f8a3c';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!w) {
    ctx.fillStyle = '#f4f1e8';
    ctx.font = `${16 * (window.devicePixelRatio || 1)}px sans-serif`;
    ctx.fillText('正在載入家園…', 24, canvas.height / 2);
    return;
  }

  const S = screenScale();
  const viewW = canvas.width / S, viewH = canvas.height / S;
  const worldW = w.W * T, worldH = w.H * T;
  const p = ui.player;
  let cx = worldW > viewW ? Math.min(Math.max(p.x - viewW / 2, 0), worldW - viewW) : (worldW - viewW) / 2;
  let cy = worldH > viewH ? Math.min(Math.max(p.y - 8 - viewH / 2, 0), worldH - viewH) : (worldH - viewH) / 2;
  if (ui.cam.ready) {
    cx = ui.cam.x + (cx - ui.cam.x) * 0.15;
    cy = ui.cam.y + (cy - ui.cam.y) * 0.15;
  }
  ui.cam = { x: cx, y: cy, ready: true };
  const ox = Math.round(-cx * S), oy = Math.round(-cy * S);

  ctx.setTransform(S, 0, 0, S, ox, oy);
  ctx.drawImage(w.staticCanvas, 0, 0);

  // 電器和角色依 y 排序，讓前面的蓋住後面的
  const sprites = [];
  for (const a of ui.status.appliances) {
    const pos = w.appl.get(a.id);
    if (pos) sprites.push({ y: pos.ty * T + 15, draw: () => drawAppliance(ctx, a, pos, t) });
  }
  sprites.push({ y: p.y, draw: () => drawPlayer(ctx, p, t) });
  sprites.sort((a, b) => a.y - b.y).forEach((s) => s.draw());

  // 燈光：開著的燈會照亮附近
  ctx.globalCompositeOperation = 'lighter';
  for (const a of ui.status.appliances) {
    const pos = w.appl.get(a.id);
    if (!pos || pos.kind !== 'lamp' || a.state !== 'on') continue;
    const gx = pos.tx * T + 8, gy = pos.ty * T - 4;
    const grad = ctx.createRadialGradient(gx, gy, 2, gx, gy, 44);
    grad.addColorStop(0, 'rgba(255,230,140,.35)');
    grad.addColorStop(1, 'rgba(255,230,140,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(gx - 44, gy - 44, 88, 88);
  }
  ctx.globalCompositeOperation = 'source-over';

  // 靠近或滑鼠指到的電器加外框
  for (const id of new Set([ui.nearId, ui.hoverId, ui.cardId])) {
    if (id == null) continue;
    const pos = w.appl.get(id);
    if (!pos) continue;
    const blink = Math.floor(t * 3) % 2 === 0;
    ctx.fillStyle = id === ui.cardId ? '#ffcd4b' : blink ? '#ffffff' : '#ffcd4b';
    const x = pos.tx * T - 1, y = pos.ty * T - 11, ww = T + 2, hh = T + 12;
    ctx.fillRect(x, y, ww, 1); ctx.fillRect(x, y + hh, ww, 1); ctx.fillRect(x, y, 1, hh); ctx.fillRect(x + ww - 1, y, 1, hh + 1);
  }

  for (const a of ui.status.appliances) {
    const pos = w.appl.get(a.id);
    if (pos) drawBadges(ctx, a, pos, t);
  }

  // 文字改在螢幕座標畫，字才會清楚
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const dpr = window.devicePixelRatio || 1;
  const toScreen = (x, y) => [x * S + ox, y * S + oy];
  const label = (text, x, y, bg, fg, size = 12) => {
    ctx.font = `bold ${size * dpr}px "PingFang TC","Noto Sans TC",sans-serif`;
    const tw = ctx.measureText(text).width;
    const pad = 4 * dpr, h = (size + 6) * dpr;
    ctx.fillStyle = '#1b1d2a';
    ctx.fillRect(Math.round(x - tw / 2 - pad - dpr), Math.round(y - h - dpr), Math.round(tw + pad * 2 + 2 * dpr), Math.round(h + 2 * dpr));
    ctx.fillStyle = bg;
    ctx.fillRect(Math.round(x - tw / 2 - pad), Math.round(y - h), Math.round(tw + pad * 2), Math.round(h));
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y - h / 2);
  };

  for (const room of w.rooms) {
    // 房名都掛在房間上方的牆；下排房間的上牆有門，所以往左移開，不擋住門
    const [sx, sy] = toScreen((room.x0 + (room.top ? 6.5 : 3)) * T, room.y0 * T + 7);
    label(roomName(room.name), sx, sy, '#f4f1e8', '#1b1d2a', 13);
  }

  const [px, py] = toScreen(p.x, p.y - 22);
  label('你', px, py, '#4f7cff', '#ffffff', 11);

  if (ui.nearId != null && ui.cardId !== ui.nearId) {
    const pos = w.appl.get(ui.nearId);
    const a = findAppliance(ui.nearId);
    if (pos && a) {
      const [ax, ay] = toScreen(pos.tx * T + 8, pos.ty * T - 26);
      label(`按 E 操作 ${applName(a.name)}`, ax, ay, '#ffcd4b', '#1b1d2a', 12);
    }
  } else if (ui.hoverId != null && ui.hoverId !== ui.cardId) {
    const pos = w.appl.get(ui.hoverId);
    const a = findAppliance(ui.hoverId);
    if (pos && a) {
      const [ax, ay] = toScreen(pos.tx * T + 8, pos.ty * T - 26);
      label(`${applName(a.name)} · ${STATES[a.state]} · ${fmt(a.currentPower)} W`, ax, ay, '#f4f1e8', '#1b1d2a', 12);
    }
  }
}

// ==================================================================
// HTML 面板
// ==================================================================
function stateBadge(state) {
  return `<span class="state state-${esc(state)}">${esc(STATES[state] || state)}</span>`;
}

function renderHud() {
  const s = ui.status;
  if (!s) return;
  const ratio = s.powerLimit > 0 ? s.totalPower / s.powerLimit : 0;
  const fill = $('meter-fill');
  fill.style.width = `${Math.min(ratio, 1) * 100}%`;
  fill.classList.toggle('over', s.totalPower > s.powerLimit);
  fill.classList.toggle('near', s.totalPower <= s.powerLimit && s.totalPower > s.restoreThreshold);
  $('meter-restore').style.left = `${(s.restoreThreshold / s.powerLimit) * 100}%`;
  $('hud-power').textContent = `${fmt(s.totalPower)} / ${fmt(s.powerLimit)} W`;
  $('hud-temp').textContent = `${s.indoorTemperature}°C（門檻 ${s.comfortThreshold}°C）`;
  $('hud-comfort').hidden = !s.comfortActive;
  $('warnings').innerHTML = s.warnings
    .map((text, i) => `<li class="${i === 0 && s.unresolvedOverload != null ? '' : 'info'}">${esc(text)}</li>`)
    .join('');
}

function renderRoomPanel() {
  if (!ui.status) return;
  const room = ui.roomId ? findRoom(ui.roomId) : null;
  $('room-name').textContent = room ? roomName(room.name) : isOutside() ? '戶外' : '走廊';
  const list = room
    ? ui.status.appliances.filter((a) => a.roomId === room.id)
    : ui.status.appliances;
  const heading = room ? '' : `<li class="empty">走進房間就能看到那間的電器，或點下面的電器直接走過去：</li>`;
  $('room-list').innerHTML =
    heading +
    (list.length
      ? list
          .map((a) => `<li><button type="button" data-walk="${a.id}"><span>${a.priorityOrder != null ? '⭐ ' : ''}${esc(applName(a.name))}${room ? '' : ` <small>· ${esc(roomName(findRoom(a.roomId)?.name || ''))}</small>`}</span>${stateBadge(a.state)}</button></li>`)
          .join('')
      : `<li class="empty">這間房間沒有電器。</li>`);
}

function isOutside() {
  const w = ui.world;
  if (!w) return false;
  const tx = Math.floor(ui.player.x / T), ty = Math.floor((ui.player.y - 3) / T);
  const f = w.floor[ty * w.W + tx];
  return f === F.GRASS || f === F.PATH;
}

function openCard(id) {
  ui.cardId = id;
  renderCard();
}

function closeCard() {
  ui.cardId = null;
  renderCard();
}

function renderCard() {
  const card = $('card');
  const a = ui.cardId != null ? findAppliance(ui.cardId) : null;
  if (!a) { card.hidden = true; card.innerHTML = ''; card.dataset.sig = ''; return; }
  // 資料沒變就不重畫，避免輸入到一半的欄位被洗掉
  const sig = JSON.stringify([a, ui.status.rooms]);
  if (!card.hidden && card.dataset.sig === sig) return;
  const openDetails = [...card.querySelectorAll('details[open]')].map((d) => d.dataset.key);
  const room = findRoom(a.roomId);
  const faulted = a.state === 'faulted';
  card.dataset.sig = sig;
  card.hidden = false;
  card.innerHTML = `
    <div class="card-head">
      <h2>${a.priorityOrder != null ? '⭐ ' : ''}${esc(applName(a.name))}</h2>
      <button type="button" class="icon-btn" data-close-card aria-label="關閉">✕</button>
    </div>
    <div>${stateBadge(a.state)} ${a.requestedOn ? '<span class="muted">· 你要它開著</span>' : ''}</div>
    <dl>
      <dt>房間</dt><dd>${esc(roomName(room?.name || ''))}</dd>
      <dt>目前用電</dt><dd>${fmt(a.currentPower)} W</dd>
      <dt>額定用電</dt><dd>${fmt(a.ratedPower)} W</dd>
      ${a.adjustment === 'reduce' ? `<dt>降載用電</dt><dd>${fmt(a.reducedPower)} W</dd>` : ''}
      <dt>超標時</dt><dd>${esc(ADJUST[a.adjustment] || a.adjustment)}</dd>
      <dt>優先</dt><dd>${a.priorityOrder != null ? `是（第 ${a.priorityOrder} 個指定）` : '否'}</dd>
    </dl>
    ${a.reason ? `<div class="reason">${esc(a.reason)}</div>` : ''}
    <div class="actions">
      <button type="button" data-power="${a.requestedOn ? 'off' : 'on'}" ${faulted ? 'disabled title="故障中，請先修復"' : ''}>${a.requestedOn ? '關閉' : '開啟'}</button>
      <button type="button" class="secondary" data-priority="${a.priorityOrder != null ? 'off' : 'on'}">${a.priorityOrder != null ? '取消優先' : '設為優先'}</button>
    </div>
    <details data-key="test" ${openDetails.includes('test') ? 'open' : ''}>
      <summary>🧪 測試：模擬用電／修復</summary>
      <div class="row">
        <label for="usage-input">回報用電</label>
        <input id="usage-input" type="number" min="1" step="1" placeholder="W" value="${Math.round(a.ratedPower * 1.6)}" />
        <button type="button" data-usage>送出</button>
      </div>
      <p class="muted">超過額定用電 1.5 倍（${fmt(Math.floor(a.ratedPower * 1.5))} W）會判定故障。</p>
      <button type="button" data-repair ${faulted ? '' : 'disabled'}>修復</button>
    </details>
    <details data-key="manage" ${openDetails.includes('manage') ? 'open' : ''}>
      <summary>🛠 管理</summary>
      <div class="row">
        <input id="rename-input" type="text" value="${esc(a.name)}" aria-label="電器名稱" />
        <button type="button" data-rename>改名</button>
      </div>
      <div class="row">
        <select id="move-select" aria-label="搬到房間">${ui.status.rooms.map((r) => `<option value="${r.id}" ${r.id === a.roomId ? 'selected' : ''}>${esc(roomName(r.name))}</option>`).join('')}</select>
        <button type="button" data-move>搬過去</button>
      </div>
      <div class="actions"><button type="button" class="danger" data-delete>刪除電器</button></div>
    </details>`;
}

$('card').addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const id = ui.cardId;
  if (btn.hasAttribute('data-close-card')) return closeCard();
  if (id == null) return;
  if (btn.dataset.power) {
    await perform(`/appliances/${id}/power`, json('PUT', { on: btn.dataset.power === 'on' }), btn.dataset.power === 'on' ? '已送出開啟要求' : '已關閉');
  } else if (btn.dataset.priority) {
    await perform(`/appliances/${id}/priority`, json('PUT', { enabled: btn.dataset.priority === 'on' }), btn.dataset.priority === 'on' ? '已送出優先要求' : '已取消優先');
  } else if (btn.hasAttribute('data-usage')) {
    const power = Number($('usage-input').value);
    await perform(`/simulation/appliances/${id}/usage`, json('POST', { power }), `已回報用電 ${fmt(power)} W`);
  } else if (btn.hasAttribute('data-repair')) {
    await perform(`/simulation/appliances/${id}/repair`, { method: 'POST' }, '已修復');
  } else if (btn.hasAttribute('data-rename')) {
    await perform(`/appliances/${id}`, json('PATCH', { name: $('rename-input').value }), '已改名');
  } else if (btn.hasAttribute('data-move')) {
    await perform(`/appliances/${id}`, json('PATCH', { roomId: Number($('move-select').value) }), '已搬到新房間');
  } else if (btn.hasAttribute('data-delete')) {
    const a = findAppliance(id);
    if (!confirm(`確定刪除「${applName(a?.name)}」？`)) return;
    if (await perform(`/appliances/${id}`, { method: 'DELETE' }, '電器已刪除')) closeCard();
  }
});

$('room-list').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-walk]');
  if (btn) walkToAppliance(Number(btn.dataset.walk));
});

// ---------- 抽屜：決策紀錄 / 測試介面 / 管理 ----------
function openDrawer(name) {
  ui.drawer = ui.drawer === name ? null : name;
  renderDrawer();
}

function renderDrawer() {
  const drawer = $('drawer');
  if (!ui.drawer) { drawer.hidden = true; return; }
  if (!drawer.hidden && drawer.contains(document.activeElement) && ['INPUT', 'SELECT'].includes(document.activeElement.tagName)) return;
  drawer.hidden = false;
  const s = ui.status;
  const body = $('drawer-body');
  if (ui.drawer === 'decisions') {
    $('drawer-title').textContent = '📜 決策紀錄';
    body.innerHTML = '<p class="muted">載入中…</p>';
    void renderDecisions();
  } else if (ui.drawer === 'simulation') {
    $('drawer-title').textContent = '🧪 測試介面';
    body.innerHTML = `
      <section>
        <h3>室溫</h3>
        <p class="muted">超過 ${s?.comfortThreshold ?? '—'}°C 會啟動舒適保護，冷氣不會被降載。</p>
        <div class="row"><input id="sim-temp" type="number" step="1" value="${s?.indoorTemperature ?? ''}" /><span>°C</span><button type="button" data-sim="temperature">套用</button></div>
      </section>
      <section>
        <h3>用電上限</h3>
        <p class="muted">調低會觸發超標調整，調高會觸發自動恢復。</p>
        <div class="row"><input id="sim-limit" type="number" step="100" min="1" value="${s?.powerLimit ?? ''}" /><span>W</span><button type="button" data-sim="limit">套用</button></div>
      </section>
      <section>
        <h3>重置</h3>
        <p class="muted">清空所有變更與決策紀錄，回到初始家園。</p>
        <button type="button" class="danger" data-sim="reset">重置家園</button>
      </section>
      <section>
        <h3>模擬故障</h3>
        <p class="muted">走到電器旁按 E，在卡片的「測試」裡回報用電或修復。</p>
      </section>`;
  } else if (ui.drawer === 'manage') {
    $('drawer-title').textContent = '🛠 管理房間與電器';
    const rooms = s?.rooms || [];
    const roomOptions = rooms.map((r) => `<option value="${r.id}" ${r.id === ui.roomId ? 'selected' : ''}>${esc(roomName(r.name))}</option>`).join('');
    body.innerHTML = `
      <section>
        <h3>新增電器</h3>
        <form class="form" id="add-appliance">
          <label>房間<select name="roomId">${roomOptions}</select></label>
          <label>名稱<input name="name" required placeholder="例如 Fan、電視" /></label>
          <label>額定用電（W）<input name="ratedPower" type="number" min="1" step="1" required /></label>
          <label>超標時<select name="adjustment"><option value="none">不可調整</option><option value="delay">可延後</option><option value="reduce">可降載</option></select></label>
          <label>降載用電（W，只有可降載要填）<input name="reducedPower" type="number" min="1" step="1" /></label>
          <button type="submit">新增電器</button>
        </form>
      </section>
      <section>
        <h3>新增房間</h3>
        <form class="form" id="add-room">
          <label>名稱<input name="name" required placeholder="例如 Study" /></label>
          <button type="submit">新增房間</button>
        </form>
      </section>
      <section>
        <h3>房間</h3>
        ${rooms
          .map(
            (r) => `<div class="row" data-room="${r.id}">
              <input type="text" value="${esc(r.name)}" aria-label="房間名稱" />
              <button type="button" data-room-rename>改名</button>
              <button type="button" class="danger" data-room-delete>刪除</button>
            </div>`,
          )
          .join('')}
        <p class="muted">房間裡還有電器時不能刪除。</p>
      </section>`;
  }
}

async function renderDecisions() {
  try {
    const list = await request('/decisions?limit=50');
    if (ui.drawer !== 'decisions') return;
    $('drawer-body').innerHTML = list.length
      ? `<ul class="log">${list
          .map(
            (d) => `<li>
              <div class="meta">${esc(new Date(d.createdAt).toLocaleString('zh-TW', { hour12: false }))} · ${esc(d.ruleName)}${d.applianceName ? ` · ${esc(applName(d.applianceName))}` : ''}</div>
              <div>${esc(d.reason)}</div>
            </li>`,
          )
          .join('')}</ul>`
      : '<p class="muted">還沒有任何決策。試著開啟烤箱和熱水器看看！</p>';
  } catch (err) {
    if (ui.drawer === 'decisions') $('drawer-body').innerHTML = `<p class="muted">${esc(err.message)}</p>`;
  }
}

$('drawer').addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  if (btn.hasAttribute('data-close-drawer')) { ui.drawer = null; renderDrawer(); return; }
  const sim = btn.dataset.sim;
  if (sim === 'temperature') {
    await perform('/simulation/temperature', json('PUT', { indoorTemperature: Number($('sim-temp').value) }), '室溫已更新');
  } else if (sim === 'limit') {
    await perform('/simulation/power-limit', json('PUT', { powerLimit: Number($('sim-limit').value) }), '用電上限已更新');
  } else if (sim === 'reset') {
    if (!confirm('確定重置？所有新增的房間、電器和決策紀錄都會清除。')) return;
    if (await perform('/simulation/reset', { method: 'POST' }, '家園已重置')) {
      closeCard();
      ui.keys.clear();
      ui.path = null;
      ui.pathTarget = null;
      ui.stuck = 0;
      ui.nearId = null;
      ui.hoverId = null;
      ui.roomId = null;
      Object.assign(ui.player, ui.world.spawn, { dir: 'down', moving: false, step: 0 });
      ui.cam.ready = false;
      updateHint();
      renderRoomPanel();
      // 僅在重置成功後同步欄位，平時輪詢保留尚未送出的輸入。
      if (ui.drawer === 'simulation') {
        $('sim-temp').value = ui.status.indoorTemperature;
        $('sim-limit').value = ui.status.powerLimit;
      }
    }
  }
  const row = btn.closest('[data-room]');
  if (row) {
    const id = Number(row.dataset.room);
    if (btn.hasAttribute('data-room-rename')) {
      document.activeElement?.blur();
      await perform(`/rooms/${id}`, json('PATCH', { name: row.querySelector('input').value }), '房間已改名');
    } else if (btn.hasAttribute('data-room-delete')) {
      if (!confirm('確定刪除這個房間？')) return;
      await perform(`/rooms/${id}`, { method: 'DELETE' }, '房間已刪除');
    }
    renderDrawer();
  }
});

$('drawer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const data = Object.fromEntries(new FormData(form));
  document.activeElement?.blur();
  if (form.id === 'add-room') {
    if (await perform('/rooms', json('POST', { name: data.name }), '房間已新增')) renderDrawer();
  } else if (form.id === 'add-appliance') {
    const payload = {
      roomId: Number(data.roomId),
      name: data.name,
      ratedPower: Number(data.ratedPower),
      adjustment: data.adjustment,
      reducedPower: data.adjustment === 'reduce' ? Number(data.reducedPower) : null,
    };
    if (await perform('/appliances', json('POST', payload), '電器已新增')) renderDrawer();
  }
});

// ---------- 其他 ----------
function updateHint() {
  const a = ui.nearId != null ? findAppliance(ui.nearId) : null;
  $('hint').textContent = a ? `按 E 操作「${applName(a.name)}」` : 'WASD / 方向鍵移動 · 靠近電器按 E · 也可以直接點地圖';
}

function toast(text, error = false) {
  const el = $('toast');
  el.textContent = text;
  el.classList.toggle('error', error);
  el.hidden = false;
  clearTimeout(ui.toastTimer);
  ui.toastTimer = setTimeout(() => (el.hidden = true), 3500);
}

function setOffline(offline) {
  ui.offline = offline;
  $('offline').hidden = !offline;
}

// ==================================================================
// 輸入
// ==================================================================
const KEYMAP = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' };
const typing = () => ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName);

addEventListener('keydown', (e) => {
  if (typing()) {
    if (e.code === 'Escape') document.activeElement.blur();
    return;
  }
  const dir = KEYMAP[e.code];
  if (dir) {
    ui.keys.add(dir);
    e.preventDefault();
    return;
  }
  if (e.code === 'KeyE' || e.code === 'Space' || e.code === 'Enter') {
    if (ui.nearId != null) {
      if (ui.cardId === ui.nearId) closeCard();
      else { faceTo(ui.world.appl.get(ui.nearId)); openCard(ui.nearId); }
    }
    e.preventDefault();
  } else if (e.code === 'Escape') {
    if (ui.cardId != null) closeCard();
    else if (ui.drawer) { ui.drawer = null; renderDrawer(); }
  } else if (e.key === '+' || e.key === '=') {
    zoom(1);
  } else if (e.key === '-') {
    zoom(-1);
  }
});
addEventListener('keyup', (e) => {
  const dir = KEYMAP[e.code];
  if (dir) ui.keys.delete(dir);
});
addEventListener('blur', () => ui.keys.clear());

function worldTileAt(clientX, clientY) {
  const dpr = window.devicePixelRatio || 1;
  const S = screenScale();
  const wx = ui.cam.x + (clientX * dpr) / S;
  const wy = ui.cam.y + (clientY * dpr) / S;
  return [Math.floor(wx / T), Math.floor(wy / T), wx, wy];
}

// 點到電器：用電器的整個圖（含往上延伸的部分）判斷
function applianceAt(wx, wy) {
  if (!ui.world) return null;
  for (const [id, pos] of ui.world.appl) {
    if (wx >= pos.tx * T && wx < pos.tx * T + T && wy >= pos.ty * T - 10 && wy < pos.ty * T + T) return id;
  }
  return null;
}

canvas.addEventListener('click', (e) => {
  if (!ui.world) return;
  canvas.focus?.();
  document.activeElement?.blur?.();
  const [tx, ty, wx, wy] = worldTileAt(e.clientX, e.clientY);
  const id = applianceAt(wx, wy);
  if (id != null) return walkToAppliance(id);
  if (!solidAt(tx, ty)) walkToTile(tx, ty);
});

canvas.addEventListener('mousemove', (e) => {
  const [, , wx, wy] = worldTileAt(e.clientX, e.clientY);
  ui.hoverId = applianceAt(wx, wy);
});
canvas.addEventListener('mouseleave', () => (ui.hoverId = null));

document.querySelectorAll('[data-drawer]').forEach((btn) => btn.addEventListener('click', () => openDrawer(btn.dataset.drawer)));

function zoom(delta) {
  ui.zoom = Math.min(6, Math.max(1, ui.zoom + delta));
  localStorage.setItem('pixel-home-zoom', String(ui.zoom));
}
$('zoom-in').addEventListener('click', () => zoom(1));
$('zoom-out').addEventListener('click', () => zoom(-1));

// ==================================================================
// 啟動
// ==================================================================
function start() {
  const saved = Number(localStorage.getItem('pixel-home-zoom'));
  ui.zoom = saved >= 1 && saved <= 6 ? saved : Math.min(4, Math.max(2, Math.round(innerHeight / 260)));
  resize();
  addEventListener('resize', resize);

  let last = performance.now();
  const frame = (now) => {
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    if (ui.world && ui.status) update(dt);
    render(now / 1000);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  void refresh();
  setInterval(() => {
    if (!document.hidden && !ui.busy) void refresh();
  }, REFRESH_MS);
}

start();
