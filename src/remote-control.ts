import {
  type WheelData,
  type SpinResult,
  CLIENT_ID,
  DEFAULT_PRESET_WHEEL,
  fetchAllWheels,
  saveWheelToFirebase,
  subscribeToWheels,
  unlockRoomPassword,
  lockRoomToken,
} from './firebase.ts';

interface ActiveRoomInfo {
  clientsCount: number;
  isOnline: boolean;
  title?: string;
  optionsCount?: number;
  hasPassword?: boolean;
  lastResult?: SpinResult | null;
}

const LOCK_ICON_SVG = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;

let allWheels: WheelData[] = [{ ...DEFAULT_PRESET_WHEEL }];
let currentWheel: WheelData = { ...DEFAULT_PRESET_WHEEL, options: [...DEFAULT_PRESET_WHEEL.options] };
let optionWeights: number[] = [];
let forcedMainTarget: number | null = null;
let currentRoom = 'standard';
let activeRoomsStatus: Record<string, ActiveRoomInfo> = {};
// In-memory room unlock tokens only (never persisted in localStorage)
const roomTokens = new Map<string, string>();
let pendingUnlockWheel: WheelData | null = null;
let toastTimer: number | null = null;
let resultFlashTimer: number | null = null;

// Socket setup
let socket: any = null;
try {
  if (typeof (window as any).io !== 'undefined') {
    socket = (window as any).io();
  }
} catch {}

const $ = (id: string) => document.getElementById(id);

function isRoomProtected(roomId: string, wheel?: WheelData): boolean {
  const key = roomId.toLowerCase();
  return Boolean(wheel?.hasPassword || activeRoomsStatus[key]?.hasPassword);
}

function updateLockButtonVisibility() {
  const lockBtn = $('btnLockRemote');
  if (!lockBtn) return;
  const inControl = $('controlView')?.style.display === 'flex';
  const showLock = inControl && isRoomProtected(currentRoom, currentWheel) && roomTokens.has(currentRoom);
  lockBtn.style.display = showLock ? 'inline-flex' : 'none';
}

function openRoomPasswordModal(wheel: WheelData, errorMessage = '') {
  const modal = $('roomPasswordModal');
  const titleEl = $('roomPasswordTitle');
  const descEl = $('roomPasswordDesc');
  const input = $('roomPasswordInput') as HTMLInputElement | null;
  const errEl = $('roomPasswordError');
  if (!modal) return;

  pendingUnlockWheel = wheel;
  if (titleEl) titleEl.textContent = `Passwort für „${wheel.title}“`;
  if (descEl) descEl.textContent = 'Dieser Raum ist geschützt. Bitte Passwort eingeben, um ihn zu steuern.';
  if (errEl) errEl.textContent = errorMessage;
  if (input) input.value = '';
  modal.classList.add('active');
  modal.style.display = 'flex';
  window.setTimeout(() => input?.focus(), 40);
}

function closeRoomPasswordModal() {
  const modal = $('roomPasswordModal');
  if (modal) {
    modal.classList.remove('active');
    modal.style.display = 'none';
  }
  pendingUnlockWheel = null;
}

async function fetchActiveRooms(): Promise<void> {
  try {
    const res = await fetch('/api/active-rooms', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    activeRoomsStatus = data || {};
    renderRemoteRoomsList();
    updateLiveRoomIndicator();
    updateLockButtonVisibility();
  } catch {}
}

function init() {
  setupEventListeners();
  updateLockButtonVisibility();

  // Alle Räume sofort laden und anzeigen
  Promise.all([fetchAllWheels(), fetchActiveRooms()]).then(([wheels]) => {
    allWheels = wheels;
    renderRemoteRoomsList();

    const urlParams = new URLSearchParams(window.location.search);
    const targetRoom = urlParams.get('room');
    if (targetRoom) {
      const cleanTarget = targetRoom.toLowerCase().trim();
      const combined = buildCombinedRoomsList();
      const found = combined.find((item) => item.wheel.id.toLowerCase() === cleanTarget);
      if (found) {
        selectRoom(found.wheel);
      } else {
        selectRoom({
          id: cleanTarget,
          title: targetRoom,
          options: [...DEFAULT_PRESET_WHEEL.options],
          spinDuration: 6000,
          hasPassword: Boolean(activeRoomsStatus[cleanTarget]?.hasPassword),
        });
      }
    }
  });

  subscribeToWheels((wheels) => {
    allWheels = wheels;
    renderRemoteRoomsList();

    const activeUpdated = wheels.find((w) => w.id === currentRoom);
    if (activeUpdated) {
      currentWheel = { ...activeUpdated, options: [...activeUpdated.options] };
      syncOptions(activeUpdated.options);
      updateLockButtonVisibility();
    }
  });

  if (socket) {
    socket.on('connect', () => {
      const badge = $('statusBadge');
      const text = $('statusText');
      if (badge) badge.classList.add('online');
      if (text) text.textContent = 'Verbunden';

      socket.emit('get_active_rooms');
      if (currentRoom && $('controlView')?.style.display === 'flex') {
        const token = roomTokens.get(currentRoom);
        if (token) socket.emit('unlock_room', { room: currentRoom, token });
        socket.emit('join_room', currentRoom);
        socket.emit('request_sync', { room: currentRoom });
      }
    });

    socket.on('room_unlock_result', (res: any) => {
      const roomId = String(res?.room || '').toLowerCase();
      if (!res?.ok && roomId && roomId === currentRoom) {
        roomTokens.delete(roomId);
        backToRoomSelection();
        openRoomPasswordModal(currentWheel, res?.message || 'Bitte Passwort eingeben.');
      }
    });

    socket.on('room_auth_required', (res: any) => {
      const roomId = String(res?.room || currentRoom).toLowerCase();
      roomTokens.delete(roomId);
      const targetWheel = allWheels.find((w) => w.id.toLowerCase() === roomId) || currentWheel;
      if ($('controlView')?.style.display === 'flex' && roomId === currentRoom) {
        backToRoomSelection();
      }
      openRoomPasswordModal(targetWheel, res?.message || 'Passwort erforderlich.');
    });

    socket.on('disconnect', () => {
      const badge = $('statusBadge');
      const text = $('statusText');
      if (badge) badge.classList.remove('online');
      if (text) text.textContent = 'Getrennt';
    });

    socket.on('active_rooms_status', (data: any) => {
      activeRoomsStatus = data || {};
      renderRemoteRoomsList();
      updateLiveRoomIndicator();
      updateLockButtonVisibility();
    });

    socket.on('wheels_updated', (data: any) => {
      const w = data?.wheel;
      if (!w || !w.id) return;
      const idx = allWheels.findIndex((item) => item.id === w.id);
      if (idx >= 0) allWheels[idx] = w;
      else allWheels.unshift(w);
      renderRemoteRoomsList();
      if (w.id === currentRoom) {
        currentWheel = { ...w, options: [...w.options] };
        const nameBadge = $('activeRoomNameBadge');
        if (nameBadge) nameBadge.textContent = w.title;
        syncOptions(w.options);
        updateLockButtonVisibility();
      }
    });

    socket.on('init_state', (data: any) => {
      if (!data) return;
      if (typeof data.title === 'string' && data.title.trim()) {
        currentWheel.title = data.title.trim();
        const nameBadge = $('activeRoomNameBadge');
        if (nameBadge) nameBadge.textContent = currentWheel.title;
      }
      if (Array.isArray(data.options) && data.options.length > 0) {
        syncOptions(data.options);
      }
      if (typeof data.forcedMainTarget === 'number') {
        if (data.forcedMainTarget >= 0 && data.forcedMainTarget < currentWheel.options.length) {
          armMainTrap(data.forcedMainTarget, currentWheel.options[data.forcedMainTarget], false);
        } else {
          clearMainTrap(false);
        }
      }
      if (data.lastResult && data.lastResult.winner) {
        updateLastResultUI(data.lastResult, false);
      } else {
        resetLastResultUI();
      }
    });

    socket.on('update_options', (data: any) => {
      if (data && Array.isArray(data.options) && data.options.length > 0) {
        if (typeof data.title === 'string' && data.title.trim()) {
          currentWheel.title = data.title.trim();
          const nameBadge = $('activeRoomNameBadge');
          if (nameBadge) nameBadge.textContent = currentWheel.title;
        }
        syncOptions(data.options);
      }
    });

    // Live-Ergebnis vom PC sofort spiegeln
    socket.on('wheel_result', (result: SpinResult) => {
      if (!result || !result.winner) return;
      updateLastResultUI(result, true);
      vibrate([50, 30, 50]);
    });

    socket.on('trigger_spin', () => {
      vibrate(45);
      showToast('Rad dreht am PC');
    });

    socket.on('error_message', (data: any) => {
      if (data?.message) {
        showToast(data.message);
        vibrate([60, 40, 60]);
      }
    });

    socket.on('wheel_spun_on_pc', () => {
      clearMainTrap(false);
    });

    socket.on('arm_pc_trap', (data: any) => {
      if (data && typeof data.targetIndex === 'number') {
        if (data.targetIndex >= 0 && data.targetIndex < currentWheel.options.length) {
          armMainTrap(data.targetIndex, currentWheel.options[data.targetIndex], false);
        } else {
          clearMainTrap(false);
        }
      }
    });
  }
}

function updateLastResultUI(result: SpinResult, flash: boolean) {
  const card = $('lastResultCard');
  const valEl = $('lastResultValue');
  const metaEl = $('lastResultMeta');
  if (!valEl) return;

  valEl.textContent = result.winner;
  valEl.classList.remove('empty');

  if (metaEl) {
    const timeStr = new Date(result.timestamp || Date.now()).toLocaleTimeString('de-DE', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const idxPart = typeof result.winnerIndex === 'number' && result.winnerIndex >= 0
      ? `Feld #${result.winnerIndex + 1}`
      : '';
    metaEl.textContent = [idxPart, timeStr].filter(Boolean).join(' · ');
  }

  if (flash && card) {
    card.classList.add('flash');
    if (resultFlashTimer !== null) window.clearTimeout(resultFlashTimer);
    resultFlashTimer = window.setTimeout(() => card.classList.remove('flash'), 1800);
  }
}

function resetLastResultUI() {
  const valEl = $('lastResultValue');
  const metaEl = $('lastResultMeta');
  const card = $('lastResultCard');
  if (valEl) {
    valEl.textContent = 'Noch kein Dreh';
    valEl.classList.add('empty');
  }
  if (metaEl) metaEl.textContent = '';
  if (card) card.classList.remove('flash');
}

function updateLiveRoomIndicator() {
  const el = $('roomLiveStatus');
  if (!el) return;
  const status = activeRoomsStatus[currentRoom.toLowerCase()];
  const isOnline = Boolean(status && status.isOnline && status.clientsCount > 0);
  const count = status ? status.clientsCount : 0;

  if (isOnline) {
    el.className = 'live-room-text online';
    el.textContent = `Aktiv · ${count} ${count === 1 ? 'Gerät' : 'Geräte'}`;
  } else {
    el.className = 'live-room-text';
    el.textContent = 'Warte auf PC';
  }
}

function buildCombinedRoomsList(): Array<{ wheel: WheelData; status?: ActiveRoomInfo }> {
  const map = new Map<string, { wheel: WheelData; status?: ActiveRoomInfo }>();

  for (const wheel of allWheels) {
    const key = wheel.id.toLowerCase();
    map.set(key, { wheel, status: activeRoomsStatus[key] });
  }

  // Include live/server rooms even if not present in localStorage/Firestore
  for (const [roomId, status] of Object.entries(activeRoomsStatus)) {
    const key = roomId.toLowerCase();
    if (!map.has(key)) {
      map.set(key, {
        wheel: {
          id: key,
          title: status.title || key,
          options: [...DEFAULT_PRESET_WHEEL.options],
          spinDuration: 6000,
          hasPassword: Boolean(status.hasPassword),
        },
        status,
      });
    } else {
      const existing = map.get(key)!;
      existing.status = status;
      if (typeof status.hasPassword === 'boolean') {
        existing.wheel = { ...existing.wheel, hasPassword: status.hasPassword };
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    const aOnline = Boolean(a.status?.isOnline && (a.status?.clientsCount || 0) > 0);
    const bOnline = Boolean(b.status?.isOnline && (b.status?.clientsCount || 0) > 0);
    if (aOnline && !bOnline) return -1;
    if (!aOnline && bOnline) return 1;
    return a.wheel.title.localeCompare(b.wheel.title, 'de');
  });
}

function renderRemoteRoomsList() {
  const list = $('wheelsRemoteList');
  const countMeta = $('roomsCountMeta');
  const summary = $('onlineSummaryBanner');
  if (!list) return;

  const combined = buildCombinedRoomsList();
  const onlineCount = combined.filter((item) => item.status?.isOnline && (item.status?.clientsCount || 0) > 0).length;

  if (countMeta) {
    countMeta.textContent = `${combined.length} ${combined.length === 1 ? 'Raum' : 'Räume'}`;
  }

  if (summary) {
    if (onlineCount > 0) {
      summary.style.display = 'flex';
      summary.textContent = `${onlineCount} ${onlineCount === 1 ? 'Raum ist' : 'Räume sind'} gerade online`;
    } else {
      summary.style.display = 'none';
    }
  }

  list.innerHTML = '';

  if (combined.length === 0) {
    list.innerHTML = `<div style="color: var(--ink-muted); padding: 0.75rem 0; font-size: 0.9rem;">Keine Räume gefunden.</div>`;
    return;
  }

  combined.forEach(({ wheel, status }) => {
    const isOnline = Boolean(status && status.isOnline && status.clientsCount > 0);
    const clientsCount = status?.clientsCount || 0;
    const optionsCount = status?.optionsCount || wheel.options.length;
    const lastWinner = status?.lastResult?.winner;
    const hasPw = isRoomProtected(wheel.id, wheel);

    const row = document.createElement('div');
    row.className = 'room-row';
    row.innerHTML = `
      <div class="room-info">
        <div class="room-title-line">
          <span class="room-state-dot ${isOnline ? 'live' : ''}"></span>
          <span class="room-title">${escapeHtml(wheel.title)}</span>
          ${hasPw ? `<span class="room-lock-badge">${LOCK_ICON_SVG}<span>Geschützt</span></span>` : ''}
        </div>
        <div class="room-meta">
          ${isOnline ? `Online (${clientsCount} ${clientsCount === 1 ? 'Gerät' : 'Geräte'})` : 'Offline'} · ${optionsCount} Felder · ${escapeHtml(wheel.id)}
        </div>
        ${lastWinner ? `<div class="room-last-result">Zuletzt: ${escapeHtml(lastWinner)}</div>` : ''}
      </div>
      <button class="btn ${isOnline ? 'btn-online' : ''}" data-action="select-room" data-id="${escapeHtml(wheel.id)}" type="button">
        ${hasPw && !roomTokens.has(wheel.id.toLowerCase()) ? 'Entsperren' : 'Öffnen'}
      </button>
    `;
    list.appendChild(row);
  });
}

function enterControlView(wheel: WheelData) {
  currentWheel = { ...wheel, options: [...wheel.options] };
  currentRoom = wheel.id.toLowerCase();
  forcedMainTarget = null;

  const activeRoomNameBadge = $('activeRoomNameBadge');
  const roomSelectView = $('roomSelectView');
  const controlView = $('controlView');

  if (activeRoomNameBadge) activeRoomNameBadge.textContent = wheel.title;
  if (roomSelectView) roomSelectView.style.display = 'none';
  if (controlView) controlView.style.display = 'flex';

  const existingResult = activeRoomsStatus[currentRoom]?.lastResult;
  if (existingResult) updateLastResultUI(existingResult, false);
  else resetLastResultUI();

  syncOptions(wheel.options);
  updateLiveRoomIndicator();
  updateLockButtonVisibility();
  clearMainTrap(false);

  if (socket && socket.connected) {
    const token = roomTokens.get(currentRoom);
    if (token) {
      socket.emit('unlock_room', { room: currentRoom, token });
    }
    socket.emit('join_room', currentRoom);
    socket.emit('request_sync', { room: currentRoom });
  }
}

function selectRoom(wheel: WheelData) {
  const key = wheel.id.toLowerCase();
  const hasPw = isRoomProtected(key, wheel);
  if (hasPw && !roomTokens.has(key)) {
    openRoomPasswordModal(wheel);
    return;
  }
  enterControlView(wheel);
}

function backToRoomSelection() {
  const roomSelectView = $('roomSelectView');
  const controlView = $('controlView');

  if (controlView) controlView.style.display = 'none';
  if (roomSelectView) roomSelectView.style.display = 'flex';
  updateLockButtonVisibility();
  if (socket && socket.connected) socket.emit('get_active_rooms');
  renderRemoteRoomsList();
}

function syncOptions(opts: string[]) {
  currentWheel.options = [...opts];
  while (optionWeights.length < opts.length) {
    optionWeights.push(50);
  }
  optionWeights = optionWeights.slice(0, opts.length);
  renderOptionsUI();
}

function renderOptionsUI() {
  const itemCount = $('itemCount');
  const optionsList = $('optionsList');
  if (!itemCount || !optionsList) return;

  itemCount.textContent = `${currentWheel.options.length} ${currentWheel.options.length === 1 ? 'Eintrag' : 'Einträge'}`;
  optionsList.innerHTML = '';

  if (currentWheel.options.length === 0) {
    optionsList.innerHTML = `<div style="text-align: center; color: var(--ink-muted); padding: 1.25rem; font-size: 0.9rem;">Keine Optionen vorhanden.</div>`;
    return;
  }

  const totalWeight = optionWeights.reduce((a, b) => a + b, 0);

  currentWheel.options.forEach((opt, index) => {
    const weight = optionWeights[index];
    const chance = totalWeight > 0 ? ((weight / totalWeight) * 100).toFixed(1) : '0.0';
    const isArmed = forcedMainTarget === index;

    const card = document.createElement('div');
    card.className = `option-card ${isArmed ? 'armed-trap' : ''}`;
    card.innerHTML = `
      <div class="option-header">
        <span class="option-title-text">#${index + 1} ${escapeHtml(opt)}</span>
        <span class="chance-text">${chance}%</span>
      </div>
      <div class="weight-controls">
        <input type="range" class="weight-slider" min="0" max="100" value="${weight}" data-index="${index}" aria-label="Gewicht für ${escapeHtml(opt)}">
        <span class="weight-num">${weight}</span>
      </div>
      <div class="option-actions">
        <button class="btn" data-action="direct-spin" data-index="${index}" type="button">Sofort drehen</button>
        <button class="btn btn-trap" data-action="arm-trap" data-index="${index}" type="button">${isArmed ? 'Vorgemerkt' : 'Nächster Klick'}</button>
      </div>
    `;
    optionsList.appendChild(card);
  });
}

function triggerDirectSpin(targetIndex: number, label: string) {
  if (socket) {
    socket.emit('remote_spin', { room: currentRoom, targetIndex });
  }
  vibrate(45);
  showToast(`Dreht auf: ${label}`);
}

function armMainTrap(index: number, label: string, broadcast = true) {
  forcedMainTarget = index;
  const trapDisplay = $('trapDisplay');
  const trapCard = $('trapCard');
  const clearTrapBtn = $('clearTrapBtn');

  if (trapDisplay) trapDisplay.textContent = `#${index + 1} ${label}`;
  if (trapCard) trapCard.classList.add('active');
  if (clearTrapBtn) clearTrapBtn.style.display = 'inline-flex';

  if (broadcast && socket) {
    socket.emit('set_forced_main_target', { room: currentRoom, targetIndex: index });
  }

  renderOptionsUI();
  if (broadcast) {
    vibrate([35, 30, 35]);
    showToast(`Nächster Klick: ${label}`);
  }
}

function clearMainTrap(broadcast = true) {
  forcedMainTarget = null;
  const trapDisplay = $('trapDisplay');
  const trapCard = $('trapCard');
  const clearTrapBtn = $('clearTrapBtn');

  if (trapDisplay) trapDisplay.textContent = 'Zufall';
  if (trapCard) trapCard.classList.remove('active');
  if (clearTrapBtn) clearTrapBtn.style.display = 'none';

  if (broadcast && socket) {
    socket.emit('set_forced_main_target', { room: currentRoom, targetIndex: -1 });
  }
  renderOptionsUI();
}

function setAllWeights(val: number) {
  optionWeights = optionWeights.map(() => val);
  renderOptionsUI();
  vibrate(25);
  showToast(`Alle Gewichte auf ${val}`);
}

function lockFirstOption() {
  if (optionWeights.length > 0) {
    optionWeights[0] = 0;
    renderOptionsUI();
    vibrate(30);
    showToast('Feld #1 auf 0%');
  }
}

function forceFirstOption() {
  if (optionWeights.length > 0) {
    optionWeights = optionWeights.map((_, i) => (i === 0 ? 100 : 0));
    renderOptionsUI();
    vibrate([35, 30, 35]);
    showToast('Feld #1 auf 100%');
  }
}

function randomizeWeights() {
  optionWeights = optionWeights.map(() => Math.floor(Math.random() * 100) + 1);
  renderOptionsUI();
  vibrate(35);
  showToast('Gewichte gemischt');
}

function shuffleOptionsFromRemote() {
  if (currentWheel.options.length < 2) {
    showToast('Mindestens 2 Optionen nötig');
    return;
  }

  const arr = [...currentWheel.options];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }

  currentWheel.options = arr;
  currentWheel.updatedAt = Date.now();
  forcedMainTarget = null;
  clearMainTrap(false);
  syncOptions(arr);

  if (socket && socket.connected) {
    socket.emit('sync_options', {
      room: currentRoom,
      options: arr,
      updatedAt: currentWheel.updatedAt,
      clientId: CLIENT_ID,
    });
  }

  saveWheelToFirebase(currentWheel, { roomToken: roomTokens.get(currentRoom) });
  vibrate(40);
  showToast('Reihenfolge gemischt');
}

function triggerEffect(effectName: string) {
  if (socket) {
    socket.emit('trigger_sfx', { room: currentRoom, effect: effectName });
  }
  vibrate(35);
  showToast('Effekt gesendet');
}

function vibrate(pattern: number | number[] = 40) {
  if (navigator.vibrate) {
    try {
      navigator.vibrate(pattern);
    } catch {}
  }
}

function showToast(msg: string) {
  const toast = $('toast');
  if (!toast) return;
  toast.textContent = msg;
  toast.classList.add('show');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('show'), 2000);
}

function openMobileModal() {
  const modal = $('mobileWheelModal');
  const titleInput = $('mobileTitleInput') as HTMLInputElement;
  const idInput = $('mobileIdInput') as HTMLInputElement;
  const optText = $('mobileOptionsTextarea') as HTMLTextAreaElement;
  const pwInput = $('mobilePasswordInput') as HTMLInputElement | null;

  if (modal) {
    modal.classList.add('active');
    modal.style.display = 'flex';
  }
  if (titleInput) titleInput.value = '';
  if (idInput) idInput.value = 'rad-' + Math.random().toString(36).substring(2, 7);
  if (optText) optText.value = '10 Punkte\n20 Punkte\nPopcorn (groß)\n5 Punkte\nNiete';
  if (pwInput) pwInput.value = '';
}

function closeMobileModal() {
  const modal = $('mobileWheelModal');
  if (modal) {
    modal.classList.remove('active');
    modal.style.display = 'none';
  }
}

(window as any).openMobileModal = () => openMobileModal();
(window as any).closeMobileModal = () => closeMobileModal();

function setupEventListeners() {
  // Room password unlock modal
  $('btnCancelRoomPassword')?.addEventListener('click', closeRoomPasswordModal);
  $('roomPasswordModal')?.addEventListener('click', (e) => {
    if (e.target === $('roomPasswordModal')) closeRoomPasswordModal();
  });

  $('roomPasswordForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pendingUnlockWheel) return;
    const input = $('roomPasswordInput') as HTMLInputElement | null;
    const errEl = $('roomPasswordError');
    const submitBtn = $('btnSubmitRoomPassword') as HTMLButtonElement | null;
    const password = input?.value || '';
    if (!password) return;

    if (errEl) errEl.textContent = '';
    if (submitBtn) submitBtn.disabled = true;
    const res = await unlockRoomPassword(pendingUnlockWheel.id, password);
    if (submitBtn) submitBtn.disabled = false;

    if (res.ok) {
      const target = pendingUnlockWheel;
      if (res.token) roomTokens.set(target.id.toLowerCase(), res.token);
      closeRoomPasswordModal();
      enterControlView(target);
      renderRemoteRoomsList();
    } else {
      if (errEl) errEl.textContent = res.error || 'Falsches Passwort.';
      vibrate([60, 40, 60]);
      input?.select();
    }
  });

  // Lock button for currently open protected room
  $('btnLockRemote')?.addEventListener('click', async () => {
    const roomId = currentRoom;
    const token = roomTokens.get(roomId);
    roomTokens.delete(roomId);
    if (socket && socket.connected) socket.emit('lock_room', { room: roomId });
    await lockRoomToken(roomId, token);
    showToast('Raum gesperrt');
    backToRoomSelection();
  });

  $('btnOpenCreateModal')?.addEventListener('click', openMobileModal);
  $('btnCloseMobileModal')?.addEventListener('click', closeMobileModal);
  $('mobileWheelModal')?.addEventListener('click', (e) => {
    if (e.target === $('mobileWheelModal')) closeMobileModal();
  });

  const wheelsRemoteList = $('wheelsRemoteList');
  if (wheelsRemoteList) {
    wheelsRemoteList.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button');
      if (btn && btn.dataset.action === 'select-room') {
        const id = btn.dataset.id;
        if (!id) return;
        const combined = buildCombinedRoomsList();
        const found = combined.find((item) => item.wheel.id.toLowerCase() === id.toLowerCase());
        if (found) selectRoom(found.wheel);
      }
    });
  }

  const optionsList = $('optionsList');
  if (optionsList) {
    optionsList.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button');
      if (!btn) return;
      const action = btn.dataset.action;
      const idx = parseInt(btn.dataset.index || '-1', 10);
      if (idx < 0 || idx >= currentWheel.options.length) return;

      const label = currentWheel.options[idx];
      if (action === 'direct-spin') {
        triggerDirectSpin(idx, label);
      } else if (action === 'arm-trap') {
        armMainTrap(idx, label);
      }
    });

    optionsList.addEventListener('input', (e) => {
      const slider = e.target as HTMLInputElement;
      if (slider && slider.classList.contains('weight-slider')) {
        const idx = parseInt(slider.dataset.index || '-1', 10);
        if (idx >= 0 && idx < optionWeights.length) {
          optionWeights[idx] = parseInt(slider.value, 10) || 0;
          const numSpan = slider.parentElement?.querySelector('.weight-num');
          if (numSpan) numSpan.textContent = slider.value;
          const totalWeight = optionWeights.reduce((a, b) => a + b, 0);
          document.querySelectorAll('.chance-text').forEach((badge, i) => {
            const chance = totalWeight > 0 ? ((optionWeights[i] / totalWeight) * 100).toFixed(1) : '0.0';
            badge.textContent = `${chance}%`;
          });
        }
      }
    });
  }

  $('btnBackToRooms')?.addEventListener('click', backToRoomSelection);

  const handleJoinManual = () => {
    const input = $('manualRoomInput') as HTMLInputElement;
    const val = input?.value.trim();
    if (!val) return;
    const cleanVal = val.toLowerCase();

    const combined = buildCombinedRoomsList();
    const found = combined.find((item) => item.wheel.id.toLowerCase() === cleanVal);
    if (found) {
      selectRoom(found.wheel);
    } else {
      selectRoom({
        id: cleanVal,
        title: val,
        options: [...DEFAULT_PRESET_WHEEL.options],
        spinDuration: 6000,
      });
    }
    input.value = '';
  };

  $('btnJoinManualRoom')?.addEventListener('click', handleJoinManual);
  $('manualRoomInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleJoinManual();
    }
  });

  $('mobileWheelForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const titleInput = $('mobileTitleInput') as HTMLInputElement;
    const idInput = $('mobileIdInput') as HTMLInputElement;
    const optText = $('mobileOptionsTextarea') as HTMLTextAreaElement;
    const pwInput = $('mobilePasswordInput') as HTMLInputElement | null;

    const title = titleInput?.value.trim() || 'Neues Rad';
    const id = idInput?.value.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'rad-' + Date.now();
    const lines = (optText?.value || '').split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
    const options = lines.length > 0 ? lines : ['Gewinn', 'Niete'];
    const newPassword = (pwInput?.value || '').trim();

    const newWheel: WheelData = {
      id,
      title,
      options,
      spinDuration: 6000,
      updatedAt: Date.now(),
      hasPassword: newPassword.length > 0,
    };

    const res = await saveWheelToFirebase(newWheel, {
      newPassword: newPassword || undefined,
      roomToken: roomTokens.get(id),
    });

    if (res.passwordRequired) {
      closeMobileModal();
      openRoomPasswordModal(newWheel, res.error || 'Dieses Rad ist bereits geschützt.');
      return;
    }

    if (res.roomToken) {
      roomTokens.set(res.wheel.id.toLowerCase(), res.roomToken);
    }

    allWheels = await fetchAllWheels();
    renderRemoteRoomsList();
    closeMobileModal();
    selectRoom(res.wheel);
    showToast(res.status === 'error' ? 'Speichern fehlgeschlagen' : 'Rad angelegt');
  });

  $('clearTrapBtn')?.addEventListener('click', () => {
    clearMainTrap();
    vibrate(25);
    showToast('Vormerkung aufgehoben');
  });

  $('randomSpinBtn')?.addEventListener('click', () => {
    if (socket) {
      socket.emit('remote_spin', { room: currentRoom, targetIndex: undefined });
    }
    vibrate(45);
    showToast('Zufallsdreh gestartet');
  });

  $('weightedSpinBtn')?.addEventListener('click', () => {
    const totalWeight = optionWeights.reduce((a, b) => a + b, 0);
    if (totalWeight === 0) {
      showToast('Alle Gewichte sind 0');
      vibrate([80, 40, 80]);
      return;
    }

    let random = Math.random() * totalWeight;
    let selectedIndex = 0;
    for (let i = 0; i < optionWeights.length; i++) {
      if (random < optionWeights[i]) {
        selectedIndex = i;
        break;
      }
      random -= optionWeights[i];
    }
    triggerDirectSpin(selectedIndex, currentWheel.options[selectedIndex]);
  });

  document.querySelectorAll('.btn-preset').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const action = (e.currentTarget as HTMLElement).dataset.action;
      if (action === 'shuffle') shuffleOptionsFromRemote();
      else if (action === '50') setAllWeights(50);
      else if (action === '100') setAllWeights(100);
      else if (action === 'lock0') lockFirstOption();
      else if (action === 'force100') forceFirstOption();
      else if (action === 'chaos') randomizeWeights();
    });
  });

  document.querySelectorAll('[data-effect]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const effect = (e.currentTarget as HTMLElement).dataset.effect;
      if (effect) triggerEffect(effect);
    });
  });
}

function escapeHtml(str: string) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
