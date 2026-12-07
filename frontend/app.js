'use strict';

// No frontend build step: NestJS serves index.html, style.css and app.js at /.
// All power values and decisions come from the real backend; no demo data is used.
const API = '/api';
const REFRESH_INTERVAL = 2000;
const ui = {
  status: null, decisions: [], selectedRoomId: null, ruleFilter: 'all', busy: false,
  page: 'dashboard', healthOk: false, statusError: '', decisionError: '',
  applianceSelectSignature: '', roomSelectSignature: '', toastTimer: null, selectedApplianceId: null,
};

const NAME_ZH = {
  'Air Conditioner': '冷氣', Refrigerator: '冰箱', Lights: '電燈',
  'Washing Machine': '洗衣機', 'Water Heater': '熱水器', Oven: '烤箱',
};
const ROOM_ZH = {
  'Living Room A': '客廳 A', 'Living Room B': '客廳 B',
  'Bedroom A': '臥室 A', 'Bedroom B': '臥室 B', Kitchen: '廚房', Bathroom: '浴室',
};
const RULE_ZH = { B1: '超載調整', B2: '自動恢復', B3: '舒適保護', B4: '使用者優先', B5: '故障處理' };
const ACTION_ZH = {
  delay: '延後運作', reduce: '降低功率', restore: '恢復運作',
  'comfort-restore': '舒適保護恢復', 'overload-unresolved': '無法解除超載',
  reject: '拒絕開啟', 'priority-accept': '接受優先權', 'priority-reject': '拒絕優先權',
  'priority-cancel': '取消優先權', 'priority-restore': '優先恢復',
  'priority-revoke': '撤銷優先權', fault: '異常停機', repair: '修復完成',
};
const STATE_ZH = { off: '已關閉', on: '正常運作', delayed: '延後運作', reduced: '降低功率', faulted: '故障停機' };
const $ = (id) => document.getElementById(id);
const safe = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const number = (value) => Number.isFinite(Number(value)) ? Number(value).toLocaleString('en-US') : '—';
const friendlyName = (value) => NAME_ZH[value] || value || '未命名電器';
const friendlyRoom = (value) => ROOM_ZH[value] || value || '未知房間';
const roomName = (roomId) => friendlyRoom((ui.status?.rooms || []).find((item) => item.id === roomId)?.name);
const dateTime = (dateText) => {
  const date = new Date(dateText);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
};

async function request(path, options = {}) {
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
    cache: 'no-store',
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const rawMessage = typeof data?.message === 'string' ? data.message : `請求失敗（HTTP ${response.status}）`;
    const message = /^Cannot (GET|PUT|POST|PATCH|DELETE) /i.test(rawMessage) ? '伺服器目前沒有提供這項功能，請確認已整合並啟動最新後端。' : rawMessage;
    const details = data?.details;
    const shortage = details && typeof details === 'object' && !Array.isArray(details) ? (details.shortageWatts ?? details.shortage ?? details.missingWatts ?? details.shortfallWatts) : undefined;
    const detail = Number.isFinite(Number(shortage)) && shortage !== undefined ? `（電力不足 ${number(shortage)} W）` : Array.isArray(details) ? `：${details.join('、')}` : typeof details === 'string' ? `：${details}` : '';
    throw new Error(message + detail);
  }
  return data;
}
const payload = (method, body) => ({ method, body: JSON.stringify(body) });

function toast(message, error = false) {
  const el = $('toast');
  el.textContent = message;
  el.classList.toggle('error', error);
  el.hidden = false;
  clearTimeout(ui.toastTimer);
  ui.toastTimer = setTimeout(() => { el.hidden = true; }, 4200);
}

function setConnection(isOnline, text) {
  const element = $('connection');
  element.classList.toggle('online', isOnline);
  element.classList.toggle('offline', !isOnline);
  $('connection-label').textContent = text;
}
async function checkHealth() {
  try {
    const data = await request('/health');
    ui.healthOk = data?.status === 'ok';
    setConnection(ui.healthOk, ui.healthOk ? '系統連線正常' : '後端回應異常');
  } catch {
    ui.healthOk = false;
    setConnection(false, '後端無法連線');
  }
}
async function loadStatus() {
  if (ui.busy || document.hidden) return;
  try {
    const status = await request('/status');
    if (!status || !Array.isArray(status.appliances) || !Array.isArray(status.rooms)) throw new Error('後端狀態格式不正確');
    ui.status = status;
    ui.statusError = '';
    renderStatus();
    renderAppliances();
    renderSettings();
    renderSimulationSelections();
  } catch (error) {
    const firstFailure = !ui.statusError;
    ui.statusError = error.message || '無法取得用電狀態';
    if (firstFailure) toast(`用電資料暫時無法更新：${ui.statusError}`, true);
    renderWarnings();
    if (!ui.status) { $('house-map').innerHTML = '<p class="empty-state map-loading">目前無法讀取房間資料。請確認 Docker 已啟動，且 /api/status 可以正常回應。</p>'; $('room-detail').innerHTML = '<div class="detail-loading">暫時無法讀取電器資料</div>'; }
  }
}
async function loadDecisions() {
  if (ui.busy || document.hidden) return;
  try {
    const data = await request('/decisions');
    if (!Array.isArray(data)) throw new Error('決策資料格式不正確');
    ui.decisions = data;
    ui.decisionError = '';
    renderDecisions();
  } catch (error) {
    ui.decisionError = /Cannot GET|404|Not Found/i.test(error.message || '')
      ? '目前無法取得決策紀錄，請確認後端已提供決策紀錄功能。'
      : (error.message || '暫時無法取得決策紀錄');
    renderDecisions();
  }
}
function setPageFromHash() {
  const requested = location.hash.replace('#', '');
  ui.page = ['dashboard', 'simulation', 'decisions', 'settings'].includes(requested) ? requested : 'dashboard';
  document.querySelectorAll('.page').forEach((page) => { page.hidden = page.id !== ui.page; });
  document.querySelectorAll('.nav-link').forEach((link) => {
    const active = link.dataset.page === ui.page;
    link.classList.toggle('active', active);
    active ? link.setAttribute('aria-current', 'page') : link.removeAttribute('aria-current');
  });
  if (ui.page === 'decisions' || ui.page === 'dashboard') void loadDecisions();
  window.scrollTo({ top: 0, behavior: 'auto' });
}

function renderStatus() {
  const data = ui.status;
  if (!data) return;
  const left = Math.max(0, data.powerLimit - data.totalPower);
  const percentage = data.powerLimit > 0 ? data.totalPower / data.powerLimit * 100 : 0;
  $('total-power').textContent = number(data.totalPower);
  $('power-limit').textContent = number(data.powerLimit);
  $('remaining-power').textContent = `${number(left)} W`;
  $('power-percent').textContent = `${percentage.toFixed(1).replace(/\.0$/, '')}%`;
  $('power-bar').style.width = `${Math.min(100, Math.max(0, percentage))}%`;
  $('power-bar').classList.toggle('danger', percentage > 100);
  $('indoor-temp').textContent = `${number(data.indoorTemperature)}°C`;
  $('temp-note').textContent = `舒適門檻 ${number(data.comfortThreshold)}°C`;
  const running = data.appliances.filter((a) => a.currentPower > 0).length;
  $('running-count').textContent = `${number(running)} / ${number(data.appliances.length)}`;
  const badge = $('overall-badge');
  const hasOverload = data.unresolvedOverload !== null && data.unresolvedOverload > 0;
  const hasFault = data.appliances.some((a) => a.state === 'faulted');
  badge.textContent = hasOverload ? '用電超出上限' : hasFault ? '有電器需要修復' : data.comfortActive ? '舒適保護啟動' : '目前用電正常';
  badge.classList.toggle('alert', hasOverload || hasFault);
  $('sim-limit').textContent = `${number(data.powerLimit)} W`;
  $('sim-temp').textContent = `${number(data.indoorTemperature)}°C`;
  $('sim-comfort').textContent = data.comfortActive ? '已啟動' : '未啟動';
  $('sim-overload').textContent = hasOverload ? `超出 ${number(data.unresolvedOverload)} W` : '無超載';
  // Populate simulation fields only on first load, so polling doesn't overwrite user edits.
  if (!$('sim-temperature').dataset.initialized) {
    $('sim-temperature').value = data.indoorTemperature;
    $('sim-temperature').dataset.initialized = 'true';
  }
  if (!$('sim-power-limit').dataset.initialized) {
    $('sim-power-limit').value = data.powerLimit;
    $('sim-power-limit').dataset.initialized = 'true';
  }
  renderWarnings();
}
function renderWarnings() {
  const warnings = ui.status ? [...(ui.status.warnings || [])] : [];
  if (ui.statusError) warnings.unshift(`資料更新中斷：${ui.statusError}`);
  $('warnings-section').classList.toggle('hidden', warnings.length === 0);
  $('warnings-list').innerHTML = warnings.map((item) => `<li>${safe(item)}</li>`).join('');
}

const ICONS = {
  ac: '<rect x="4" y="8" width="40" height="19" rx="4"/><path d="M12 20h24M13 34c-4 2-4 6 0 8m11-8c-4 2-4 6 0 8m11-8c-4 2-4 6 0 8"/>',
  fridge: '<rect x="13" y="4" width="23" height="40" rx="3"/><path d="M13 24h23m-5-12v7m0 11v7"/>',
  light: '<path d="M24 5v7m-9 0h18l3 19H12l3-19zm4 19h10v7H19zM18 42h12"/>',
  washer: '<rect x="8" y="5" width="32" height="38" rx="4"/><path d="M8 15h32"/><circle cx="24" cy="29" r="10"/><path d="M14 10h1m6 0h2"/>',
  heater: '<rect x="14" y="4" width="20" height="37" rx="4"/><circle cx="24" cy="23" r="5"/><path d="M19 41v5m10-5v5"/>',
  oven: '<rect x="7" y="7" width="34" height="35" rx="4"/><path d="M7 17h34M13 12h1m7 0h1m-7 12h18v11H15z"/>',
  generic: '<rect x="11" y="9" width="26" height="30" rx="6"/><path d="M24 5v13m-7-5a12 12 0 1 0 14 0"/>',
};
function iconFor(appliance) {
  const name = String(appliance.name || '').toLowerCase();
  if (name.includes('air conditioner') || name.includes('冷氣')) return 'ac';
  if (name.includes('refrigerator') || name.includes('冰箱')) return 'fridge';
  if (name.includes('light') || name.includes('電燈')) return 'light';
  if (name.includes('washing machine') || name.includes('洗衣')) return 'washer';
  if (name.includes('water heater') || name.includes('熱水')) return 'heater';
  if (name.includes('oven') || name.includes('烤箱')) return 'oven';
  return 'generic';
}
// The backend exposes rooms, not room coordinates. We draw a stable illustrative
// floor plan for real rooms (except test room); "Living Room A/B" stay distinct.
function roomType(room) {
  const name = String(room?.name || '').toLowerCase();
  if (name.includes('living') || name.includes('客廳')) return 'living';
  if (name.includes('bedroom') || name.includes('臥室') || name.includes('房間')) return 'bedroom';
  if (name.includes('kitchen') || name.includes('廚房')) return 'kitchen';
  if (name.includes('bathroom') || name.includes('浴室')) return 'bathroom';
  return 'other';
}
function roomSortValue(room) {
  const name = String(room.name || '').toLowerCase().replace(/[\s_-]+/g, ' ').trim();
  const type = roomType(room);
  const variant = /(?:\ba\b|１|1|一)$/.test(name) ? 0 : /(?:\bb\b|２|2|二)$/.test(name) ? 1 : 2;
  return ({ living: 0, kitchen: 2, bedroom: 3, bathroom: 5, other: 6 }[type] ?? 6) * 10 + (type === 'living' || type === 'bedroom' ? variant : 0);
}
// Keep test rooms in the backend for admin cleanup, but do not put them on
// the interactive home map. Only the exact room name 'test room' (ignoring
// case, spaces, underscores and hyphens) is excluded; real added rooms remain.
function isTestRoom(room) {
  return /^test[\s_-]*room$/i.test(String(room?.name || '').trim());
}
function mapRooms() {
  return orderedRooms((ui.status?.rooms || []).filter((room) => !isTestRoom(room)));
}
function orderedRooms(rooms) {
  return [...rooms].sort((a, b) => roomSortValue(a) - roomSortValue(b) || a.id - b.id);
}
function roomAppliances(id) {
  return (ui.status?.appliances || []).filter((appliance) => appliance.roomId === id).sort((a,b) => applianceRank(a) - applianceRank(b));
}
function roomHealth(appliances) {
  if (appliances.some((a) => a.state === 'faulted')) return 'faulted';
  if (appliances.some((a) => a.state === 'delayed')) return 'delayed';
  if (appliances.some((a) => a.state === 'reduced')) return 'reduced';
  if (appliances.some((a) => a.currentPower > 0)) return 'on';
  return 'off';
}
function roomHealthLabel(health) {
  return ({ faulted: '需要處理', delayed: '正在調度', reduced: '已降低功率', on: '供電正常', off: '目前待機' })[health] || '目前待機';
}
function applianceRank(appliance) {
  return ({ac:1,fridge:2,light:3,washer:4,heater:5,oven:6,generic:50}[iconFor(appliance)] || 50) * 100 + (Number(appliance.id) || 0);
}

// Furnishings are custom inline SVG, not a static screenshot. Appliances remain real HTML buttons.
function furnitureArtwork(type, variant = 0) {
  const decor = `<ellipse cx="270" cy="182" rx="31" ry="22" fill="#89a96e" opacity=".22"/><g transform="translate(277 186)"><rect x="-9" y="5" width="18" height="13" rx="3" fill="#b47d56"/><path d="M0 7V-31M0-19Q-24-37-29-12Q-13-3 0-11M0-14Q19-38 29-18Q23-5 0-7" fill="#87a96b" stroke="#6b8758" stroke-width="2.5"/></g>`;
  const svgStart = `<svg class="room-art" viewBox="0 0 320 230" preserveAspectRatio="xMidYMid meet" aria-hidden="true" xmlns="http://www.w3.org/2000/svg"><defs><filter id="furniture-shadow" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="5" stdDeviation="4" flood-color="#6c533e" flood-opacity=".20"/></filter></defs>`;
  if (type === 'living') return svgStart + `
    <ellipse cx="167" cy="140" rx="93" ry="53" fill="#f6ddaf" stroke="#dfc69f" stroke-width="4" opacity=".86"/>
    <g filter="url(#furniture-shadow)"><rect x="73" y="77" width="172" height="83" rx="23" fill="#71986b" stroke="#567750" stroke-width="5"/><rect x="84" y="77" width="150" height="45" rx="14" fill="#a9c59b"/><rect x="69" y="101" width="26" height="61" rx="13" fill="#769b73"/><rect x="224" y="101" width="26" height="61" rx="13" fill="#769b73"/><rect x="96" y="94" width="53" height="38" rx="12" fill="#e5c78f"/><rect x="158" y="94" width="50" height="38" rx="12" fill="#f6d7bb"/></g>
    <g filter="url(#furniture-shadow)"><ellipse cx="158" cy="180" rx="53" ry="26" fill="#b27b51"/><ellipse cx="158" cy="172" rx="53" ry="26" fill="#e8c093"/><circle cx="149" cy="172" r="8" fill="#f7f1e6"/><rect x="164" y="166" width="16" height="10" rx="2" fill="#65916f"/></g>
    <g><rect x="21" y="58" width="34" height="86" rx="7" fill="#826a59"/><rect x="26" y="64" width="24" height="65" rx="4" fill="#2f4846"/><rect x="30" y="67" width="16" height="53" rx="2" fill="#638c83"/></g>
    <g transform="translate(273 74)"><ellipse cy="15" rx="23" ry="15" fill="#b1caa2"/><path d="M0 15V-30" stroke="#7a9065" stroke-width="4"/><path d="M0-19c-24-12-27-21-12-25 15-3 21 12 12 25M0-12c17-23 28-23 25-12-4 14-17 18-25 12" fill="#92b174"/></g>
    ${decor}</svg>`;
  if (type === 'bedroom') return svgStart + `
    <ellipse cx="168" cy="157" rx="113" ry="52" fill="#f2d2b1" opacity=".73"/>
    <g filter="url(#furniture-shadow)"><rect x="91" y="51" width="133" height="153" rx="16" fill="#b58766" stroke="#967058" stroke-width="6"/><rect x="105" y="62" width="107" height="132" rx="12" fill="#fff3e8"/><rect x="108" y="118" width="101" height="72" rx="5" fill="${variant ? '#eabcb1' : '#a8c594'}"/><path d="M108 129h101m-101 20h101m-101 21h101" stroke="#fff4db" stroke-width="5" opacity=".66"/><rect x="110" y="67" width="44" height="34" rx="12" fill="#fff9ed"/><rect x="160" y="67" width="44" height="34" rx="12" fill="#fff9ed"/></g>
    <rect x="29" y="94" width="39" height="56" rx="7" fill="#d0ad83" stroke="#a98059" stroke-width="3"/><circle cx="49" cy="119" r="5" fill="#f7ecb9"/><path d="M47 94V68" stroke="#aa805d" stroke-width="4"/><path d="M32 74c3-32 29-32 33 0z" fill="#f8dc9c" stroke="#bd9568" stroke-width="3"/>
    <rect x="244" y="89" width="35" height="55" rx="5" fill="#cfaa7d"/><rect x="249" y="99" width="25" height="8" rx="4" fill="#f1d19f"/><rect x="249" y="117" width="25" height="8" rx="4" fill="#f1d19f"/>${decor}</svg>`;
  if (type === 'kitchen') return svgStart + `
    <g filter="url(#furniture-shadow)"><rect x="23" y="48" width="76" height="92" rx="8" fill="#d7d5c5" stroke="#a5afa5" stroke-width="5"/><path d="M27 93h68" stroke="#a5afa5" stroke-width="4"/><rect x="113" y="41" width="181" height="73" rx="8" fill="#e1b68e" stroke="#bd8b64" stroke-width="4"/><rect x="121" y="48" width="165" height="18" rx="5" fill="#f5dcc0"/><rect x="128" y="71" width="55" height="34" rx="5" fill="#4d6466"/><rect x="134" y="78" width="43" height="22" rx="2" fill="#9fc3bb"/><rect x="195" y="72" width="86" height="35" rx="6" fill="#eed5b7"/><circle cx="219" cy="86" r="10" fill="#7d8b77"/><circle cx="254" cy="86" r="10" fill="#7d8b77"/></g>
    <ellipse cx="190" cy="168" rx="81" ry="51" fill="#f0d6aa"/><rect x="137" y="141" width="104" height="66" rx="12" fill="#b87b58" stroke="#956044" stroke-width="5"/><rect x="144" y="147" width="90" height="54" rx="8" fill="#f3d9b8"/><path d="M144 174h90m-45-27v54" stroke="#fffaf0" stroke-width="5"/><rect x="160" y="126" width="55" height="17" rx="6" fill="#a57851"/><rect x="160" y="204" width="55" height="16" rx="6" fill="#a57851"/><circle cx="190" cy="172" r="14" fill="#fdf3e1"/><circle cx="186" cy="172" r="6" fill="#e4b863"/>${decor}</svg>`;
  if (type === 'bathroom') return svgStart + `
    <g filter="url(#furniture-shadow)"><rect x="34" y="44" width="146" height="95" rx="34" fill="#c4dcd7" stroke="#88b3b2" stroke-width="5"/><rect x="45" y="54" width="124" height="73" rx="29" fill="#f9fffa"/><circle cx="157" cy="85" r="8" fill="none" stroke="#9ebcb8" stroke-width="4"/></g>
    <rect x="211" y="43" width="66" height="64" rx="8" fill="#c8d5d1" stroke="#9db9b5" stroke-width="4"/><rect x="222" y="54" width="45" height="41" rx="20" fill="#f5fbf9"/>
    <g><rect x="45" y="166" width="60" height="33" rx="16" fill="#fff9f0" stroke="#b9bdb7" stroke-width="5"/><path d="M75 168v-17" stroke="#b9bdb7" stroke-width="5"/></g>
    <rect x="137" y="156" width="59" height="55" rx="11" fill="#f4d9c9" stroke="#e6bba3" stroke-width="3"/><rect x="211" y="152" width="43" height="66" rx="7" fill="#d0d5cf" stroke="#a3b2a9" stroke-width="4"/><circle cx="231" cy="185" r="17" fill="#fafafa" stroke="#a2b3ad" stroke-width="4"/>${decor}</svg>`;
  return svgStart + `
    <ellipse cx="164" cy="161" rx="103" ry="45" fill="#e7d0bc"/><rect x="70" y="60" width="174" height="70" rx="9" fill="#be9675" stroke="#9f7d5d" stroke-width="5"/><rect x="77" y="67" width="160" height="18" rx="5" fill="#f6dec3"/><rect x="108" y="92" width="86" height="60" rx="10" fill="#c8d7d5" stroke="#94abaa" stroke-width="5"/><circle cx="152" cy="121" r="21" fill="#fbf7f0" stroke="#839b9c" stroke-width="5"/><rect x="45" y="165" width="51" height="48" rx="6" fill="#d0aa80"/><rect x="223" y="163" width="48" height="49" rx="6" fill="#e1b38a"/>${decor}</svg>`;
}

const DOT_SLOTS = [
  {x:20,y:43},{x:76,y:42},{x:49,y:77},{x:83,y:76},{x:15,y:75},{x:56,y:45},
  {x:35,y:60},{x:63,y:60},{x:38,y:30},{x:63,y:30}
];
function deviceSlot(item, index) {
  const icon = iconFor(item);
  const preferred = {ac:{x:48,y:27},light:{x:83,y:33},fridge:{x:20,y:46},oven:{x:76,y:46},washer:{x:70,y:63},heater:{x:78,y:27}}[icon];
  if (preferred && index < 3) return preferred;
  return DOT_SLOTS[index % DOT_SLOTS.length];
}
function mapDevice(item, index) {
  const icon = iconFor(item);
  const slot = deviceSlot(item,index);
  const stateText = STATE_ZH[item.state] || item.state;
  const current = Number(item.currentPower) || 0;
  const active = ui.selectedApplianceId === item.id;
  return `<button type="button" class="map-device state-${safe(item.state)} ${active ? 'chosen' : ''}" style="--x:${slot.x}%;--y:${slot.y}%;--layer:${index+1}" data-open-device="${item.id}" aria-label="查看${safe(friendlyName(item.name))}，目前耗電${number(current)}瓦，${safe(stateText)}" title="${safe(friendlyName(item.name))} · ${number(current)} W · ${safe(stateText)}"><span class="map-device-ring"><svg viewBox="0 0 48 48" aria-hidden="true">${ICONS[icon]}</svg><i class="map-device-status"></i></span><span class="map-device-caption">${safe(friendlyName(item.name))}<small>${number(current)} W</small></span></button>`;
}
function artRoom(room, index) {
  const appliances = roomAppliances(room.id);
  const type = roomType(room);
  const power = appliances.reduce((sum,a) => sum + (Number(a.currentPower)||0),0);
  const state = roomHealth(appliances);
  const label = roomHealthLabel(state);
  const selected = ui.selectedRoomId === room.id;
  return `<article class="art-room type-${type} state-${state} ${selected ? 'selected' : ''}" data-room-ref="${room.id}">
    <div class="room-wall-top"></div><div class="room-wall-left"></div>
    <button class="art-room-title" type="button" data-room-id="${room.id}" aria-pressed="${selected}" aria-label="選擇${safe(friendlyRoom(room.name))}"><span class="room-title-dot"></span>${safe(friendlyRoom(room.name))}</button>
    <div class="art-room-state" title="${safe(label)}"><i></i>${safe(label)}</div>
    <div class="room-scene">${furnitureArtwork(type,index%2)}</div>
    <div class="room-device-layer">${appliances.map(mapDevice).join('')}</div>
    <div class="room-power-meter"><strong>${number(power)} W</strong><span>${appliances.length} 台電器</span></div>
    ${!appliances.length ? '<span class="no-room-device">尚未配置電器</span>' : ''}
  </article>`;
}
function roomMini(item) {
  const stateText = STATE_ZH[item.state] || item.state;
  return `<button type="button" class="room-mini-device" data-open-device="${item.id}" aria-label="查看${safe(friendlyName(item.name))}用電資訊"><span class="mini-device-icon"><svg viewBox="0 0 48 48">${ICONS[iconFor(item)]}</svg></span><span><strong>${safe(friendlyName(item.name))}</strong><small>${number(item.currentPower)} W · ${safe(stateText)}</small></span><span class="mini-go">↗</span></button>`;
}
function renderDevicePopover() {
  const pop = $('device-popover');
  const item = ui.status?.appliances.find(a => a.id === ui.selectedApplianceId);
  if (!item) {pop.hidden=true;pop.innerHTML='';return;}
  const priority = item.priorityOrder !== null && item.priorityOrder !== undefined;
  const faulted = item.state === 'faulted';
  const enabledPriority = item.adjustment !== 'none';
  const icon = iconFor(item);
  pop.hidden=false;
  pop.innerHTML = `<div class="popover-title"><span class="popover-icon"><svg viewBox="0 0 48 48" aria-hidden="true">${ICONS[icon]}</svg></span><div><span class="popover-subtitle">APPLIANCE DETAILS</span><h3>${safe(friendlyName(item.name))}</h3></div><button type="button" class="popover-close" data-close-device aria-label="關閉電器資訊">×</button></div>
    <div class="popover-info"><div><span>目前耗電量</span><strong>${number(item.currentPower)} W</strong></div><div><span>額定功率</span><strong>${number(item.ratedPower)} W</strong></div><div><span>目前狀態</span><strong class="popover-state state-${safe(item.state)}">${safe(STATE_ZH[item.state] || item.state)}</strong></div><div><span>所在房間</span><strong>${safe(roomName(item.roomId))}</strong></div><div><span>使用者要求</span><strong>${item.requestedOn ? '開啟' : '關閉'}</strong></div><div><span>優先供電</span><strong>${priority ? '已設定優先' : '未設定'}</strong></div></div>
    ${item.reason ? `<div class="popover-reason"><strong>系統說明</strong><p>${safe(item.reason)}</p></div>` : ''}
    <div class="popover-buttons"><button class="button ${item.requestedOn ? 'secondary' : 'primary'}" type="button" data-action="power" data-id="${item.id}" data-on="${!item.requestedOn}" ${ui.busy || faulted ? 'disabled' : ''}>${item.requestedOn ? '關閉電器' : '開啟電器'}</button>${enabledPriority ? `<button class="button priority-button ${priority ? 'priority-on' : ''}" type="button" data-action="priority" data-id="${item.id}" data-enabled="${!priority}" ${ui.busy || faulted ? 'disabled' : ''}>${priority ? '★ 取消優先' : '☆ 設為優先'}</button>` : ''}</div>${faulted ? '<p class="popover-footnote">電器目前故障，請到「模擬測試」修復後再開啟。</p>' : ''}`;
}
function renderAppliances() {
  if (!ui.status) return;
  const rooms = mapRooms();
  const visibleRoomIds = new Set(rooms.map((room) => room.id));
  const visibleAppliances = ui.status.appliances.filter((item) => visibleRoomIds.has(item.roomId));
  $('map-room-count').textContent = `${rooms.length} 個房間`;
  $('appliance-count').textContent = `${visibleAppliances.length} 台電器`;
  if (!rooms.length) {
    $('house-map').innerHTML = '<div class="map-loading">目前沒有房間，請前往「系統設定」新增。</div>';
    $('room-detail').innerHTML = '<div class="detail-loading">尚未建立房間</div>';
    ui.selectedRoomId=null;
    ui.selectedApplianceId=null;
    renderDevicePopover();
    return;
  }
  if (!rooms.some(r => r.id === ui.selectedRoomId)) ui.selectedRoomId = rooms[0].id;
  if (ui.selectedApplianceId && !visibleAppliances.some(a => a.id === ui.selectedApplianceId)) ui.selectedApplianceId=null;
  const signature=rooms.map(r => `${r.id}:${r.name}`).join('|') + '||' + visibleAppliances.map(a => `${a.id}:${a.name}:${a.roomId}:${a.state}:${a.currentPower}:${a.requestedOn}:${a.priorityOrder}:${a.reason||''}`).join('|');
  const sceneSignature = `${signature}#${ui.selectedRoomId}#${ui.selectedApplianceId}`;
  if (ui.mapSignature !== sceneSignature) {
    ui.mapSignature = sceneSignature;
    const cls = rooms.length <= 6 ? 'rooms-six' : rooms.length === 7 ? 'rooms-seven' : 'rooms-many';
    $('house-map').className = `illustrated-house ${cls}`;
    $('house-map').innerHTML = rooms.map(artRoom).join('');
  }
  const room = rooms.find(r => r.id === ui.selectedRoomId);
  const appliances = roomAppliances(room.id);
  const power = appliances.reduce((sum,a) => sum + (Number(a.currentPower)||0),0);
  $('room-detail').innerHTML=`<div class="rail-heading"><h2><span>⌂</span> ${safe(friendlyRoom(room.name))}</h2><span class="room-count-label">${appliances.length} 台</span></div><p class="rail-room-sub">這個房間的電器與即時用電</p><div class="room-total"><span>房間耗電量</span><strong>${number(power)} W</strong></div><div class="room-mini-list">${appliances.length ? appliances.map(roomMini).join('') : '<div class="room-no-items">這個房間還沒有電器。<br>可到「系統設定」新增。</div>'}</div>`;
  renderDevicePopover();
}

function renderDecisions() {
  const failure = ui.decisionError ? `<p class="empty-state">讀取決策紀錄失敗：${safe(ui.decisionError)}</p>` : '';
  const recent = ui.decisions.slice(0, 3);
  $('recent-decisions').innerHTML = failure || (recent.length ? recent.map((item) => `<div class="recent-item"><time>${safe(dateTime(item.createdAt))}</time><span class="recent-rule">${safe(item.rule)} ${safe(item.ruleName || RULE_ZH[item.rule] || '')} · ${safe(friendlyName(item.applianceName || ''))}</span><span class="recent-message" title="${safe(item.reason)}">${safe(ACTION_ZH[item.action] || item.action)}：${safe(item.reason)}</span></div>`).join('') : '<p class="empty-subtle">目前尚無系統決策，操作電器或進行模擬測試後會出現紀錄。</p>');
  const list = ui.decisions.filter((item) => ui.ruleFilter === 'all' || item.rule === ui.ruleFilter);
  $('decision-list').innerHTML = failure || (list.length ? list.map((item) => `<div class="decision-row"><div><span class="rule-chip">${safe(item.rule)} · ${safe(item.ruleName || RULE_ZH[item.rule] || '')}</span><time datetime="${safe(item.createdAt)}">${safe(dateTime(item.createdAt))}</time></div><div><div class="decision-device">${safe(item.applianceName ? friendlyName(item.applianceName) : '家庭系統')}</div><div class="decision-action">${safe(ACTION_ZH[item.action] || item.action)}</div></div><div class="decision-reason">${safe(item.reason)}</div></div>`).join('') : '<p class="empty-state">目前沒有符合條件的決策紀錄。</p>');
}

function updateSelect(id, items, getLabel, emptyLabel) {
  const select = $(id);
  const oldValue = select.value;
  select.innerHTML = items.length ? items.map((item) => `<option value="${item.id}">${safe(getLabel(item))}</option>`).join('') : `<option value="">${safe(emptyLabel)}</option>`;
  if (items.some((item) => String(item.id) === oldValue)) select.value = oldValue;
}
function renderSimulationSelections() {
  if (!ui.status) return;
  const appliances = ui.status.appliances;
  const signature = appliances.map((a) => `${a.id}:${a.name}:${a.state}:${a.ratedPower}`).join('|');
  if (signature === ui.applianceSelectSignature) return;
  ui.applianceSelectSignature = signature;
  updateSelect('usage-appliance', appliances, (item) => `${friendlyName(item.name)}（額定 ${item.ratedPower} W）`, '尚無電器');
  updateSelect('repair-appliance', appliances.filter((item) => item.state === 'faulted'), (item) => friendlyName(item.name), '目前沒有故障電器');
  $('repair-form').querySelector('button').disabled = appliances.every((item) => item.state !== 'faulted');
  updateUsageSuggestion();
}
function updateUsageSuggestion() {
  const selectedId = Number($('usage-appliance').value);
  const appliance = ui.status?.appliances.find((item) => item.id === selectedId);
  if (appliance) $('usage-power').placeholder = `超過 ${number(appliance.ratedPower * 1.5)} W 才會故障`;
}
function renderSettings() {
  if (!ui.status) return;
  const { rooms, appliances } = ui.status;
  $('room-count').textContent = `${rooms.length} 個房間`;
  $('settings-appliance-count').textContent = `${appliances.length} 台電器`;
  $('settings-rooms').innerHTML = rooms.map((room) => `<div class="management-row"><div><strong>${safe(friendlyRoom(room.name))}</strong><small>房間編號：${room.id} · ${appliances.filter((a) => a.roomId === room.id).length} 台電器</small></div><div class="management-actions"><button type="button" class="flat-button" data-action="rename-room" data-id="${room.id}">修改</button><button type="button" class="flat-button danger" data-action="delete-room" data-id="${room.id}">刪除</button></div></div>`).join('') || '<p class="empty-subtle">尚未建立房間</p>';
  $('settings-appliances').innerHTML = appliances.map((item) => `<div class="management-row"><div><strong>${safe(friendlyName(item.name))}</strong><small>${safe(roomName(item.roomId))} · 額定 ${number(item.ratedPower)} W</small></div><div class="management-actions"><button type="button" class="flat-button" data-action="edit-appliance" data-id="${item.id}">修改</button><button type="button" class="flat-button danger" data-action="delete-appliance" data-id="${item.id}">刪除</button></div></div>`).join('') || '<p class="empty-subtle">尚無電器</p>';
  const signature = rooms.map((r) => `${r.id}:${r.name}`).join('|');
  if (signature !== ui.roomSelectSignature) {
    ui.roomSelectSignature = signature;
    updateSelect('new-appliance-room', rooms, (item) => friendlyRoom(item.name), '請先建立房間');
    $('new-appliance-form').querySelector('button[type="submit"]').disabled = rooms.length === 0;
  }
}

async function mutate(path, options, successText, refreshSettings = false) {
  if (ui.busy) return;
  ui.busy = true;
  document.body.classList.add('is-busy');
  const disabledBefore = new Map([...document.querySelectorAll('button')].map((button) => [button, button.disabled]));
  disabledBefore.forEach((wasDisabled, button) => { button.disabled = true; });
  try {
    const response = await request(path, options);
    if (response && Array.isArray(response.appliances) && Array.isArray(response.rooms)) {
      ui.status = response;
      ui.statusError = '';
    } else {
      ui.status = await request('/status');
      ui.statusError = '';
    }
    renderStatus();
    // Clear the cached selection signature if the backend reset, added or removed devices.
    if (refreshSettings) { ui.applianceSelectSignature = ''; ui.roomSelectSignature = ''; }
    toast(successText);
  } catch (error) {
    toast(error.message || '操作失敗，請再試一次', true);
    try { ui.status = await request('/status'); ui.statusError = ''; } catch { /* keep last known status */ }
    if (ui.status) renderStatus();
  } finally {
    ui.busy = false;
    document.body.classList.remove('is-busy');
    disabledBefore.forEach((wasDisabled, button) => { if (button.isConnected) button.disabled = wasDisabled; });
    if (ui.status) {
      renderAppliances(); renderSettings(); renderSimulationSelections();
    }
    await loadDecisions();
  }
}

function handleCardAction(action, id, button) {
  const item = ui.status?.appliances.find((a) => a.id === id);
  if (!item) return;
  if (action === 'power') {
    const on = button.dataset.on === 'true';
    void mutate(`/appliances/${id}/power`, payload('PUT', { on }), `${friendlyName(item.name)}已送出${on ? '開啟' : '關閉'}要求`);
  } else if (action === 'priority') {
    const enabled = button.dataset.enabled === 'true';
    void mutate(`/appliances/${id}/priority`, payload('PUT', { enabled }), `${friendlyName(item.name)}${enabled ? '已設為優先' : '已取消優先'}`);
  }
}
function manageRowAction(action, id) {
  const room = ui.status?.rooms.find((item) => item.id === id);
  const appliance = ui.status?.appliances.find((item) => item.id === id);
  if (action === 'rename-room' && room) {
    const name = prompt('請輸入新的房間名稱：', room.name);
    if (name === null) return;
    if (!name.trim()) return toast('房間名稱不可為空', true);
    void mutate(`/rooms/${id}`, payload('PATCH', { name: name.trim() }), '房間名稱已更新', true);
  } else if (action === 'delete-room' && room) {
    if (confirm(`確定刪除「${friendlyRoom(room.name)}」？房間內仍有電器時後端會拒絕刪除。`)) void mutate(`/rooms/${id}`, { method: 'DELETE' }, '房間已刪除', true);
  } else if (action === 'edit-appliance' && appliance) {
    const name = prompt('請輸入新的電器名稱：', appliance.name);
    if (name === null) return;
    if (!name.trim()) return toast('電器名稱不可為空', true);
    const rooms = ui.status.rooms;
    const roomHelp = rooms.map((r) => `${r.id}：${friendlyRoom(r.name)}`).join('\n');
    const roomInput = prompt(`請輸入房間編號（目前為 ${appliance.roomId}）：\n${roomHelp}`, String(appliance.roomId));
    if (roomInput === null) return;
    const roomId = Number(roomInput);
    if (!rooms.some((r) => r.id === roomId)) return toast('請輸入清單中的有效房間編號', true);
    void mutate(`/appliances/${id}`, payload('PATCH', { name: name.trim(), roomId }), '電器資訊已更新', true);
  } else if (action === 'delete-appliance' && appliance) {
    if (confirm(`確定永久刪除「${friendlyName(appliance.name)}」？`)) void mutate(`/appliances/${id}`, { method: 'DELETE' }, '電器已刪除', true);
  }
}

function bindEvents() {
  window.addEventListener('hashchange', setPageFromHash);
  document.addEventListener('keydown', (event)=>{if(event.key==='Escape' && ui.selectedApplianceId!==null){ui.selectedApplianceId=null;renderAppliances();}});
  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-close-device]')) { ui.selectedApplianceId=null; renderAppliances(); return; }
    const applianceButton = event.target.closest('[data-open-device]');
    if (applianceButton && ui.status) {
      const id=Number(applianceButton.dataset.openDevice);
      const appliance=ui.status.appliances.find(a=>a.id===id);
      if (appliance) {ui.selectedApplianceId=id;ui.selectedRoomId=appliance.roomId;renderAppliances();}
      return;
    }
    const roomButton = event.target.closest('button[data-room-id]');
    if (roomButton && ui.status) { ui.selectedRoomId = Number(roomButton.dataset.roomId); ui.selectedApplianceId=null; renderAppliances(); return; }
    const button = event.target.closest('button[data-action]');
    if (!button || ui.busy) return;
    const action = button.dataset.action;
    const id = Number(button.dataset.id);
    if (action === 'power' || action === 'priority') handleCardAction(action, id, button);
    else if (action === 'reset') {
      if (confirm('確定要重置？這會清除所有模擬資料、房間與電器修改，以及全部決策紀錄。')) {
        ui.selectedRoomId = null;
        void mutate('/simulation/reset', { method: 'POST' }, '模擬已重置為初始狀態', true);
        $('sim-temperature').dataset.initialized = '';
        $('sim-power-limit').dataset.initialized = '';
      }
    } else manageRowAction(action, id);
  });
  $('rule-filter').addEventListener('change', (event) => { ui.ruleFilter = event.target.value; renderDecisions(); });
  $('refresh-decisions').addEventListener('click', () => { void loadDecisions(); });
  $('usage-appliance').addEventListener('change', updateUsageSuggestion);
  $('new-appliance-adjustment').addEventListener('change', (event) => {
    const reduced = event.target.value === 'reduce';
    $('reduced-field').hidden = !reduced;
    $('new-appliance-reduced').required = reduced;
  });
  $('temperature-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const indoorTemperature = Number($('sim-temperature').value);
    if (!Number.isFinite(indoorTemperature)) return toast('請輸入有效室溫', true);
    void mutate('/simulation/temperature', payload('PUT', { indoorTemperature }), '室內溫度已更新');
  });
  $('limit-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const powerLimit = Number($('sim-power-limit').value);
    if (!Number.isSafeInteger(powerLimit) || powerLimit <= 0) return toast('用電上限必須是正整數', true);
    void mutate('/simulation/power-limit', payload('PUT', { powerLimit }), '用電上限已更新');
  });
  $('usage-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const id = Number($('usage-appliance').value);
    const power = Number($('usage-power').value);
    if (!id || !Number.isFinite(power) || power < 0) return toast('請選擇電器並輸入有效功率', true);
    void mutate(`/simulation/appliances/${id}/usage`, payload('POST', { power }), '用電模擬已送出');
  });
  $('repair-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const id = Number($('repair-appliance').value);
    if (!id) return toast('目前沒有可修復的電器', true);
    void mutate(`/simulation/appliances/${id}/repair`, { method: 'POST' }, '電器已修復');
  });
  $('new-room-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const name = $('new-room-name').value.trim();
    if (!name) return toast('請輸入房間名稱', true);
    void mutate('/rooms', payload('POST', { name }), '房間已新增', true);
    $('new-room-name').value = '';
  });
  $('new-appliance-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const adjustment = String(data.get('adjustment'));
    const body = {
      name: String(data.get('name') || '').trim(), roomId: Number(data.get('roomId')),
      ratedPower: Number(data.get('ratedPower')), adjustment,
    };
    if (!body.name || !body.roomId || !Number.isSafeInteger(body.ratedPower) || body.ratedPower <= 0) return toast('請完整填寫正確的電器資料', true);
    if (adjustment === 'reduce') {
      body.reducedPower = Number(data.get('reducedPower'));
      if (!Number.isSafeInteger(body.reducedPower) || body.reducedPower <= 0 || body.reducedPower >= body.ratedPower) return toast('降載功率必須大於 0 且小於額定功率', true);
    }
    void mutate('/appliances', payload('POST', body), '電器已新增', true);
    form.reset();
    $('reduced-field').hidden = true;
    $('new-appliance-reduced').required = false;
  });
}

function start() {
  bindEvents();
  setPageFromHash();
  void checkHealth();
  void loadStatus();
  void loadDecisions();
  setInterval(() => { void loadStatus(); }, REFRESH_INTERVAL);
  setInterval(() => { if (ui.page === 'dashboard' || ui.page === 'decisions') void loadDecisions(); }, 5000);
  setInterval(() => { void checkHealth(); }, 20000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { void checkHealth(); void loadStatus(); void loadDecisions(); }
  });
}
start();
