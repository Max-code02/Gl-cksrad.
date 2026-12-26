import express from 'express';
import type { Request, Response } from 'express';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import type { Socket } from 'socket.io';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '1mb' }));

const server = http.createServer(app);

// Socket.io mit verfeinerten Ping-Einstellungen für stabile Mobilverbindungen
const io = new SocketIOServer(server, {
  cors: { origin: '*' },
  pingInterval: 10000,
  pingTimeout: 5000,
});

// 0. PASSWORTSCHUTZ FÜR /remote (Konfigurierbar via REMOTE_PASSWORD oder MASTER_PIN)
const REMOTE_PIN = String(process.env.REMOTE_PASSWORD || process.env.MASTER_PIN || '9999');
const REMOTE_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const validRemoteTokens = new Map<string, number>();
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function hashSecret(val: string): Buffer {
  return crypto.createHash('sha256').update(val).digest();
}

function verifyPassword(input: string): boolean {
  if (typeof input !== 'string' || !input) return false;
  return crypto.timingSafeEqual(hashSecret(input), hashSecret(REMOTE_PIN));
}

function createRemoteToken(): string {
  const token = crypto.randomBytes(32).toString('hex');
  validRemoteTokens.set(token, Date.now() + REMOTE_TOKEN_TTL_MS);
  return token;
}

function isValidRemoteToken(token: unknown): boolean {
  if (typeof token !== 'string' || !token) return false;
  const expiresAt = validRemoteTokens.get(token);
  if (!expiresAt) return false;
  if (Date.now() > expiresAt) {
    validRemoteTokens.delete(token);
    return false;
  }
  return true;
}

function extractRequestToken(req: Request): string {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  const headerToken = req.headers['x-remote-token'];
  if (typeof headerToken === 'string') return headerToken.trim();
  return '';
}

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 5 * 60 * 1000 });
    return true;
  }
  if (entry.count >= 12) return false;
  entry.count += 1;
  return true;
}

// 1. PERSISTENTER GLÜCKSRAD-SPEICHER (Datei-Fallback + RAM)
const DATA_DIR = path.join(__dirname, 'data');
const WHEELS_FILE = path.join(DATA_DIR, 'wheels.json');

interface StoredWheel {
  id: string;
  title: string;
  options: string[];
  spinDuration: number;
  updatedAt: number;
}

interface SpinResult {
  room: string;
  winner: string;
  winnerIndex: number;
  timestamp: number;
}

interface RoomData {
  options: string[];
  title?: string;
  spinDuration?: number;
  forcedMainTarget: number;
  lastSpinTime: number;
  lastResult: SpinResult | null;
}

const DEFAULT_WHEEL: StoredWheel = {
  id: 'standard',
  title: 'Standard Glücksrad',
  spinDuration: 6000,
  updatedAt: 1,
  options: [
    '10 Punkte',
    'Popcorn (groß)',
    '5 Punkte',
    '20 Punkte',
    '5 Punkte',
    '10 Punkte',
    'Popcorn (klein)',
    '10 Punkte',
    'Niete',
    '20 Punkte',
    '30 Punkte',
    '5 Punkte',
    '10 Punkte',
    'Niete',
    '20 Punkte',
    '5 Punkte',
  ],
};

let storedWheels: StoredWheel[] = [];

function normalizeId(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]/g, '');
}

function sanitizeOptions(opts: unknown): string[] {
  if (!Array.isArray(opts)) return [];
  return opts
    .slice(0, 120)
    .map((o) => String(o ?? '').trim().substring(0, 60))
    .filter((o) => o.length > 0);
}

function loadWheelsFromDisk(): StoredWheel[] {
  try {
    if (fs.existsSync(WHEELS_FILE)) {
      const raw = fs.readFileSync(WHEELS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const cleaned: StoredWheel[] = parsed
          .map((w: any) => ({
            id: normalizeId(w.id),
            title: String(w.title || w.id || 'Glücksrad').trim().substring(0, 60),
            options: sanitizeOptions(w.options),
            spinDuration: Math.max(1000, Math.min(30000, Number(w.spinDuration) || 6000)),
            updatedAt: Number(w.updatedAt) || Date.now(),
          }))
          .filter((w) => w.id.length > 0);
        if (!cleaned.some((w) => w.id === DEFAULT_WHEEL.id)) {
          cleaned.unshift({ ...DEFAULT_WHEEL });
        }
        return cleaned;
      }
    }
  } catch (err) {
    console.warn('[WARN] Konnte data/wheels.json nicht laden:', err);
  }
  return [{ ...DEFAULT_WHEEL }];
}

function saveWheelsToDisk() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpFile = `${WHEELS_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(storedWheels, null, 2), 'utf-8');
    fs.renameSync(tmpFile, WHEELS_FILE);
  } catch (err) {
    console.warn('[WARN] Konnte data/wheels.json nicht schreiben:', err);
  }
}

storedWheels = loadWheelsFromDisk();

function upsertStoredWheel(wheel: Partial<StoredWheel> & { id: string }): StoredWheel | null {
  const id = normalizeId(wheel.id);
  if (!id) return null;

  const existingIdx = storedWheels.findIndex((w) => w.id === id);
  const existing = existingIdx >= 0 ? storedWheels[existingIdx] : undefined;
  const hasExplicitOptions = Array.isArray(wheel.options);
  const options = hasExplicitOptions ? sanitizeOptions(wheel.options) : existing?.options || [];

  const next: StoredWheel = {
    id,
    title: String(wheel.title ?? existing?.title ?? id).trim().substring(0, 60) || id,
    options,
    spinDuration: Math.max(1000, Math.min(30000, Number(wheel.spinDuration ?? existing?.spinDuration ?? 6000) || 6000)),
    updatedAt: Number(wheel.updatedAt) || Date.now(),
  };

  if (existingIdx >= 0) {
    storedWheels[existingIdx] = next;
  } else {
    storedWheels.unshift(next);
  }

  saveWheelsToDisk();
  return next;
}

// 2. ZENTRALER RAUM-SPEICHER (Passwortfrei für alle sichtbar)
const SPIN_COOLDOWN_MS = 600;
const rooms: Record<string, RoomData> = {};

function getOrCreateRoom(roomName: string): string {
  const cleanName = String(roomName).toLowerCase().trim();
  if (!rooms[cleanName]) {
    const saved = storedWheels.find((w) => w.id === cleanName);
    rooms[cleanName] = {
      options: saved ? [...saved.options] : [],
      title: saved?.title,
      spinDuration: saved?.spinDuration,
      forcedMainTarget: -1,
      lastSpinTime: 0,
      lastResult: null,
    };
  }
  return cleanName;
}

interface ActiveRoomInfo {
  clientsCount: number;
  isOnline: boolean;
  title?: string;
  optionsCount: number;
  lastResult: SpinResult | null;
}

function getActiveRoomsMap(): Record<string, ActiveRoomInfo> {
  const map: Record<string, ActiveRoomInfo> = {};
  const allRoomNames = new Set<string>([
    ...Object.keys(rooms),
    ...storedWheels.map((w) => w.id),
  ]);

  for (const roomName of allRoomNames) {
    const count = io.sockets.adapter.rooms.get(roomName)?.size || 0;
    const room = rooms[roomName];
    const saved = storedWheels.find((w) => w.id === roomName);
    map[roomName] = {
      clientsCount: count,
      isOnline: count > 0,
      title: room?.title || saved?.title || roomName,
      optionsCount: room?.options?.length || saved?.options?.length || 0,
      lastResult: room?.lastResult || null,
    };
  }
  return map;
}

const REMOTE_ADMINS_ROOM = '__remote_admins__';

function broadcastActiveRooms() {
  io.to(REMOTE_ADMINS_ROOM).emit('active_rooms_status', getActiveRoomsMap());
}

// 3. SOCKET.IO REAL-TIME LOGIK (PC offen, Remote passwortgeschützt)
io.on('connection', (socket: Socket) => {
  const time = () => new Date().toLocaleTimeString('de-DE');
  console.log(`[+] [${time()}] Gerät verbunden: ${socket.id}`);

  let currentRoom: string | null = null;
  let isRemoteAdmin = false;

  socket.on('remote_auth', (data: any = {}) => {
    const token = typeof data?.token === 'string' ? data.token : '';
    if (isValidRemoteToken(token)) {
      isRemoteAdmin = true;
      socket.join(REMOTE_ADMINS_ROOM);
      socket.emit('remote_auth_result', { ok: true });
      socket.emit('active_rooms_status', getActiveRoomsMap());
    } else {
      isRemoteAdmin = false;
      socket.leave(REMOTE_ADMINS_ROOM);
      socket.emit('remote_auth_result', { ok: false, message: 'Sitzung abgelaufen. Bitte neu anmelden.' });
    }
  });

  socket.on('remote_logout', () => {
    isRemoteAdmin = false;
    socket.leave(REMOTE_ADMINS_ROOM);
  });

  socket.on('join_room', (data: any = {}) => {
    const inputStr = typeof data === 'string' ? data : data?.roomName || data?.room || '';
    const cleanInput = String(inputStr).trim();
    if (!cleanInput) return;

    const roomName = getOrCreateRoom(cleanInput);

    if (currentRoom && currentRoom !== roomName) {
      socket.leave(currentRoom);
    }

    currentRoom = roomName;
    socket.join(currentRoom);

    if (data && Array.isArray(data.options) && data.options.length > 0) {
      rooms[currentRoom].options = sanitizeOptions(data.options);
    }
    if (data && typeof data.title === 'string' && data.title.trim()) {
      rooms[currentRoom].title = data.title.trim().substring(0, 60);
    }

    const roomData = rooms[currentRoom];
    const roomClientsCount = io.sockets.adapter.rooms.get(currentRoom)?.size || 1;

    socket.emit('init_state', {
      room: currentRoom,
      title: roomData.title,
      options: roomData.options,
      forcedMainTarget: isRemoteAdmin ? roomData.forcedMainTarget : -1,
      clientsCount: roomClientsCount,
      lastResult: roomData.lastResult,
    });

    io.to(currentRoom).emit('client_count_changed', { count: roomClientsCount });
    broadcastActiveRooms();
  });

  socket.on('get_active_rooms', () => {
    if (!isRemoteAdmin) {
      socket.emit('remote_auth_result', { ok: false, message: 'Passwort erforderlich.' });
      return;
    }
    socket.emit('active_rooms_status', getActiveRoomsMap());
  });

  socket.on('request_sync', (data: any = {}) => {
    const targetRoom = data?.room ? String(data.room).toLowerCase().trim() : currentRoom;
    if (!targetRoom) return;
    const roomName = getOrCreateRoom(targetRoom);
    const roomData = rooms[roomName];
    socket.emit('init_state', {
      room: roomName,
      title: roomData.title,
      options: roomData.options,
      forcedMainTarget: isRemoteAdmin ? roomData.forcedMainTarget : -1,
      clientsCount: io.sockets.adapter.rooms.get(roomName)?.size || 1,
      lastResult: roomData.lastResult,
    });
  });

  socket.on('sync_options', (data: any = {}) => {
    const targetRoom = data?.room ? String(data.room).toLowerCase().trim() : currentRoom;
    if (!targetRoom) return;
    const roomName = getOrCreateRoom(targetRoom);

    if (data && typeof data.title === 'string' && data.title.trim()) {
      rooms[roomName].title = data.title.trim().substring(0, 60);
    }
    if (data && typeof data.spinDuration === 'number' && data.spinDuration > 0) {
      rooms[roomName].spinDuration = Math.max(1000, Math.min(30000, data.spinDuration));
    }
    if (data && Array.isArray(data.options)) {
      rooms[roomName].options = sanitizeOptions(data.options);
      // Do not echo back to the sender socket
      socket.to(roomName).emit('update_options', {
        room: roomName,
        options: rooms[roomName].options,
        title: rooms[roomName].title,
        updatedAt: Number(data?.updatedAt) || Date.now(),
        clientId: data?.clientId,
      });
      broadcastActiveRooms();
    }
  });

  socket.on('set_forced_main_target', (data: any) => {
    if (!isRemoteAdmin) {
      socket.emit('remote_auth_result', { ok: false, message: 'Passwort erforderlich.' });
      return;
    }
    const targetRoom = data?.room ? String(data.room).toLowerCase().trim() : currentRoom;
    if (!targetRoom) return;
    const roomName = getOrCreateRoom(targetRoom);

    if (data && typeof data.targetIndex === 'number') {
      rooms[roomName].forcedMainTarget = data.targetIndex;
      io.to(roomName).emit('arm_pc_trap', { targetIndex: rooms[roomName].forcedMainTarget });
    }
  });

  socket.on('notify_pc_spun', (data: any = {}) => {
    const targetRoom = data?.room ? String(data.room).toLowerCase().trim() : currentRoom;
    if (!targetRoom) return;
    const roomName = getOrCreateRoom(targetRoom);

    rooms[roomName].forcedMainTarget = -1;
    io.to(roomName).emit('wheel_spun_on_pc', { room: roomName });
  });

  // Live-Ergebnis vom PC sofort ans Handy spiegeln
  socket.on('spin_result', (data: any = {}) => {
    const targetRoom = data?.room ? String(data.room).toLowerCase().trim() : currentRoom;
    if (!targetRoom) return;
    const roomName = getOrCreateRoom(targetRoom);
    const winner = String(data?.winner ?? '').trim().substring(0, 80);
    if (!winner) return;

    const result: SpinResult = {
      room: roomName,
      winner,
      winnerIndex: typeof data?.winnerIndex === 'number' ? data.winnerIndex : -1,
      timestamp: Date.now(),
    };

    rooms[roomName].lastResult = result;
    io.to(roomName).emit('wheel_result', result);
    broadcastActiveRooms();
  });

  socket.on('remote_spin', (data: any = {}) => {
    if (!isRemoteAdmin) {
      socket.emit('remote_auth_result', { ok: false, message: 'Passwort erforderlich.' });
      return;
    }
    const targetRoom = data?.room ? String(data.room).toLowerCase().trim() : currentRoom;
    if (!targetRoom) return;
    const roomName = getOrCreateRoom(targetRoom);
    const roomData = rooms[roomName];
    const now = Date.now();

    if (now - roomData.lastSpinTime < SPIN_COOLDOWN_MS) {
      socket.emit('error_message', { message: 'Bitte einen kurzen Moment warten.' });
      return;
    }

    let targetIndex: number | undefined = undefined;
    if (data && typeof data.targetIndex === 'number' && Number.isInteger(data.targetIndex) && data.targetIndex >= 0) {
      targetIndex = data.targetIndex;
    }

    roomData.lastSpinTime = now;
    io.to(roomName).emit('trigger_spin', {
      targetIndex,
      triggeredBy: socket.id,
    });
  });

  socket.on('trigger_sfx', (data: any = {}) => {
    if (!isRemoteAdmin) {
      socket.emit('remote_auth_result', { ok: false, message: 'Passwort erforderlich.' });
      return;
    }
    const targetRoom = data?.room ? String(data.room).toLowerCase().trim() : currentRoom;
    if (!targetRoom) return;
    const roomName = getOrCreateRoom(targetRoom);
    io.to(roomName).emit('trigger_sfx', data);
  });

  socket.on('disconnect', () => {
    if (currentRoom) {
      const roomClientsCount = io.sockets.adapter.rooms.get(currentRoom)?.size || 0;
      io.to(currentRoom).emit('client_count_changed', { count: roomClientsCount });
    }
    setTimeout(() => {
      broadcastActiveRooms();
    }, 50);
  });
});

// 4. REST API (Auth für Remote + Rad-Speicher)
app.post('/api/remote-auth', (req: Request, res: Response) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!checkRateLimit(ip)) {
    res.status(429).json({ ok: false, error: 'Zu viele Versuche. Bitte kurz warten.' });
    return;
  }

  const password = String(req.body?.password ?? '');
  if (!verifyPassword(password)) {
    res.status(401).json({ ok: false, error: 'Falsches Passwort.' });
    return;
  }

  loginAttempts.delete(ip);
  const token = createRemoteToken();
  res.json({ ok: true, token });
});

app.post('/api/remote-logout', (req: Request, res: Response) => {
  const token = extractRequestToken(req);
  if (token) validRemoteTokens.delete(token);
  res.json({ ok: true });
});

app.get('/api/active-rooms', (req: Request, res: Response) => {
  const token = extractRequestToken(req);
  if (!isValidRemoteToken(token)) {
    res.status(401).json({ error: 'Passwort erforderlich.' });
    return;
  }
  res.json(getActiveRoomsMap());
});

app.get('/api/wheels', (_req: Request, res: Response) => {
  res.json(storedWheels);
});

app.post('/api/wheels', (req: Request, res: Response) => {
  const body = req.body;
  if (!body || typeof body.id !== 'string') {
    res.status(400).json({ error: 'Ungültige Rad-Daten.' });
    return;
  }

  const saved = upsertStoredWheel({
    id: body.id,
    title: body.title,
    options: body.options,
    spinDuration: body.spinDuration,
    updatedAt: body.updatedAt,
  });

  if (!saved) {
    res.status(400).json({ error: 'Ungültige Raum-ID.' });
    return;
  }

  const roomName = getOrCreateRoom(saved.id);
  rooms[roomName].title = saved.title;
  rooms[roomName].options = [...saved.options];
  rooms[roomName].spinDuration = saved.spinDuration;

  io.emit('wheels_updated', { wheel: saved, clientId: body.clientId });
  io.to(roomName).emit('update_options', {
    room: roomName,
    title: saved.title,
    options: saved.options,
    updatedAt: saved.updatedAt,
    clientId: body.clientId,
  });
  broadcastActiveRooms();

  res.json({ ok: true, wheel: saved });
});

app.delete('/api/wheels/:id', (req: Request, res: Response) => {
  const id = normalizeId(req.params.id);
  if (!id || id === DEFAULT_WHEEL.id) {
    res.status(400).json({ error: 'Standard-Rad kann nicht gelöscht werden.' });
    return;
  }

  const prevLen = storedWheels.length;
  storedWheels = storedWheels.filter((w) => w.id !== id);
  if (storedWheels.length !== prevLen) {
    saveWheelsToDisk();
    io.emit('wheel_deleted', { id });
    broadcastActiveRooms();
  }

  res.json({ ok: true, id });
});

// 5. STATISCHE DATEIEN & EXPLIZITE ROUTEN
const distDir = path.join(__dirname, 'dist');
const distIndex = path.join(distDir, 'index.html');
const distHandy = path.join(distDir, 'handy.html');

app.get('/src/main-wheel.ts', (_req: Request, res: Response) => {
  const mainBundle = path.join(distDir, 'assets', 'main.js');
  if (fs.existsSync(mainBundle)) {
    res.type('application/javascript').sendFile(mainBundle);
  } else {
    res.type('application/javascript').sendFile(path.join(__dirname, 'src', 'main-wheel.ts'));
  }
});

app.get('/src/remote-control.ts', (_req: Request, res: Response) => {
  const handyBundle = path.join(distDir, 'assets', 'handy.js');
  if (fs.existsSync(handyBundle)) {
    res.type('application/javascript').sendFile(handyBundle);
  } else {
    res.type('application/javascript').sendFile(path.join(__dirname, 'src', 'remote-control.ts'));
  }
});

app.use(express.static(distDir));
app.use('/assets', express.static(path.join(distDir, 'assets')));

app.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'online',
    uptime: process.uptime(),
    clients: io.engine.clientsCount,
    savedWheels: storedWheels.length,
    activeRooms: Object.values(getActiveRoomsMap()).filter((r) => r.isOnline).length,
  });
});

app.get('/remote', (_req: Request, res: Response) => {
  if (fs.existsSync(distHandy)) {
    res.sendFile(distHandy);
  } else {
    res.sendFile(path.join(__dirname, 'handy.html'));
  }
});

app.get('/handy', (_req: Request, res: Response) => {
  if (fs.existsSync(distHandy)) {
    res.sendFile(distHandy);
  } else {
    res.sendFile(path.join(__dirname, 'handy.html'));
  }
});

app.get('/remote-simple', (_req: Request, res: Response) => {
  if (fs.existsSync(distHandy)) {
    res.sendFile(distHandy);
  } else {
    res.sendFile(path.join(__dirname, 'remote.html'));
  }
});

app.get('/', (_req: Request, res: Response) => {
  if (fs.existsSync(distIndex)) {
    res.sendFile(distIndex);
  } else {
    res.sendFile(path.join(__dirname, 'index.html'));
  }
});

app.use(express.static(__dirname));

// 6. SERVER START & SHUTDOWN
const PORT = parseInt(process.env.PORT || '3000', 10);
const DOMAIN = process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`;

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Glücksrad Studio Server läuft auf ${DOMAIN} (Port ${PORT})`);
});

const gracefulShutdown = (signal: string) => {
  console.log(`[${signal}] Server wird beendet...`);
  server.close(() => {
    process.exit(0);
  });
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
