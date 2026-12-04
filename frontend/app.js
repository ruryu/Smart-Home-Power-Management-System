'use strict';

// No frontend build step: NestJS serves index.html, style.css and app.js at /.
// All power values and decisions come from the real backend; no demo data is used.
const API = '/api';
const REFRESH_INTERVAL = 2000;
const ui = {
  status: null, decisions: [], selectedRoomId: null, ruleFilter: 'all', busy: false,
  page: 'dashboard', healthOk: false, statusError: '', decisionError: '',
  applianceSelectSignature: '', roomSelectSignature: '', toastTimer: null,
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
    const message = typeof data?.message === 'string' ? data.message : `請求失敗（HTTP ${response.status}）`;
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
// floor plan and place EVERY real room by id; "Living Room A/B" stay distinct.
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
function roomFurniture(type) {
  // Furniture is deliberately built with CSS shapes rather than uploaded images.
  if (type === 'living') return '<div class="floor-furniture"><span class="f-sofa"><i></i><i></i></span><span class="f-table"></span><span class="f-plant"></span></div>';
  if (type === 'bedroom') return '<div class="floor-furniture"><span class="f-bed"><i></i><i></i></span><span class="f-nightstand"></span><span class="f-rug"></span></div>';
  if (type === 'kitchen') return '<div class="floor-furniture"><span class="f-counter"></span><span class="f-sink"></span><span class="f-stove"><i></i><i></i></span></div>';
  if (type === 'bathroom') return '<div class="floor-furniture"><span class="f-tub"></span><span class="f-basin"></span><span class="f-bathmat"></span></div>';
  return '<div class="floor-furniture"><span class="f-extra"><i></i></span><span class="f-plant"></span></div>';
}
function mapTile(room, index) {
  const type = roomType(room);
  const appliances = roomAppliances(room.id);
  const power = appliances.reduce((total,a) => total + (Number(a.currentPower) || 0), 0);
  const health = roomHealth(appliances);
  const selected = ui.selectedRoomId === room.id;
  const tags = appliances.length ? appliances.slice(0,3).map((item) => `<span class="map-appliance-label ${safe(item.state)}"><i aria-hidden="true"></i>${safe(friendlyName(item.name))}</span>`).join('') + (appliances.length > 3 ? `<span class="map-more">+${appliances.length - 3}</span>` : '') : '<span class="map-no-device">尚未配置電器</span>';
  return `<button type="button" class="map-room type-${type} ${selected ? 'selected' : ''} state-${health}" data-room-id="${room.id}" aria-pressed="${selected}" aria-label="${safe(friendlyRoom(room.name))}，${number(power)} 瓦，${appliances.length} 台電器，${roomHealthLabel(health)}">
      <div class="map-room-top"><span class="room-sequence">${String(index + 1).padStart(2,'0')}</span><span class="map-room-signal signal-${health}"><i></i>${roomHealthLabel(health)}</span></div>
      <strong class="map-room-title">${safe(friendlyRoom(room.name))}</strong>
      <div class="map-room-power">${number(power)} <small>W</small></div>
      ${roomFurniture(type)}
      <div class="map-appliance-tags">${tags}</div>
      <div class="map-room-bottom"><span>${appliances.length} 台電器</span><span class="map-enter">查看詳情 <span aria-hidden="true">↗</span></span></div>
    </button>`;
}
function applianceRank(appliance) {
  const name = String(appliance.name || '').toLowerCase();
  if (name.includes('air conditioner')) return 1;
  if (name.includes('refrigerator')) return 2;
  if (name.includes('light')) return 3;
  if (name.includes('washing machine')) return 4;
  if (name.includes('water heater')) return 5;
  if (name.includes('oven')) return 6;
  return 100 + appliance.id;
}
function applianceCard(item) {
  const icon = iconFor(item);
  const editablePriority = item.adjustment !== 'none';
  const isPriority = item.priorityOrder !== null;
  const faulted = item.state === 'faulted';
  const stateLabel = STATE_ZH[item.state] || item.state;
  return `<article class="appliance-card ${faulted ? 'is-faulted' : ''}">
    <div class="device-art ${icon === 'generic' ? 'generic' : ''}" aria-hidden="true"><svg viewBox="0 0 48 48">${ICONS[icon]}</svg></div>
    <div class="device-info"><h3 class="device-name">${safe(friendlyName(item.name))}${isPriority ? '<span class="priority-mini">優先</span>' : ''}</h3>
      <p class="device-location">位置：${safe(roomName(item.roomId))}</p><p class="device-power">目前耗電：<strong>${number(item.currentPower)} W</strong>${item.state === 'reduced' ? ` <span>／額定 ${number(item.ratedPower)} W</span>` : ''}</p>
      ${item.reason ? `<p class="device-reason">${safe(item.reason)}</p>` : ''}</div>
    <div class="device-actions"><span class="state-pill ${safe(item.state)}">${safe(stateLabel)}</span>
      <div class="device-buttons"><button type="button" class="mini-button" data-action="power" data-id="${item.id}" data-on="${!item.requestedOn}" ${ui.busy || faulted ? 'disabled' : ''}>${item.requestedOn ? '關閉' : '開啟'}</button>
      ${editablePriority ? `<button type="button" class="mini-button priority ${isPriority ? 'selected' : ''}" data-action="priority" data-id="${item.id}" data-enabled="${!isPriority}" ${ui.busy || faulted ? 'disabled' : ''}>${isPriority ? '取消優先' : '設為優先'}</button>` : ''}</div></div>
  </article>`;
}
function renderAppliances() {
  if (!ui.status) return;
  const rooms = orderedRooms(ui.status.rooms);
  $('map-room-count').textContent = `${rooms.length} 個房間`;
  $('appliance-count').textContent = `${ui.status.appliances.length} 台電器`;
  if (rooms.length === 0) {
    $('house-map').innerHTML = '<p class="empty-state map-loading">尚無房間。請前往系統設定新增房間。</p>';
    $('room-detail').innerHTML = '<div class="detail-loading"><p>目前沒有可查看的房間</p><a href="#settings" class="button secondary">前往系統設定</a></div>';
    ui.selectedRoomId = null;
    return;
  }
  if (!rooms.some((room) => room.id === ui.selectedRoomId)) {
    const firstOccupied = rooms.find((room) => roomAppliances(room.id).length > 0);
    ui.selectedRoomId = (firstOccupied || rooms[0]).id;
  }
  const signature = rooms.map((r) => `${r.id}:${r.name}`).join('|') + '||' + ui.status.appliances.map((a) => `${a.id}:${a.roomId}:${a.state}:${a.currentPower}:${a.requestedOn}:${a.priorityOrder}:${a.ratedPower}:${a.reason || ''}`).join('|');
  // Avoid rebuilding the floorplan every 2 seconds if the data and selection are unchanged.
  const mapSignature = `${signature}#${ui.selectedRoomId}#${ui.busy}`;
  if (ui.mapSignature !== mapSignature) {
    ui.mapSignature = mapSignature;
    $('house-map').innerHTML = rooms.map(mapTile).join('');
  }
  if (ui.detailSignature === mapSignature) return;
  ui.detailSignature = mapSignature;
  const room = rooms.find((item) => item.id === ui.selectedRoomId);
  const appliances = roomAppliances(room.id);
  const power = appliances.reduce((total,item) => total + (Number(item.currentPower) || 0), 0);
  const health = roomHealth(appliances);
  $('room-detail').innerHTML = `<div class="detail-head"><span class="eyebrow">ROOM DETAILS / ${String(room.id).padStart(2,'0')}</span><span class="detail-active-indicator ${health}"><i></i>${roomHealthLabel(health)}</span></div>
    <h3 class="detail-title">${safe(friendlyRoom(room.name))}</h3>
    <p class="detail-description">這個房間的用電與電器狀態</p>
    <div class="detail-stats"><div><span>房間目前耗電</span><strong>${number(power)} <small>W</small></strong></div><div><span>房內電器</span><strong>${appliances.length} <small>台</small></strong></div></div>
    <div class="detail-divider"><span>電器清單</span><span>${appliances.length} ITEMS</span></div>
    <div class="room-device-list">${appliances.length ? appliances.map(applianceCard).join('') : '<div class="room-empty"><span aria-hidden="true">⌂</span><strong>這個房間還沒有電器</strong><p>可以在系統設定中將電器配置到這裡。</p><a href="#settings" class="button secondary">管理房間與電器</a></div>'}</div>
    <div class="detail-bottom-note">由系統規則自動調整的電器，會顯示實際狀態與調整原因。</div>`;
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
  document.addEventListener('click', (event) => {
    const roomButton = event.target.closest('button[data-room-id]');
    if (roomButton && ui.status) { ui.selectedRoomId = Number(roomButton.dataset.roomId); renderAppliances(); return; }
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
