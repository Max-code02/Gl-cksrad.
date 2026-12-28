import {
  type WheelData,
  type SaveStatus,
  CLIENT_ID,
  DEFAULT_PRESET_WHEEL,
  getLocalWheels,
  saveWheelLocally,
  fetchAllWheels,
  saveWheelToFirebase,
  deleteWheelFromFirebase,
  subscribeToWheels,
  unlockRoomPassword,
} from './firebase.ts';

// --- SVG ICONS (minimal, consistent stroke icons) ---
const ICONS = {
  grip: `<svg class="icon" style="width:14px;height:14px;" viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>`,
  trash: `<svg class="icon" style="width:15px;height:15px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`,
  edit: `<svg class="icon" style="width:15px;height:15px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
  play: `<svg class="icon" style="width:15px;height:15px;" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
  lock: `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
};

// --- WEB AUDIO SYNTHESIZER ---
class AudioManager {
  ctx: AudioContext | null = null;
  masterGain: GainNode | null = null;
  isMuted = false;
  volume = 0.75;

  init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.connect(this.ctx.destination);
        this.updateVolume();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  toggleMute() {
    this.isMuted = !this.isMuted;
    this.updateVolume();
    return this.isMuted;
  }

  setVolume(val: number) {
    this.volume = Math.max(0, Math.min(1, val));
    if (this.volume > 0) this.isMuted = false;
    this.updateVolume();
    return this.volume;
  }

  updateVolume() {
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(this.isMuted ? 0 : this.volume, this.ctx.currentTime);
    }
  }

  playTick(speedFactor = 0.6) {
    if (this.isMuted) return;
    try {
      this.init();
      if (!this.ctx || !this.masterGain) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      // Crisper wooden/mechanical peg click
      const baseFreq = 260 + speedFactor * 360;
      const duration = 0.024;

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(baseFreq, now);
      osc.frequency.exponentialRampToValueAtTime(95, now + duration);

      const tickVolume = 0.14 + speedFactor * 0.2;
      gain.gain.setValueAtTime(tickVolume, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + duration);
    } catch {}
  }

  playFanfare() {
    if (this.isMuted) return;
    try {
      this.init();
      if (!this.ctx || !this.masterGain) return;
      const notes = [392.0, 493.88, 587.33, 783.99];
      notes.forEach((freq, index) => {
        const osc = this.ctx!.createOscillator();
        const gain = this.ctx!.createGain();
        const isLast = index === notes.length - 1;
        osc.type = 'triangle';
        const startTime = this.ctx!.currentTime + index * 0.085;
        const duration = isLast ? 0.95 : 0.18;

        osc.frequency.setValueAtTime(freq, startTime);
        gain.gain.setValueAtTime(0, startTime);
        gain.gain.linearRampToValueAtTime(0.24, startTime + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

        osc.connect(gain);
        gain.connect(this.masterGain!);
        osc.start(startTime);
        osc.stop(startTime + duration);
      });
    } catch {}
  }

  playCheer() {
    if (this.isMuted) return;
    try {
      this.init();
      if (!this.ctx || !this.masterGain) return;
      const chords = [
        [523.25, 659.25, 783.99],
        [587.33, 739.99, 880.0],
        [659.25, 830.61, 987.77],
        [1046.5, 1318.51, 1567.98],
      ];
      chords.forEach((chord, step) => {
        const startTime = this.ctx!.currentTime + step * 0.14;
        const dur = step === chords.length - 1 ? 0.95 : 0.2;
        chord.forEach((freq) => {
          const osc = this.ctx!.createOscillator();
          const gain = this.ctx!.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(freq, startTime);
          gain.gain.setValueAtTime(0.11, startTime);
          gain.gain.exponentialRampToValueAtTime(0.001, startTime + dur);
          osc.connect(gain);
          gain.connect(this.masterGain!);
          osc.start(startTime);
          osc.stop(startTime + dur);
        });
      });
    } catch {}
  }

  playDrumroll() {
    if (this.isMuted) return;
    try {
      this.init();
      if (!this.ctx || !this.masterGain) return;
      const count = 26;
      for (let i = 0; i < count; i++) {
        const time = this.ctx.currentTime + i * 0.045;
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(115 + i * 2.5, time);
        gain.gain.setValueAtTime(0.09 + i * 0.007, time);
        gain.gain.exponentialRampToValueAtTime(0.001, time + 0.04);
        osc.connect(gain);
        gain.connect(this.masterGain);
        osc.start(time);
        osc.stop(time + 0.04);
      }
      const endTime = this.ctx.currentTime + count * 0.045;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(75, endTime);
      osc.frequency.exponentialRampToValueAtTime(32, endTime + 0.28);
      gain.gain.setValueAtTime(0.45, endTime);
      gain.gain.exponentialRampToValueAtTime(0.001, endTime + 0.28);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(endTime);
      osc.stop(endTime + 0.28);
    } catch {}
  }

  playFail() {
    if (this.isMuted) return;
    try {
      this.init();
      if (!this.ctx || !this.masterGain) return;
      const freqs = [330, 311.13, 293.66, 277.18];
      freqs.forEach((freq, idx) => {
        const startTime = this.ctx!.currentTime + idx * 0.3;
        const dur = idx === 3 ? 0.85 : 0.26;
        const osc = this.ctx!.createOscillator();
        const gain = this.ctx!.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, startTime);
        if (idx === 3) {
          osc.frequency.linearRampToValueAtTime(220, startTime + dur);
        }
        gain.gain.setValueAtTime(0.14, startTime);
        gain.gain.exponentialRampToValueAtTime(0.001, startTime + dur);
        osc.connect(gain);
        gain.connect(this.masterGain!);
        osc.start(startTime);
        osc.stop(startTime + dur);
      });
    } catch {}
  }
}

const audio = new AudioManager();

// Lively vibrant wheel palette with explicit high-contrast text colors
const PALETTE = [
  { main: '#6366F1', text: '#ffffff' }, // indigo
  { main: '#EC4899', text: '#ffffff' }, // pink
  { main: '#8B5CF6', text: '#ffffff' }, // violet
  { main: '#10B981', text: '#062c21' }, // emerald
  { main: '#F59E0B', text: '#1f1600' }, // amber
  { main: '#06B6D4', text: '#062a33' }, // cyan
  { main: '#F43F5E', text: '#ffffff' }, // rose
  { main: '#3B82F6', text: '#ffffff' }, // blue
  { main: '#14B8A6', text: '#052b27' }, // teal
  { main: '#A855F7', text: '#ffffff' }, // purple
];

// --- STATE ---
let allWheels: WheelData[] = [{ ...DEFAULT_PRESET_WHEEL }];
let currentWheel: WheelData = { ...DEFAULT_PRESET_WHEEL, options: [...DEFAULT_PRESET_WHEEL.options] };
let currentRotation = 0;
let currentVelocity = 0;
let isSpinning = false;
let lastTickPinIndex = -1;
let activeIndex = -1;
let highlightFade = 0;
let highlightAnimId: number | null = null;

// Physics-driven pointer flap state (radians, negative = pushed counter-clockwise)
let pointerAngleRad = 0;
let pointerVelRad = 0;
let pointerSettleRaf: number | null = null;

// Auto-save debounce & anti-clobber
let saveTimer: number | null = null;
let isSavingPending = false;
let lastLocalEditAt = 0;
let sortableInstance: any = null;
// In-memory room unlock tokens only (never persisted in localStorage)
const roomTokens = new Map<string, string>();
let pendingPasswordCallback: ((token: string) => void) | null = null;
let pendingPasswordRoomId = '';

const config = {
  _focusState: -1,
  spinDuration: 6000,
};

// Socket.IO
let socket: any = null;
try {
  if (typeof (window as any).io !== 'undefined') {
    socket = (window as any).io();
  }
} catch {}

const $ = (id: string) => document.getElementById(id);

function setSaveStatus(state: 'saving' | 'saved' | 'local' | 'server' | 'error', text?: string) {
  const el = $('saveStatusIndicator');
  if (!el) return;
  el.dataset.state = state;
  if (text) {
    el.textContent = text;
    return;
  }
  const time = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  if (state === 'saving') el.textContent = 'Speichert…';
  else if (state === 'saved') el.textContent = `Gespeichert · ${time}`;
  else if (state === 'server') el.textContent = `Gespeichert · ${time}`;
  else if (state === 'local') el.textContent = `Lokal gespeichert · ${time}`;
  else el.textContent = 'Speichern fehlgeschlagen';
}

function updateLocalWheelArray(wheel: WheelData) {
  const idx = allWheels.findIndex((w) => w.id === wheel.id);
  if (idx >= 0) {
    allWheels[idx] = { ...wheel, options: [...wheel.options] };
  } else {
    allWheels.unshift({ ...wheel, options: [...wheel.options] });
  }
}

function syncRoomOptions() {
  if (socket && socket.connected) {
    socket.emit('sync_options', {
      room: currentWheel.id,
      title: currentWheel.title,
      spinDuration: currentWheel.spinDuration,
      options: currentWheel.options,
      updatedAt: currentWheel.updatedAt || Date.now(),
      clientId: CLIENT_ID,
    });
  }
}

function applySaveResult(status: SaveStatus) {
  if (status === 'cloud') setSaveStatus('saved');
  else if (status === 'server') setSaveStatus('server');
  else if (status === 'local') setSaveStatus('local');
  else setSaveStatus('error');
}

function updateLockBadge() {
  const badge = $('activeWheelLockBadge');
  if (badge) {
    badge.style.display = currentWheel.hasPassword ? 'inline-flex' : 'none';
  }
}

function openPasswordPrompt(
  roomId: string,
  title: string,
  desc: string,
  onUnlocked: (token: string) => void
) {
  const modal = $('passwordPromptModal');
  const titleEl = $('passwordPromptTitle');
  const descEl = $('passwordPromptDesc');
  const input = $('passwordPromptInput') as HTMLInputElement | null;
  const errEl = $('passwordPromptError');
  if (!modal) return;

  pendingPasswordRoomId = roomId.toLowerCase();
  pendingPasswordCallback = onUnlocked;
  if (titleEl) titleEl.textContent = title;
  if (descEl) descEl.textContent = desc;
  if (errEl) errEl.textContent = '';
  if (input) input.value = '';
  modal.classList.add('active');
  modal.style.display = 'flex';
  window.setTimeout(() => input?.focus(), 40);
}

function closePasswordPrompt() {
  const modal = $('passwordPromptModal');
  if (modal) {
    modal.classList.remove('active');
    modal.style.display = 'none';
  }
  pendingPasswordCallback = null;
  pendingPasswordRoomId = '';
}

function scheduleAutoSave(immediate = false) {
  const now = Date.now();
  lastLocalEditAt = now;
  currentWheel.updatedAt = now;
  updateLocalWheelArray(currentWheel);
  const token = roomTokens.get(currentWheel.id);
  const canPersistLocally = !currentWheel.hasPassword || Boolean(token);
  if (canPersistLocally) {
    saveWheelLocally(currentWheel); // Save immediately at 0ms so nothing can revert it
  }
  syncRoomOptions();
  isSavingPending = true;
  setSaveStatus('saving');

  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }

  const runSave = async () => {
    saveTimer = null;
    const snapshotToSave: WheelData = {
      ...currentWheel,
      options: [...currentWheel.options],
    };
    const result = await saveWheelToFirebase(snapshotToSave, {
      roomToken: roomTokens.get(snapshotToSave.id),
    });

    if (result.passwordRequired) {
      isSavingPending = false;
      setSaveStatus('error', 'Passwort nötig');
      if (immediate) {
        openPasswordPrompt(
          snapshotToSave.id,
          `Passwort für „${snapshotToSave.title}“`,
          'Bitte Passwort eingeben, um Änderungen zu speichern.',
          (newToken) => {
            roomTokens.set(snapshotToSave.id, newToken);
            if (socket && socket.connected) {
              socket.emit('unlock_room', { room: snapshotToSave.id, token: newToken });
            }
            scheduleAutoSave(true);
          }
        );
      }
      return;
    }

    if (result.roomToken) {
      roomTokens.set(result.wheel.id, result.roomToken);
    }
    if (result.wheel.updatedAt && result.wheel.updatedAt > (currentWheel.updatedAt || 0)) {
      currentWheel.updatedAt = result.wheel.updatedAt;
    }
    currentWheel.hasPassword = Boolean(result.wheel.hasPassword);
    updateLockBadge();
    updateLocalWheelArray(result.wheel);
    isSavingPending = saveTimer !== null;
    applySaveResult(result.status);
    renderHubView();
    if (immediate) {
      const saveBtn = $('btnSaveCurrentWheel');
      if (saveBtn) {
        const label = saveBtn.querySelector('span');
        if (label) {
          label.textContent = result.status === 'error' ? 'Fehler' : 'Gespeichert';
          window.setTimeout(() => {
            label.textContent = 'Speichern';
          }, 1600);
        }
      }
    }
  };

  if (immediate) {
    runSave();
  } else {
    saveTimer = window.setTimeout(runSave, 300);
  }
}

function isEditingOptions(): boolean {
  const active = document.activeElement as HTMLElement | null;
  if (!active) return false;
  return Boolean(active.closest('#optionsList') || active.id === 'optionInput');
}

function canAcceptExternalUpdate(sourceUpdatedAt?: number, sourceClientId?: string): boolean {
  if (sourceClientId && sourceClientId === CLIENT_ID) return false;
  if (isSpinning || isSavingPending || isEditingOptions()) return false;
  if (Date.now() - lastLocalEditAt < 3000) return false;
  if (typeof sourceUpdatedAt === 'number' && sourceUpdatedAt <= (currentWheel.updatedAt || 0)) return false;
  return true;
}

function init() {
  setupEventListeners();
  buildDevConsole();

  const cached = getLocalWheels();
  if (cached && cached.length > 0) {
    allWheels = cached;
  }

  const urlParams = new URLSearchParams(window.location.search);
  const targetId =
    urlParams.get('wheel') ||
    urlParams.get('room') ||
    localStorage.getItem('last_active_wheel_id') ||
    DEFAULT_PRESET_WHEEL.id;
  const initialWheel =
    allWheels.find((w) => w.id.toLowerCase() === targetId.toLowerCase()) ||
    allWheels[0] ||
    DEFAULT_PRESET_WHEEL;

  openWheel(initialWheel);
  renderHubView();

  // Merge local + server + Firestore cleanly (only apply strictly newer external updates)
  fetchAllWheels().then((wheels) => {
    allWheels = wheels;
    renderHubView();

    const updated = wheels.find((w) => w.id.toLowerCase() === currentWheel.id.toLowerCase());
    if (updated && canAcceptExternalUpdate(updated.updatedAt)) {
      const changed =
        updated.title !== currentWheel.title ||
        updated.spinDuration !== currentWheel.spinDuration ||
        JSON.stringify(updated.options) !== JSON.stringify(currentWheel.options);
      if (changed) {
        currentWheel = { ...updated, options: [...updated.options] };
        config.spinDuration = currentWheel.spinDuration || 6000;
        const titleEl = $('activeWheelTitle');
        if (titleEl) titleEl.textContent = currentWheel.title;
        updateLockBadge();
        updateDurationUI(config.spinDuration);
        renderOptionsList(false);
        drawWheel();
      }
    }
  });

  // Realtime Firestore updates (guarded so edits/spins are never clobbered)
  subscribeToWheels((wheels) => {
    allWheels = wheels;
    renderHubView();

    const updated = wheels.find((w) => w.id.toLowerCase() === currentWheel.id.toLowerCase());
    if (updated && canAcceptExternalUpdate(updated.updatedAt)) {
      currentWheel = { ...updated, options: [...updated.options] };
      config.spinDuration = currentWheel.spinDuration || 6000;
      const titleEl = $('activeWheelTitle');
      if (titleEl) titleEl.textContent = currentWheel.title;
      updateLockBadge();
      updateDurationUI(config.spinDuration);
      renderOptionsList(false);
      drawWheel();
    }
  });

  // Socket.IO listeners
  if (socket) {
    const joinCurrentRoom = () => {
      if (currentWheel) {
        const token = roomTokens.get(currentWheel.id);
        if (token) {
          socket.emit('unlock_room', { room: currentWheel.id, token });
        }
        socket.emit('join_room', {
          roomName: currentWheel.id,
          title: currentWheel.title,
          options: currentWheel.options,
        });
        if (!currentWheel.hasPassword || token) {
          syncRoomOptions();
        }
      }
    };

    socket.on('connect', joinCurrentRoom);
    if (socket.connected) joinCurrentRoom();

    socket.on('init_state', (data: any) => {
      if (
        data &&
        data.room === currentWheel.id &&
        Array.isArray(data.options) &&
        data.options.length > 0 &&
        currentWheel.options.length === 0 &&
        lastLocalEditAt === 0 &&
        canAcceptExternalUpdate()
      ) {
        currentWheel.options = [...data.options];
        renderOptionsList(false);
        drawWheel();
      }
    });

    socket.on('update_options', (data: any) => {
      if (
        data &&
        (!data.room || data.room === currentWheel.id) &&
        Array.isArray(data.options) &&
        canAcceptExternalUpdate(data.updatedAt, data.clientId)
      ) {
        if (JSON.stringify(data.options) !== JSON.stringify(currentWheel.options)) {
          currentWheel.options = [...data.options];
          if (typeof data.updatedAt === 'number') currentWheel.updatedAt = data.updatedAt;
          if (typeof data.title === 'string' && data.title.trim()) {
            currentWheel.title = data.title.trim();
            const titleEl = $('activeWheelTitle');
            if (titleEl) titleEl.textContent = currentWheel.title;
          }
          saveWheelLocally(currentWheel);
          renderOptionsList(false);
          drawWheel();
        }
      }
    });

    socket.on('trigger_spin', (data: any) => {
      closeModal();
      if (data && typeof data.targetIndex === 'number' && data.targetIndex >= 0) {
        updateFocusState(data.targetIndex);
      } else {
        updateFocusState(-1);
      }
      if (!isSpinning && currentWheel.options.length > 0) {
        audio.init();
        startSpin();
      }
    });

    socket.on('arm_pc_trap', (data: any) => {
      if (data && typeof data.targetIndex === 'number') {
        updateFocusState(data.targetIndex);
      }
    });

    socket.on('trigger_sfx', (data: any) => {
      if (data && data.effect) {
        handleRemoteSfx(data.effect);
      }
    });

    socket.on('wheels_updated', (data: any) => {
      const w = data?.wheel;
      if (!w || !w.id || data?.clientId === CLIENT_ID) return;
      updateLocalWheelArray(w);
      renderHubView();
      if (w.id === currentWheel.id && canAcceptExternalUpdate(w.updatedAt, data?.clientId)) {
        currentWheel = { ...w, options: [...w.options] };
        config.spinDuration = currentWheel.spinDuration || 6000;
        const titleEl = $('activeWheelTitle');
        if (titleEl) titleEl.textContent = currentWheel.title;
        updateLockBadge();
        updateDurationUI(config.spinDuration);
        renderOptionsList(false);
        drawWheel();
      }
    });

    socket.on('wheel_deleted', (data: any) => {
      const deletedId = String(data?.id || '').toLowerCase();
      if (!deletedId) return;
      roomTokens.delete(deletedId);
      allWheels = allWheels.filter((w) => w.id !== deletedId);
      renderHubView();
    });
  }
}

// --- SORTABLEJS DRAG & DROP (wired directly to state + wheel + persistence + socket) ---
function initSortable() {
  const listEl = $('optionsList');
  const SortableLib = (window as any).Sortable;
  if (!listEl || !SortableLib || sortableInstance) return;

  sortableInstance = SortableLib.create(listEl, {
    handle: '.drag-handle',
    animation: 150,
    ghostClass: 'sortable-ghost',
    chosenClass: 'sortable-chosen',
    onEnd: (evt: any) => {
      if (isSpinning) {
        renderOptionsList(false);
        return;
      }
      const oldIdx = evt?.oldIndex;
      const newIdx = evt?.newIndex;
      if (typeof oldIdx !== 'number' || typeof newIdx !== 'number' || oldIdx === newIdx) return;

      const updated = [...currentWheel.options];
      const [moved] = updated.splice(oldIdx, 1);
      if (moved === undefined) return;
      updated.splice(newIdx, 0, moved);

      currentWheel.options = updated;

      // Keep armed target pointing at the same item after reordering
      if (config._focusState === oldIdx) {
        config._focusState = newIdx;
      } else if (config._focusState !== -1) {
        if (oldIdx < config._focusState && newIdx >= config._focusState) config._focusState -= 1;
        else if (oldIdx > config._focusState && newIdx <= config._focusState) config._focusState += 1;
      }

      activeIndex = -1;
      renderOptionsList(false);
      drawWheel();
      scheduleAutoSave();
    },
  });
}

// --- HUB VIEW ---
function renderHubView() {
  const wheelsGrid = $('wheelsGrid');
  if (!wheelsGrid) return;
  wheelsGrid.innerHTML = '';

  allWheels.forEach((wheel) => {
    const card = document.createElement('div');
    card.className = 'wheel-card';
    const isDefault = wheel.id === DEFAULT_PRESET_WHEEL.id;

    const previewColors = wheel.options
      .slice(0, 10)
      .map((_, i) => `<span class="mini-swatch" style="background:${PALETTE[i % PALETTE.length].main}"></span>`)
      .join('');

    card.innerHTML = `
      <div>
        <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
          <h3 class="wheel-card-title">${escapeHtml(wheel.title)}</h3>
          ${wheel.hasPassword ? `<span class="lock-badge">${ICONS.lock}<span>Geschützt</span></span>` : ''}
        </div>
        <div class="wheel-card-meta" style="margin-top: 0.2rem;">
          <span>${wheel.options.length} Optionen</span>
          <span>·</span>
          <span>${Math.round((wheel.spinDuration || 6000) / 1000)}s</span>
          <span>·</span>
          <span>${escapeHtml(wheel.id)}</span>
        </div>
      </div>
      <div class="mini-swatches-bar">${previewColors}</div>
      <div class="wheel-card-actions">
        <button class="btn btn-primary" data-action="start" data-id="${escapeHtml(wheel.id)}" type="button">
          ${ICONS.play}
          <span>Öffnen</span>
        </button>
        <button class="btn btn-icon-only" data-action="edit" data-id="${escapeHtml(wheel.id)}" title="Bearbeiten" aria-label="Bearbeiten" type="button">
          ${ICONS.edit}
        </button>
        ${
          !isDefault
            ? `<button class="btn btn-icon-only btn-danger-ghost" data-action="delete" data-id="${escapeHtml(wheel.id)}" title="Löschen" aria-label="Löschen" type="button">${ICONS.trash}</button>`
            : ''
        }
      </div>
    `;

    wheelsGrid.appendChild(card);
  });
}

function openWheel(wheel: WheelData) {
  currentWheel = { ...wheel, options: [...wheel.options] };
  try {
    localStorage.setItem('last_active_wheel_id', wheel.id);
  } catch {}

  config.spinDuration = wheel.spinDuration || 6000;
  updateDurationUI(config.spinDuration);

  const hubView = $('hubView');
  const wheelView = $('wheelView');
  const title = $('activeWheelTitle');

  if (hubView) hubView.style.display = 'none';
  if (wheelView) wheelView.style.display = 'flex';
  if (title) title.textContent = wheel.title;
  updateLockBadge();

  const url = new URL(window.location.href);
  url.searchParams.set('wheel', wheel.id);
  window.history.replaceState({}, '', url.toString());

  if (socket && socket.connected) {
    const token = roomTokens.get(wheel.id);
    if (token) {
      socket.emit('unlock_room', { room: wheel.id, token });
    }
    socket.emit('join_room', { roomName: wheel.id, title: wheel.title, options: wheel.options });
    if (!wheel.hasPassword || token) {
      syncRoomOptions();
    }
  }

  activeIndex = -1;
  renderOptionsList(false);
  initSortable();
  setSaveStatus('saved', 'Gespeichert');
  requestAnimationFrame(() => {
    resizeCanvas();
  });
}

function backToHub() {
  const hubView = $('hubView');
  const wheelView = $('wheelView');

  if (wheelView) wheelView.style.display = 'none';
  if (hubView) hubView.style.display = 'flex';

  const url = new URL(window.location.href);
  url.searchParams.delete('wheel');
  window.history.replaceState({}, '', url.toString());

  renderHubView();
}

// --- MODAL ---
let editingWheelId: string | null = null;

function openWheelModal(wheelToEdit?: WheelData) {
  const modal = $('wheelModal');
  const title = $('wheelModalTitle') as HTMLHeadingElement;
  const titleInput = $('wheelTitleInput') as HTMLInputElement;
  const idInput = $('wheelIdInput') as HTMLInputElement;
  const optText = $('wheelOptionsTextarea') as HTMLTextAreaElement;
  const durInput = $('wheelDurationInput') as HTMLInputElement;
  const pwInput = $('wheelPasswordInput') as HTMLInputElement | null;
  const pwHint = $('wheelPasswordHint');
  const removePwRow = $('wheelRemovePasswordRow');
  const removePwCheck = $('wheelRemovePasswordCheckbox') as HTMLInputElement | null;

  if (!modal) return;
  modal.classList.add('active');
  modal.style.display = 'flex';

  if (pwInput) pwInput.value = '';
  if (removePwCheck) removePwCheck.checked = false;

  if (wheelToEdit) {
    editingWheelId = wheelToEdit.id;
    if (title) title.textContent = 'Glücksrad bearbeiten';
    if (titleInput) titleInput.value = wheelToEdit.title;
    if (idInput) {
      idInput.value = wheelToEdit.id;
      idInput.disabled = true;
    }
    if (optText) optText.value = wheelToEdit.options.join('\n');
    if (durInput) durInput.value = String(Math.round((wheelToEdit.spinDuration || 6000) / 1000));
    if (wheelToEdit.hasPassword) {
      if (pwHint) {
        pwHint.textContent = 'Aktuell geschützt – leer lassen, um das Passwort zu behalten.';
        pwHint.style.display = 'block';
      }
      if (removePwRow) removePwRow.style.display = 'inline-flex';
    } else {
      if (pwHint) {
        pwHint.textContent = '';
        pwHint.style.display = 'none';
      }
      if (removePwRow) removePwRow.style.display = 'none';
    }
  } else {
    editingWheelId = null;
    if (title) title.textContent = 'Neues Glücksrad';
    if (titleInput) titleInput.value = '';
    if (idInput) {
      idInput.value = 'rad-' + Math.random().toString(36).substring(2, 7);
      idInput.disabled = false;
    }
    if (optText) optText.value = '10 Punkte\n20 Punkte\nPopcorn (groß)\n5 Punkte\nNiete';
    if (durInput) durInput.value = '6';
    if (pwHint) {
      pwHint.textContent = '';
      pwHint.style.display = 'none';
    }
    if (removePwRow) removePwRow.style.display = 'none';
  }
}

function closeWheelModal() {
  const modal = $('wheelModal');
  if (modal) {
    modal.classList.remove('active');
    modal.style.display = 'none';
  }
  editingWheelId = null;
}

(window as any).openNewWheelModal = (w?: WheelData) => openWheelModal(w);
(window as any).closeNewWheelModal = () => closeWheelModal();

async function handleSaveWheelForm(e: SubmitEvent) {
  e.preventDefault();
  const titleInput = $('wheelTitleInput') as HTMLInputElement;
  const idInput = $('wheelIdInput') as HTMLInputElement;
  const optText = $('wheelOptionsTextarea') as HTMLTextAreaElement;
  const durInput = $('wheelDurationInput') as HTMLInputElement;
  const pwInput = $('wheelPasswordInput') as HTMLInputElement | null;
  const removePwCheck = $('wheelRemovePasswordCheckbox') as HTMLInputElement | null;

  const title = titleInput?.value.trim() || 'Mein Glücksrad';
  const rawId = (editingWheelId || idInput?.value || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'rad-' + Date.now();
  const lines = (optText?.value || '').split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  const options = lines.length > 0 ? lines : ['Option 1', 'Option 2', 'Option 3'];
  const durationSec = Math.max(1, Math.min(30, parseFloat(durInput?.value || '6') || 6));
  const removePassword = Boolean(removePwCheck?.checked);
  const newPassword = removePassword ? '' : (pwInput?.value || '').trim();
  const existing = allWheels.find((w) => w.id === rawId);

  const newWheel: WheelData = {
    id: rawId,
    title,
    options,
    spinDuration: durationSec * 1000,
    updatedAt: Date.now(),
    hasPassword: removePassword ? false : newPassword ? true : Boolean(existing?.hasPassword),
  };

  const runSubmit = async (token?: string) => {
    lastLocalEditAt = Date.now();
    setSaveStatus('saving');
    const res = await saveWheelToFirebase(newWheel, {
      newPassword: newPassword || undefined,
      removePassword,
      roomToken: token ?? roomTokens.get(rawId),
    });

    if (res.passwordRequired) {
      setSaveStatus('error', 'Passwort nötig');
      openPasswordPrompt(
        rawId,
        `Passwort für „${title}“`,
        'Bitte das aktuelle Passwort eingeben, um dieses Rad zu ändern.',
        (unlockedToken) => {
          roomTokens.set(rawId, unlockedToken);
          runSubmit(unlockedToken);
        }
      );
      return;
    }

    if (removePassword) {
      roomTokens.delete(rawId);
    } else if (res.roomToken) {
      roomTokens.set(res.wheel.id, res.roomToken);
      if (socket && socket.connected) {
        socket.emit('unlock_room', { room: res.wheel.id, token: res.roomToken });
      }
    }

    updateLocalWheelArray(res.wheel);
    closeWheelModal();
    openWheel(res.wheel);
    applySaveResult(res.status);
    renderHubView();
  };

  await runSubmit();
}

// --- DURATION ---
function updateDurationUI(ms: number) {
  const sec = Math.round(ms / 1000);
  const input = $('durationInput') as HTMLInputElement;
  if (input) input.value = String(sec);

  document.querySelectorAll('.btn-duration-preset').forEach((btn) => {
    const presetSec = parseFloat((btn as HTMLElement).dataset.sec || '6');
    btn.classList.toggle('active', presetSec === sec);
  });
}

function setSpinDurationSeconds(sec: number) {
  const safeSec = Math.max(1, Math.min(30, Math.round(sec)));
  config.spinDuration = safeSec * 1000;
  currentWheel.spinDuration = config.spinDuration;
  updateDurationUI(config.spinDuration);
  scheduleAutoSave();
}

// --- OPTIONS LIST ---
function renderOptionsList(shouldBroadcast = false) {
  const list = $('optionsList');
  const count = $('itemCount');
  const spinBtn = $('spinBtn') as HTMLButtonElement;

  if (!list || !count) return;
  list.innerHTML = '';
  count.textContent = String(currentWheel.options.length);

  currentWheel.options.forEach((opt, index) => {
    const li = document.createElement('li');
    li.className = 'option-item';
    li.dataset.index = String(index);

    const color = PALETTE[index % PALETTE.length].main;

    li.innerHTML = `
      <div class="drag-handle" title="Ziehen zum Sortieren">${ICONS.grip}</div>
      <div class="option-color-preview" style="background-color: ${color};"></div>
      <input type="text" class="option-text" value="${escapeHtml(opt)}" data-index="${index}" maxlength="40" aria-label="Option ${index + 1}" ${isSpinning ? 'disabled' : ''} />
      <button class="btn-delete" data-action="delete-option" data-index="${index}" title="Entfernen" aria-label="Option entfernen" type="button">${ICONS.trash}</button>
    `;

    list.appendChild(li);
  });

  if (spinBtn) spinBtn.disabled = currentWheel.options.length === 0 || isSpinning;
  initSortable();

  if (shouldBroadcast) {
    syncRoomOptions();
  }
}

function addOption() {
  const input = $('optionInput') as HTMLInputElement;
  if (!input) return;
  const text = input.value.trim();
  if (text && !isSpinning) {
    currentWheel.options.push(text);
    input.value = '';
    activeIndex = -1;
    renderOptionsList(false);
    drawWheel();
    scheduleAutoSave();
    const list = $('optionsList');
    if (list) list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
  }
  input.focus();
}

function resetWheelOptions() {
  if (isSpinning) return;
  if (confirm('Standard-Optionen für dieses Rad wiederherstellen?')) {
    currentWheel.options = [...DEFAULT_PRESET_WHEEL.options];
    activeIndex = -1;
    updateFocusState(-1);
    renderOptionsList(false);
    drawWheel();
    scheduleAutoSave();
  }
}

function shuffleWheelOptions() {
  if (isSpinning || currentWheel.options.length < 2) return;

  const arr = [...currentWheel.options];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }

  currentWheel.options = arr;
  activeIndex = -1;
  updateFocusState(-1);

  audio.init();
  audio.playTick(0.9);
  shakeWheel();

  renderOptionsList(false);
  drawWheel();
  scheduleAutoSave();
}

// --- CANVAS RENDERING WITH RIM PINS & PHYSICS POINTER ---
function resizeCanvas() {
  const wheelView = $('wheelView');
  if (!wheelView || wheelView.style.display === 'none') return;

  const wheelCanvas = $('wheelCanvas') as HTMLCanvasElement;
  if (!wheelCanvas) return;
  const ctx = wheelCanvas.getContext('2d');
  if (!ctx) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let displayWidth: number;
  let displayHeight: number;
  if (document.fullscreenElement) {
    displayWidth = window.innerWidth;
    displayHeight = window.innerHeight;
  } else {
    const container = wheelCanvas.parentElement;
    displayWidth = container && container.clientWidth > 0 ? container.clientWidth : 560;
    displayHeight = container && container.clientHeight > 0 ? container.clientHeight : 560;
  }

  wheelCanvas.width = Math.round(displayWidth * dpr);
  wheelCanvas.height = Math.round(displayHeight * dpr);
  wheelCanvas.style.width = `${displayWidth}px`;
  wheelCanvas.style.height = `${displayHeight}px`;

  ctx.resetTransform();
  ctx.scale(dpr, dpr);

  drawWheel();
}

function drawWheel() {
  const wheelView = $('wheelView');
  if (!wheelView || wheelView.style.display === 'none') return;

  const wheelCanvas = $('wheelCanvas') as HTMLCanvasElement;
  if (!wheelCanvas) return;
  const ctx = wheelCanvas.getContext('2d');
  if (!ctx) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = wheelCanvas.width / dpr;
  const height = wheelCanvas.height / dpr;
  if (width < 60 || height < 60) return;

  const centerX = width / 2;
  const centerY = height / 2 + 8; // leave subtle top clearance for pointer pivot
  const rawRadius = Math.min(centerX, centerY - 12) - 22;
  if (rawRadius <= 10) return;
  const radius = Math.max(10, rawRadius);
  const rimWidth = Math.max(9, Math.round(radius * 0.042));
  const hubRadius = Math.max(22, Math.min(46, radius * 0.14));

  ctx.clearRect(0, 0, width, height);

  // Soft grounded shadow under the wheel
  ctx.save();
  ctx.beginPath();
  ctx.arc(centerX, centerY + 6, radius + rimWidth * 0.65, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.filter = 'blur(16px)';
  ctx.fill();
  ctx.restore();

  if (currentWheel.options.length === 0) {
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#1c263f';
    ctx.fill();
    ctx.lineWidth = rimWidth;
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();
    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 18px "DM Sans", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Noch keine Optionen', centerX, centerY);
    drawPointer(ctx, centerX, centerY - radius - rimWidth * 0.85, Math.max(16, radius * 0.11));
    return;
  }

  const count = currentWheel.options.length;
  const sliceAngle = (2 * Math.PI) / count;

  // Slices
  for (let i = 0; i < count; i++) {
    const startAngle = currentRotation + i * sliceAngle;
    const endAngle = startAngle + sliceAngle;
    const colorSet = PALETTE[i % PALETTE.length];
    const isActive = i === activeIndex;

    ctx.beginPath();
    ctx.moveTo(centerX, centerY);
    ctx.arc(centerX, centerY, radius, startAngle, endAngle);
    ctx.closePath();

    ctx.fillStyle = colorSet.main;
    ctx.fill();

    // Crisp winning highlight
    if (isActive) {
      ctx.save();
      ctx.fillStyle = `rgba(255, 255, 255, ${0.14 + 0.14 * highlightFade})`;
      ctx.fill();
      ctx.restore();
    }

    // Fine slice divider
    ctx.lineWidth = count > 24 ? 1 : 2;
    ctx.strokeStyle = 'rgba(11, 15, 25, 0.55)';
    ctx.stroke();

    // Slice label
    ctx.save();
    ctx.translate(centerX, centerY);
    ctx.rotate(startAngle + sliceAngle / 2);
    drawUltraFittedText(ctx, currentWheel.options[i], radius, hubRadius, sliceAngle, colorSet.text, count);
    ctx.restore();
  }

  // Subtle depth shading near the outer rim
  const innerShade = ctx.createRadialGradient(centerX, centerY, radius * 0.72, centerX, centerY, radius);
  innerShade.addColorStop(0, 'rgba(0, 0, 0, 0)');
  innerShade.addColorStop(1, 'rgba(11, 15, 25, 0.22)');
  ctx.beginPath();
  ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
  ctx.fillStyle = innerShade;
  ctx.fill();

  // Outer rim ring
  ctx.beginPath();
  ctx.arc(centerX, centerY, radius + rimWidth * 0.35, 0, Math.PI * 2);
  ctx.lineWidth = rimWidth;
  ctx.strokeStyle = '#1e293b';
  ctx.stroke();

  // Thin crisp rim highlight line
  ctx.beginPath();
  ctx.arc(centerX, centerY, radius + 0.5, 0, Math.PI * 2);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.25)';
  ctx.stroke();

  // Rim pins / pegs at every slice boundary
  const pinRadius = Math.max(2.6, Math.min(4.6, radius * 0.017));
  const pinOrbit = radius + rimWidth * 0.32;
  for (let i = 0; i < count; i++) {
    const angle = currentRotation + i * sliceAngle;
    const px = centerX + Math.cos(angle) * pinOrbit;
    const py = centerY + Math.sin(angle) * pinOrbit;

    ctx.beginPath();
    ctx.arc(px, py, pinRadius, 0, Math.PI * 2);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.75)';
    ctx.stroke();
  }

  // Center cap
  ctx.save();
  ctx.beginPath();
  ctx.arc(centerX, centerY + 2, hubRadius + 1, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.fill();
  ctx.restore();

  ctx.beginPath();
  ctx.arc(centerX, centerY, hubRadius, 0, Math.PI * 2);
  ctx.fillStyle = '#1e293b';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(centerX, centerY, hubRadius * 0.78, 0, Math.PI * 2);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(centerX, centerY, hubRadius * 0.28, 0, Math.PI * 2);
  ctx.fillStyle = '#ec4899';
  ctx.fill();

  // Physics-driven top pointer overlapping the pin ring
  const pivotY = centerY - radius - rimWidth * 1.15;
  const pointerLen = Math.max(24, Math.min(40, radius * 0.145));
  drawPointer(ctx, centerX, pivotY, pointerLen);
}

function drawPointer(ctx: CanvasRenderingContext2D, pivotX: number, pivotY: number, length: number) {
  ctx.save();
  ctx.translate(pivotX, pivotY);
  ctx.rotate(pointerAngleRad);

  const halfW = length * 0.42;

  // Soft pointer shadow
  ctx.save();
  ctx.translate(0, 3);
  ctx.beginPath();
  ctx.moveTo(-halfW, 0);
  ctx.lineTo(halfW, 0);
  ctx.lineTo(0, length);
  ctx.closePath();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.fill();
  ctx.restore();

  // Pointer blade
  ctx.beginPath();
  ctx.moveTo(-halfW, 0);
  ctx.quadraticCurveTo(0, -halfW * 0.85, halfW, 0);
  ctx.lineTo(0, length);
  ctx.closePath();
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#0f172a';
  ctx.stroke();

  // Pivot pin
  ctx.beginPath();
  ctx.arc(0, 1, Math.max(4, halfW * 0.42), 0, Math.PI * 2);
  ctx.fillStyle = '#ec4899';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#0f172a';
  ctx.stroke();

  ctx.restore();
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + ellipsis).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, Math.max(1, lo)).trimEnd() + ellipsis;
}

function drawUltraFittedText(
  ctx: CanvasRenderingContext2D,
  rawText: string,
  radius: number,
  hubRadius: number,
  sliceAngle: number,
  textColor: string,
  count: number
) {
  const text = rawText.trim();
  if (!text) return;

  const outerMargin = Math.max(16, radius * 0.075);
  const innerMargin = hubRadius + Math.max(14, radius * 0.055);
  const availableLength = Math.max(36, radius - outerMargin - innerMargin);

  // Chord height at 68% radius (where text is widest and reads best)
  const labelRadius = radius - outerMargin - availableLength * 0.35;
  const maxArcHeight = Math.max(10, 2 * labelRadius * Math.sin(sliceAngle / 2) * 0.72);

  // Determine ideal crisp font size without distortion
  const byCount = Math.floor((radius * 0.085) * Math.min(1, 14 / Math.max(10, count)));
  const byArc = Math.floor(maxArcHeight * 0.85);
  let fontSize = Math.max(9.5, Math.min(22, byCount, byArc));
  if (count <= 6) fontSize = Math.min(22, Math.max(14, byArc * 0.65));

  ctx.font = `700 ${fontSize}px "DM Sans", system-ui, -apple-system, sans-serif`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = textColor;

  const startX = radius - outerMargin;

  // Decide between 1 or 2 clean lines only when slice has room vertically
  const singleWidth = ctx.measureText(text).width;
  const canWrap = maxArcHeight >= fontSize * 2.3 && singleWidth > availableLength && text.includes(' ');

  if (canWrap) {
    const words = text.split(/\s+/);
    let bestLine1 = '';
    let bestLine2 = '';
    let bestDiff = Infinity;

    for (let split = 1; split < words.length; split++) {
      const l1 = words.slice(0, split).join(' ');
      const l2 = words.slice(split).join(' ');
      const diff = Math.abs(ctx.measureText(l1).width - ctx.measureText(l2).width);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestLine1 = l1;
        bestLine2 = l2;
      }
    }

    const line1 = truncateText(ctx, bestLine1, availableLength);
    const line2 = truncateText(ctx, bestLine2, availableLength);
    const lineGap = fontSize * 1.16;

    ctx.fillText(line1, startX, -lineGap / 2);
    ctx.fillText(line2, startX, lineGap / 2);
  } else {
    // Slightly reduce font size once before truncating (no squashing!)
    if (singleWidth > availableLength && fontSize > 10.5) {
      const shrunk = Math.max(10, Math.floor(fontSize * Math.max(0.8, availableLength / singleWidth)));
      fontSize = shrunk;
      ctx.font = `700 ${fontSize}px "DM Sans", system-ui, -apple-system, sans-serif`;
    }
    const finalLine = truncateText(ctx, text, availableLength);
    ctx.fillText(finalLine, startX, 0);
  }
}

// --- SPIN PHYSICS & PIN-POINTER INTERACTION ---
function easeSuspense(t: number): number {
  // Smooth, suspenseful long tail deceleration (quintic blend)
  const inv = 1 - t;
  return 1 - Math.pow(inv, 4.4);
}

function updatePointerPhysics(deltaSec: number, pinPassed: boolean, speedAbs: number) {
  // When a rim pin sweeps past the pointer blade, kick the flap proportionally
  if (pinPassed) {
    const impulse = Math.min(0.62, 0.24 + speedAbs * 1.25);
    pointerAngleRad = -Math.max(Math.abs(pointerAngleRad), impulse);
    pointerVelRad = 0;
  }

  // Damped spring returning flap smoothly toward 0 (resting vertical)
  const stiffness = 175;
  const damping = 16;
  const springForce = -stiffness * pointerAngleRad;
  const dampForce = -damping * pointerVelRad;
  pointerVelRad += (springForce + dampForce) * deltaSec;
  pointerAngleRad += pointerVelRad * deltaSec;

  // Clamp physical travel
  if (pointerAngleRad > 0.22) {
    pointerAngleRad = 0.22;
    pointerVelRad *= -0.3;
  } else if (pointerAngleRad < -0.78) {
    pointerAngleRad = -0.78;
    pointerVelRad = 0;
  }
}

function startPointerSettleLoop() {
  if (pointerSettleRaf !== null) cancelAnimationFrame(pointerSettleRaf);
  let lastTs = performance.now();

  const step = (ts: number) => {
    const dt = Math.min(0.032, Math.max(0.004, (ts - lastTs) / 1000));
    lastTs = ts;
    updatePointerPhysics(dt, false, 0);
    drawWheel();

    if (Math.abs(pointerAngleRad) > 0.004 || Math.abs(pointerVelRad) > 0.02) {
      pointerSettleRaf = requestAnimationFrame(step);
    } else {
      pointerAngleRad = 0;
      pointerVelRad = 0;
      pointerSettleRaf = null;
      drawWheel();
    }
  };
  pointerSettleRaf = requestAnimationFrame(step);
}

function startHighlightLoop() {
  if (highlightAnimId !== null) cancelAnimationFrame(highlightAnimId);
  const start = performance.now();
  const loop = (ts: number) => {
    if (activeIndex === -1 || isSpinning) {
      highlightAnimId = null;
      return;
    }
    highlightFade = (Math.sin((ts - start) / 380) + 1) / 2;
    drawWheel();
    highlightAnimId = requestAnimationFrame(loop);
  };
  highlightAnimId = requestAnimationFrame(loop);
}

function startSpin() {
  closeModal();
  if (isSpinning || currentWheel.options.length === 0) return;

  audio.init();
  isSpinning = true;
  if (pointerSettleRaf !== null) {
    cancelAnimationFrame(pointerSettleRaf);
    pointerSettleRaf = null;
  }

  const spinBtn = $('spinBtn') as HTMLButtonElement;
  if (spinBtn) spinBtn.disabled = true;
  activeIndex = -1;
  lastTickPinIndex = -1;

  if (socket && socket.connected) {
    socket.emit('notify_pc_spun', { room: currentWheel.id });
  }

  const count = currentWheel.options.length;
  const sliceAngle = (2 * Math.PI) / count;
  const startRotation = currentRotation;
  const extraSpins = (Math.floor(Math.random() * 3) + 6) * 2 * Math.PI;
  const twoPi = 2 * Math.PI;
  const currentMod = ((startRotation % twoPi) + twoPi) % twoPi;

  let targetRotation: number;
  let safeMaxSettle = sliceAngle * 0.04;

  if (config._focusState !== -1 && config._focusState < count) {
    // Natural spread across the target slice (including closer to edges!) with safe margin from borders
    const safeMargin = 0.08;
    const maxSpread = 0.5 - safeMargin; // 0.42
    const naturalOffset = (Math.random() * 2 - 1) * maxSpread * sliceAngle;
    const desiredPointerAngle = config._focusState * sliceAngle + sliceAngle / 2 + naturalOffset;

    const requiredMod = ((1.5 * Math.PI - desiredPointerAngle) % twoPi + twoPi) % twoPi;
    const deltaMod = (requiredMod - currentMod + twoPi) % twoPi;
    targetRotation = startRotation + extraSpins + deltaMod;

    // Keep tiny final settle safely inside slice margin
    const distToEdge = (maxSpread * sliceAngle) - Math.abs(naturalOffset);
    safeMaxSettle = Math.max(0.005, Math.min(safeMaxSettle, distToEdge * 0.5));
  } else {
    targetRotation = startRotation + extraSpins + Math.random() * twoPi;
  }

  // Slight organic duration variance (±6%)
  const duration = Math.max(1200, config.spinDuration * (0.94 + Math.random() * 0.12));

  let startTime: number | null = null;
  let lastTimestamp: number | null = null;
  let lastRotation = startRotation;

  function spinLoop(timestamp: number) {
    if (!startTime) startTime = timestamp;
    if (!lastTimestamp) lastTimestamp = timestamp;

    const elapsed = timestamp - startTime;
    const deltaMs = Math.max(4, Math.min(34, timestamp - lastTimestamp));
    lastTimestamp = timestamp;

    const progress = Math.min(elapsed / duration, 1);

    // Base suspenseful rotation + subtle damped settle at the very end (never crosses divider)
    let rot = startRotation + (targetRotation - startRotation) * easeSuspense(progress);
    if (progress > 0.9 && progress < 1) {
      const localT = (progress - 0.9) / 0.1;
      const settle = Math.sin(localT * Math.PI * 1.5) * Math.exp(-localT * 4) * safeMaxSettle * 0.35;
      rot += settle;
    }
    currentRotation = rot;

    currentVelocity = (currentRotation - lastRotation) / (deltaMs / 16.66);
    lastRotation = currentRotation;

    const pinPassed = checkPinCrossing();
    updatePointerPhysics(deltaMs / 1000, pinPassed, Math.abs(currentVelocity));
    drawWheel();

    if (progress < 1) {
      requestAnimationFrame(spinLoop);
    } else {
      currentRotation = targetRotation;
      currentVelocity = 0;
      isSpinning = false;
      const btn = $('spinBtn') as HTMLButtonElement;
      if (btn) btn.disabled = false;
      startPointerSettleLoop();
      handleResult();
    }
  }

  requestAnimationFrame(spinLoop);
}

function checkPinCrossing(): boolean {
  const count = currentWheel.options.length;
  if (count === 0) return false;

  const sliceAngle = (2 * Math.PI) / count;
  const twoPi = 2 * Math.PI;
  const pointerAngle = ((1.5 * Math.PI - currentRotation) % twoPi + twoPi) % twoPi;
  const currentPinSegment = Math.floor(pointerAngle / sliceAngle);

  const crossed = lastTickPinIndex !== -1 && currentPinSegment !== lastTickPinIndex;
  lastTickPinIndex = currentPinSegment;

  if (crossed) {
    const speedFactor = Math.min(1, Math.abs(currentVelocity) * 1.5);
    audio.playTick(speedFactor);
  }
  return crossed;
}

function handleResult() {
  const count = currentWheel.options.length;
  if (count === 0) return;

  const sliceAngle = (2 * Math.PI) / count;
  const twoPi = 2 * Math.PI;
  const pointerAngle = ((1.5 * Math.PI - currentRotation) % twoPi + twoPi) % twoPi;

  activeIndex = Math.min(count - 1, Math.floor(pointerAngle / sliceAngle));
  const winner = currentWheel.options[activeIndex];
  const color = PALETTE[activeIndex % PALETTE.length].main;

  // Reset single-use trap after spin lands
  config._focusState = -1;

  startHighlightLoop();
  audio.playFanfare();

  // Mirror winning result live to connected remote(s)
  if (socket && socket.connected) {
    socket.emit('spin_result', {
      room: currentWheel.id,
      winner,
      winnerIndex: activeIndex,
      timestamp: Date.now(),
    });
  }

  const winnerText = $('winnerText');
  const winnerSwatch = $('winnerSwatch');
  const winnerModal = $('winnerModal');
  if (winnerSwatch) winnerSwatch.style.background = color;
  if (winnerText && winnerModal) {
    winnerText.textContent = winner;
    winnerText.style.color = color;
    winnerModal.classList.add('active');
    winnerModal.style.display = 'flex';
  }
  triggerConfetti();
}

function triggerConfetti() {
  const confettiFunc = (window as any).confetti;
  if (typeof confettiFunc !== 'function') return;

  try {
    confettiFunc({
      particleCount: 95,
      spread: 72,
      origin: { y: 0.62 },
      colors: PALETTE.map((p) => p.main),
    });
  } catch {}
}

function closeModal() {
  const modal = $('winnerModal');
  if (modal) {
    modal.classList.remove('active');
    modal.style.display = 'none';
  }
  activeIndex = -1;
  if (highlightAnimId !== null) {
    cancelAnimationFrame(highlightAnimId);
    highlightAnimId = null;
  }
  drawWheel();
  const spinBtn = $('spinBtn') as HTMLButtonElement;
  if (spinBtn && !spinBtn.disabled) spinBtn.focus();
}

function handleRemoteSfx(effect: string) {
  audio.init();
  if (effect === 'confetti') {
    triggerConfetti();
  } else if (effect === 'cheer') {
    audio.playCheer();
    triggerConfetti();
  } else if (effect === 'drumroll') {
    audio.playDrumroll();
  } else if (effect === 'fail') {
    audio.playFail();
    shakeWheel();
  }
}

function shakeWheel() {
  const wrapper = document.querySelector('.wheel-wrapper') as HTMLElement;
  if (!wrapper) return;
  wrapper.style.transition = 'transform 0.08s ease';
  let count = 0;
  const interval = setInterval(() => {
    count++;
    const x = (Math.random() - 0.5) * 12;
    const y = (Math.random() - 0.5) * 12;
    wrapper.style.transform = `translate(${x}px, ${y}px)`;
    if (count > 5) {
      clearInterval(interval);
      wrapper.style.transform = '';
    }
  }, 45);
}

function syncVolumeUI(val: number) {
  const slider = $('devVol') as HTMLInputElement | null;
  const display = $('volDisplay');
  const pct = Math.round(val * 100);
  if (slider) slider.value = String(pct);
  if (display) display.textContent = audio.isMuted ? 'Stumm' : `${pct}%`;
}

function toggleFullscreen() {
  const canvas = $('wheelCanvas');
  const target = canvas?.parentElement || document.documentElement;
  if (!document.fullscreenElement) {
    target.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

function updateFocusState(index: number) {
  if (isNaN(index)) index = -1;
  config._focusState = index >= currentWheel.options.length || index < 0 ? -1 : index;

  const input = $('devFocus') as HTMLInputElement | null;
  const nameDisplay = $('devFocusName');
  if (input && parseInt(input.value, 10) !== config._focusState) {
    input.value = String(config._focusState);
  }
  if (nameDisplay) {
    if (config._focusState === -1) {
      nameDisplay.textContent = 'Auto (Zufall)';
      nameDisplay.style.color = '#94a3b8';
    } else {
      nameDisplay.textContent = `Ziel [${config._focusState + 1}]: ${currentWheel.options[config._focusState]}`;
      nameDisplay.style.color = '#38bdf8';
    }
  }
}

// Hidden Dev Console [K]
function buildDevConsole() {
  if (document.getElementById('devConsolePanel')) return;

  const panel = document.createElement('div');
  panel.id = 'devConsolePanel';
  panel.style.cssText = `
    position: fixed; top: 16px; left: 16px; background: rgba(15, 23, 42, 0.96);
    color: #f8fafc; padding: 14px; border-radius: 12px; font-family: monospace; font-size: 12px;
    z-index: 10000; display: none; border: 1px solid #334155; box-shadow: 0 12px 30px rgba(0,0,0,0.5);
    backdrop-filter: blur(6px); width: 250px;
  `;

  panel.innerHTML = `
    <div style="font-weight: bold; margin-bottom: 10px; color: #38bdf8; border-bottom: 1px solid #334155; padding-bottom: 6px; display: flex; justify-content: space-between;">
      <span>Dev-Engine Settings</span>
      <span style="color: #64748b;">[K]</span>
    </div>
    <div style="margin-bottom: 10px;">
      <label style="display: block; margin-bottom: 4px;">Lautstärke (<span id="volDisplay">${Math.round(audio.volume * 100)}%</span>)</label>
      <input type="range" id="devVol" min="0" max="100" value="${Math.round(audio.volume * 100)}" style="width: 100%;">
    </div>
    <div style="margin-bottom: 10px;">
      <label style="display: block; margin-bottom: 4px;">Drehzeit (ms)</label>
      <input type="number" id="devDur" value="${config.spinDuration}" step="500" min="1000" style="width: 100%; background: #1e293b; color: #fff; border: 1px solid #475569; padding: 5px; border-radius: 6px;">
    </div>
    <div>
      <label style="display: block; margin-bottom: 4px;">Ziel-Index (-1 = Auto)</label>
      <input type="number" id="devFocus" value="-1" min="-1" style="width: 100%; background: #1e293b; color: #fff; border: 1px solid #475569; padding: 5px; border-radius: 6px;">
      <div id="devFocusName" style="color: #94a3b8; margin-top: 5px; font-weight: bold;">Auto (Zufall)</div>
    </div>
  `;

  document.body.appendChild(panel);

  $('devVol')?.addEventListener('input', (e) => {
    const val = parseInt((e.target as HTMLInputElement).value, 10) / 100;
    syncVolumeUI(audio.setVolume(val));
  });

  $('devDur')?.addEventListener('input', (e) => {
    config.spinDuration = Math.max(1000, parseInt((e.target as HTMLInputElement).value, 10) || 6000);
  });

  $('devFocus')?.addEventListener('input', (e) => {
    updateFocusState(parseInt((e.target as HTMLInputElement).value, 10));
  });
}

// --- EVENT LISTENERS ---
function setupEventListeners() {
  const wheelsGrid = $('wheelsGrid');
  if (wheelsGrid) {
    wheelsGrid.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement).closest('button');
      if (!target) return;
      const action = target.dataset.action;
      const id = target.dataset.id;
      if (!id) return;

      const wheel = allWheels.find((w) => w.id === id);
      if (!wheel) return;

      if (action === 'start') {
        openWheel(wheel);
      } else if (action === 'edit') {
        openWheelModal(wheel);
      } else if (action === 'delete') {
        if (id === DEFAULT_PRESET_WHEEL.id) return;
        if (confirm(`Glücksrad "${wheel.title}" wirklich löschen?`)) {
          const performDelete = async (token?: string) => {
            const delRes = await deleteWheelFromFirebase(id, { roomToken: token ?? roomTokens.get(id) });
            if (delRes.passwordRequired) {
              openPasswordPrompt(
                id,
                `Passwort für „${wheel.title}“`,
                'Bitte Passwort eingeben, um dieses Rad zu löschen.',
                (unlockedToken) => {
                  roomTokens.set(id, unlockedToken);
                  performDelete(unlockedToken);
                }
              );
              return;
            }
            roomTokens.delete(id);
            allWheels = allWheels.filter((w) => w.id !== id);
            if (currentWheel.id === id) {
              currentWheel = { ...DEFAULT_PRESET_WHEEL, options: [...DEFAULT_PRESET_WHEEL.options] };
            }
            renderHubView();
          };
          performDelete();
        }
      }
    });
  }

  const optionsList = $('optionsList');
  if (optionsList) {
    optionsList.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button');
      if (btn && btn.dataset.action === 'delete-option') {
        const idx = parseInt(btn.dataset.index || '-1', 10);
        if (idx >= 0 && !isSpinning) {
          currentWheel.options.splice(idx, 1);
          activeIndex = -1;
          if (config._focusState >= currentWheel.options.length) updateFocusState(-1);
          renderOptionsList(false);
          drawWheel();
          scheduleAutoSave();
        }
      }
    });

    optionsList.addEventListener('input', (e) => {
      const input = e.target as HTMLInputElement;
      if (input && input.classList.contains('option-text')) {
        const idx = parseInt(input.dataset.index || '-1', 10);
        const text = input.value;
        if (idx >= 0 && text.trim()) {
          currentWheel.options[idx] = text.trim();
          drawWheel();
          scheduleAutoSave();
        }
      }
    });

    optionsList.addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement;
      if (input && input.classList.contains('option-text')) {
        const idx = parseInt(input.dataset.index || '-1', 10);
        if (idx >= 0 && !input.value.trim()) {
          input.value = currentWheel.options[idx] || '';
        }
      }
    });
  }

  $('btnBackToHub')?.addEventListener('click', backToHub);
  $('btnReturnToWheel')?.addEventListener('click', () => openWheel(currentWheel));
  $('btnEditCurrentWheel')?.addEventListener('click', () => openWheelModal(currentWheel));
  $('btnCreateNewWheel')?.addEventListener('click', () => openWheelModal());
  $('btnCreateNewWheelFromTop')?.addEventListener('click', () => openWheelModal());
  $('btnCloseWheelModal')?.addEventListener('click', closeWheelModal);
  $('wheelModal')?.addEventListener('click', (e) => {
    if (e.target === $('wheelModal')) closeWheelModal();
  });
  $('wheelForm')?.addEventListener('submit', handleSaveWheelForm as any);

  $('btnCancelPasswordPrompt')?.addEventListener('click', closePasswordPrompt);
  $('passwordPromptModal')?.addEventListener('click', (e) => {
    if (e.target === $('passwordPromptModal')) closePasswordPrompt();
  });
  $('passwordPromptForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('passwordPromptInput') as HTMLInputElement | null;
    const errEl = $('passwordPromptError');
    const submitBtn = $('btnSubmitPasswordPrompt') as HTMLButtonElement | null;
    const pw = input?.value || '';
    if (!pw || !pendingPasswordRoomId) return;

    if (errEl) errEl.textContent = '';
    if (submitBtn) submitBtn.disabled = true;
    const res = await unlockRoomPassword(pendingPasswordRoomId, pw);
    if (submitBtn) submitBtn.disabled = false;

    if (res.ok) {
      const cb = pendingPasswordCallback;
      const token = res.token || '';
      if (token) roomTokens.set(pendingPasswordRoomId, token);
      closePasswordPrompt();
      cb?.(token);
    } else {
      if (errEl) errEl.textContent = res.error || 'Falsches Passwort.';
      input?.select();
    }
  });

  $('addForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    addOption();
  });
  $('resetBtn')?.addEventListener('click', resetWheelOptions);
  $('btnShuffleOptions')?.addEventListener('click', shuffleWheelOptions);
  $('btnSaveCurrentWheel')?.addEventListener('click', () => scheduleAutoSave(true));

  $('spinBtn')?.addEventListener('click', () => {
    audio.init();
    startSpin();
  });

  $('wheelCanvas')?.addEventListener('click', () => {
    audio.init();
    if (!isSpinning && currentWheel.options.length > 0) startSpin();
  });

  $('closeModalBtn')?.addEventListener('click', closeModal);
  $('winnerModal')?.addEventListener('click', (e) => {
    if (e.target === $('winnerModal')) closeModal();
  });

  const durationInput = $('durationInput');
  if (durationInput) {
    durationInput.addEventListener('change', (e) => {
      const val = parseFloat((e.target as HTMLInputElement).value);
      if (!isNaN(val)) setSpinDurationSeconds(val);
    });
  }

  document.querySelectorAll('.btn-duration-preset').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const sec = parseFloat((e.currentTarget as HTMLElement).dataset.sec || '6');
      setSpinDurationSeconds(sec);
    });
  });

  window.addEventListener('resize', resizeCanvas);
  document.addEventListener('fullscreenchange', resizeCanvas);

  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA'].includes((document.activeElement as HTMLElement)?.tagName) && e.code !== 'Escape') {
      return;
    }

    const key = e.key.toLowerCase();

    // Dev-Konsole [K]
    if (key === 'k') {
      e.preventDefault();
      const panel = $('devConsolePanel');
      if (panel) panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
      return;
    }

    // Diskrete Zielwahl [1-9] und Reset [0]
    if (e.key >= '1' && e.key <= '9') {
      const targetIdx = parseInt(e.key, 10) - 1;
      if (targetIdx < currentWheel.options.length) {
        updateFocusState(targetIdx);
      }
      return;
    }
    if (e.key === '0') {
      updateFocusState(-1);
      return;
    }

    // Lautstärke [+ / Pfeil hoch] und [- / Pfeil runter]
    if (e.key === '+' || e.key === 'ArrowUp') {
      e.preventDefault();
      syncVolumeUI(audio.setVolume(audio.volume + 0.1));
      return;
    }
    if (e.key === '-' || e.key === 'ArrowDown') {
      e.preventDefault();
      syncVolumeUI(audio.setVolume(audio.volume - 0.1));
      return;
    }

    // Vollbild [F]
    if (key === 'f') {
      e.preventDefault();
      toggleFullscreen();
      return;
    }

    // Stummschalten [M]
    if (key === 'm') {
      e.preventDefault();
      audio.toggleMute();
      syncVolumeUI(audio.volume);
      return;
    }

    // Drehen per Leertaste [Space]
    const wheelView = $('wheelView');
    if (e.code === 'Space' && !isSpinning && wheelView && wheelView.style.display !== 'none' && currentWheel.options.length > 0) {
      e.preventDefault();
      audio.init();
      startSpin();
      return;
    }

    if (e.code === 'Escape') {
      closeModal();
      closeWheelModal();
      closePasswordPrompt();
    }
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
