const http = require('node:http');
const { Server } = require('socket.io');

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const production = process.env.NODE_ENV === 'production';
const roomCode = process.env.MUSEUM_ROOM_CODE || (production ? '' : '1507');
const allowedOrigins = (process.env.MUSEUM_ALLOWED_ORIGINS || '')
  .split(',')
  .map((origin) => origin.trim().replace(/\/$/, ''))
  .filter(Boolean);
const allowAnyOrigin = allowedOrigins.length === 0;
const roomId = 'our-museum';
const maxMembers = 2;
const roomStates = new Map();
const relayEvents = [
  'player-state',
  'museum-snapshot',
  'museum-state',
  'museum-sync-request',
  'museum-frame-move',
  'museum-photo',
  'museum-caption',
  'museum-favorite',
  'bench-state',
  'proposal-state',
  'emote',
  'birthday-celebration',
  'finale-door',
  'birthday-gift',
  'heart-trigger',
];

if (production && !roomCode) {
  throw new Error('Set MUSEUM_ROOM_CODE before starting the server in production.');
}
if (production && allowAnyOrigin) {
  throw new Error('Set MUSEUM_ALLOWED_ORIGINS before starting the server in production.');
}

function getRoomState(id) {
  if (!roomStates.has(id)) roomStates.set(id, {
    finaleDoorOpen: false,
    finaleDoorOpenedAt: 0,
    birthdayGiftOpen: false,
    birthdayGiftOpenedAt: 0,
  });
  return roomStates.get(id);
}

function getMembers(id, io) {
  const memberIds = io.sockets.adapter.rooms.get(id);
  if (!memberIds) return [];
  return [...memberIds]
    .map((memberId) => io.sockets.sockets.get(memberId))
    .filter((member) => member && member.data.roomId === id)
    .map((member) => ({
      id: member.id,
      name: member.data.name,
      role: member.data.role,
    }));
}

const httpServer = http.createServer();
const io = new Server(httpServer, {
  cors: {
    origin: allowAnyOrigin ? true : allowedOrigins,
    methods: ['GET', 'POST'],
  },
  allowRequest(request, callback) {
    const origin = request.headers.origin;
    const allowed = !origin || allowAnyOrigin || allowedOrigins.includes(origin.replace(/\/$/, ''));
    callback(allowed ? null : new Error('Origin is not allowed.'), allowed);
  },
  maxHttpBufferSize: 12 * 1024 * 1024,
});

httpServer.on('request', (request, response) => {
  const pathname = new URL(request.url || '/', 'http://localhost').pathname;
  if (pathname === '/health' && request.method === 'GET') {
    const activeRooms = [...io.sockets.adapter.rooms.keys()].filter((id) => !io.sockets.sockets.has(id));
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({
      ok: true,
      service: 'our-museum-relay',
      roomMembers: getMembers(roomId, io).length,
      activeRooms: activeRooms.length,
    }));
    return;
  }
  if (pathname.startsWith('/socket.io/')) return;
  response.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify({ error: 'Not found.' }));
});

if (allowAnyOrigin) {
  console.warn('MUSEUM_ALLOWED_ORIGINS is unset; development CORS accepts any origin.');
}

io.on('connection', (socket) => {
  console.log(`Socket connected: ${socket.id}`);

  socket.on('join-room', (input, acknowledge) => {
    const reply = typeof acknowledge === 'function' ? acknowledge : () => {};
    if (input?.roomId !== roomId) {
      reply({ ok: false, error: 'Unknown museum room.' });
      return;
    }
    if (!roomCode || input.code !== roomCode) {
      reply({ ok: false, error: 'Incorrect museum code.' });
      return;
    }
    if (!['him', 'her'].includes(input.role)) {
      reply({ ok: false, error: 'Choose a valid place in the museum.' });
      return;
    }
    if (socket.data.roomId) {
      reply({ ok: false, error: 'This connection has already joined a room.' });
      return;
    }

    const membersBeforeJoin = getMembers(roomId, io);
    if (membersBeforeJoin.length >= maxMembers) {
      reply({ ok: false, error: 'The museum already has two visitors.' });
      return;
    }
    if (membersBeforeJoin.some((member) => member.role === input.role)) {
      reply({ ok: false, error: 'That place is already occupied.' });
      return;
    }

    socket.data.roomId = roomId;
    socket.data.role = input.role;
    socket.data.name = String(input.name || (input.role === 'him' ? 'Nithish' : 'Bhavya'))
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, 32);
    socket.data.editor = membersBeforeJoin.length === 0;
    socket.join(roomId);

    const resetForVisit = input.role === 'her' || membersBeforeJoin.length === 0;
    if (resetForVisit) {
      const state = getRoomState(roomId);
      state.finaleDoorOpen = false;
      state.finaleDoorOpenedAt = 0;
      state.birthdayGiftOpen = false;
      state.birthdayGiftOpenedAt = 0;
    }
    const members = getMembers(roomId, io);
    reply({ ok: true, editor: socket.data.editor, members });
    if (resetForVisit) io.to(roomId).emit('finale-reset');
    io.to(roomId).emit('presence', members);
    console.log(`${socket.data.name} (${socket.data.role}) joined ${roomId}`);

    const state = getRoomState(roomId);
    if (state.finaleDoorOpen) {
      socket.emit('finale-door', { open: true, openedAt: state.finaleDoorOpenedAt });
    }
  });

  for (const eventName of relayEvents) {
    socket.on(eventName, (data) => {
      const joinedRoom = socket.data.roomId;
      if (!joinedRoom) return;
      if (eventName === 'finale-door') {
        if (typeof data?.open !== 'boolean') return;
        const state = getRoomState(joinedRoom);
        if (state.finaleDoorOpen === data.open) return;
        state.finaleDoorOpen = data.open;
        state.finaleDoorOpenedAt = Number.isFinite(data.openedAt) ? data.openedAt : Date.now();
      }
      if (eventName === 'birthday-gift') {
        if (data?.open !== true) return;
        const state = getRoomState(joinedRoom);
        if (state.birthdayGiftOpen) return;
        state.birthdayGiftOpen = true;
        state.birthdayGiftOpenedAt = Number.isFinite(data.openedAt) ? data.openedAt : Date.now();
        data = { open: true, openedAt: state.birthdayGiftOpenedAt };
      }
      socket.to(joinedRoom).emit(eventName, data);
    });
  }

  socket.on('disconnect', (reason) => {
    const joinedRoom = socket.data.roomId;
    if (joinedRoom) io.to(joinedRoom).emit('presence', getMembers(joinedRoom, io));
    console.log(`Socket disconnected: ${socket.id} (${reason})`);
  });
});

httpServer.on('error', (error) => {
  console.error('Museum server failed to start:', error.message);
  process.exitCode = 1;
});

httpServer.listen(port, host, () => {
  console.log(`Museum relay listening on http://${host}:${port}`);
  console.log(`Health check: http://localhost:${port}/health`);
});
