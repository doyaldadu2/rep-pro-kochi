const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
function loadEnvFile() {
  try {
    const contents = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
    for (const rawLine of contents.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!match || process.env[match[1]] !== undefined) continue;
      let value = match[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      else value = value.replace(/\s+#.*$/, '');
      process.env[match[1]] = value;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Could not read .env:', error.message);
  }
}
loadEnvFile();
const DATA_DIR = path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'rep-pro.json');
const PORT = Number(process.env.PORT || 4174);
const HOST = process.env.HOST || '127.0.0.1';
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '';
function isPublicSupabaseKey(key) {
  if (!key || key.startsWith('sb_secret_')) return false;
  if (key.startsWith('sb_publishable_')) return key.length >= 32 && !/replace_me/i.test(key);
  try { return JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8')).role === 'anon'; }
  catch { return false; }
}
function isSupabaseUrl(value) {
  try {
    const url = new URL(value);
    const transportAllowed = url.protocol === 'https:' || url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    return transportAllowed && !/your-project-ref/i.test(value);
  } catch { return false; }
}
const SUPABASE_CONFIGURED = isSupabaseUrl(SUPABASE_URL) && isPublicSupabaseKey(SUPABASE_KEY);
const MIME = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.gif':'image/gif', '.mp4':'video/mp4', '.task':'application/octet-stream', '.wasm':'application/wasm' };
function isLocalDevOrigin(value) {
  try {
    const origin = new URL(value);
    return origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname);
  } catch { return false; }
}
let db = { players: {}, sessions: [] };
let writes = Promise.resolve();
const waitingPlayers = new Map();
const activeMatches = new Map();
const MATCH_QUEUE_TTL = 60_000;
const MATCH_SESSION_TTL = 20 * 60_000;

function loadDb() {
  try {
    const loaded = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (loaded && loaded.players && Array.isArray(loaded.sessions)) db = loaded;
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Could not read saved data:', error.message);
  }
}
function saveDb() {
  const snapshot = JSON.stringify(db, null, 2);
  writes = writes.then(async () => {
    await fs.promises.mkdir(DATA_DIR, { recursive: true });
    const temp = `${DATA_FILE}.${process.pid}.tmp`;
    await fs.promises.writeFile(temp, snapshot, 'utf8');
    await fs.promises.rename(temp, DATA_FILE);
  });
  return writes;
}
function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control':'no-store' });
  res.end(JSON.stringify(data));
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 16_000) { reject(Object.assign(new Error('Request is too large'), { status: 413 })); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}
function validId(id) { return typeof id === 'string' && /^[a-f0-9-]{16,64}$/i.test(id); }
function rankPlayers(period) {
  const cutoff = period === 'week' ? Date.now() - 7 * 86400_000 : 0;
  const table = Object.values(db.players).map(player => {
    const sessions = db.sessions.filter(s => s.playerId === player.id && s.official && new Date(s.createdAt).getTime() >= cutoff);
    return { id: player.id, name: player.name, wins: sessions.filter(s => s.outcome === 'win').length, best: period === 'week' ? Math.max(0, ...sessions.map(s => s.reps)) : player.best, reps: period === 'week' ? Math.max(0, ...sessions.map(s => s.reps)) : player.best, level: levelFor(player.wins) };
  }).sort((a,b) => b.reps - a.reps || b.wins - a.wins || a.name.localeCompare(b.name));
  return table;
}
function levelFor(wins) {
  if (wins >= 20) return 'North Star';
  if (wins >= 10) return 'Aurora Ace';
  if (wins >= 5) return 'Snow Sprinter';
  return 'Evergreen Rookie';
}
function getPlayer(id) { return db.players[id] || null; }
async function verifySupabaseUser(token) {
  try {
    const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers:{ apikey:SUPABASE_KEY, Authorization:`Bearer ${token}` },
      signal:AbortSignal.timeout(8_000),
    });
    if (!response.ok) return null;
    const user = await response.json();
    return validId(user.id) ? user : null;
  } catch { return null; }
}
function clearMatch(match) {
  activeMatches.delete(match.host.id);
  activeMatches.delete(match.guest.id);
}
function cleanupMatchmaking(now = Date.now()) {
  for (const [id, entry] of waitingPlayers) {
    if (now - entry.lastSeen > MATCH_QUEUE_TTL) waitingPlayers.delete(id);
  }
  for (const match of new Set(activeMatches.values())) {
    if (now - match.createdAt > MATCH_SESSION_TTL) clearMatch(match);
  }
}
function matchmakingResponse(playerId) {
  const match = activeMatches.get(playerId);
  if (!match) return null;
  const isHost = match.host.id === playerId;
  return {
    status:'matched',
    match:{
      id:match.id,
      role:isHost ? 'host' : 'join',
      peerId:match.peerId,
      opponent:isHost ? match.guest : match.host,
    },
  };
}

loadDb();
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    const origin = req.headers.origin;
    if (isLocalDevOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (url.pathname === '/api/config' && req.method === 'GET') {
      return sendJson(res, 200, { configured:SUPABASE_CONFIGURED, supabaseUrl:SUPABASE_CONFIGURED ? SUPABASE_URL : '', supabaseKey:SUPABASE_CONFIGURED ? SUPABASE_KEY : '' });
    }
    if (url.pathname === '/api/health' && req.method === 'GET') return sendJson(res, 200, { ok:true, service:'Rep Pro', storage:'local-json' });
    if (url.pathname.startsWith('/api/') && url.pathname !== '/api/health') {
      if (!SUPABASE_CONFIGURED) return sendJson(res, 503, { error:'Supabase Auth is not configured. Copy .env.example to .env and add your project URL and publishable key.' });
      const token = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')?.[1];
      if (!token) return sendJson(res, 401, { error:'Sign in to continue.' });
      const authUser = await verifySupabaseUser(token);
      if (!authUser) return sendJson(res, 401, { error:'Your session expired. Sign in again.' });
      req.authUser = authUser;
    }
    if (url.pathname === '/api/bootstrap' && req.method === 'GET') {
      const me = getPlayer(req.authUser.id);
      const ranking = rankPlayers('all');
      return sendJson(res, 200, { player:me, leaderboard:ranking, position:me ? ranking.findIndex(p => p.id === me.id) + 1 : null, level:me ? levelFor(me.wins) : 'Evergreen Rookie' });
    }
    if (url.pathname === '/api/profile' && req.method === 'PUT') {
      const input = await readJson(req);
      if (!validId(input.id)) return sendJson(res, 400, { error:'Invalid player ID' });
      if (input.id !== req.authUser.id) return sendJson(res, 403, { error:'You can only edit your own profile' });
      const name = typeof input.name === 'string' ? input.name.trim().replace(/\s+/g, ' ').slice(0,20) : '';
      if (!name) return sendJson(res, 400, { error:'Choose a display name' });
      const player = db.players[input.id] || { id:input.id, name, wins:0, best:0, createdAt:new Date().toISOString() };
      player.name = name;
      player.updatedAt = new Date().toISOString();
      db.players[input.id] = player;
      await saveDb();
      return sendJson(res, 200, { player, level:levelFor(player.wins) });
    }
    if (url.pathname === '/api/sessions' && req.method === 'POST') {
      const input = await readJson(req);
      if (input.playerId && input.playerId !== req.authUser.id) return sendJson(res, 403, { error:'You can only save your own results' });
      const player = getPlayer(req.authUser.id);
      if (!player) return sendJson(res, 401, { error:'Create a player profile first' });
      const reps = Number(input.reps), rivalReps = Number(input.rivalReps), duration = Number(input.duration);
      if (!Number.isInteger(reps) || reps < 0 || reps > 300 || !Number.isInteger(rivalReps) || rivalReps < 0 || rivalReps > 300 || ![30,60,90].includes(duration)) return sendJson(res, 400, { error:'Invalid round result' });
      const official = input.official === true;
      const outcome = reps > rivalReps ? 'win' : reps < rivalReps ? 'loss' : 'draw';
      const session = { id:crypto.randomUUID(), playerId:player.id, reps, rivalReps, duration, official, outcome, opponentName:String(input.opponentName || 'Practice').slice(0,30), createdAt:new Date().toISOString() };
      db.sessions.push(session);
      if (official && outcome === 'win') player.wins++;
      player.best = Math.max(player.best, reps);
      player.updatedAt = session.createdAt;
      await saveDb();
      const ranking = rankPlayers('all');
      return sendJson(res, 201, { session, player, level:levelFor(player.wins), position:ranking.findIndex(p => p.id === player.id) + 1, leaderboard:ranking });
    }
    if (url.pathname === '/api/leaderboard' && req.method === 'GET') {
      const period = url.searchParams.get('period') === 'week' ? 'week' : 'all';
      return sendJson(res, 200, { leaderboard:rankPlayers(period), period });
    }
    if (url.pathname === '/api/matchmaking/join' && req.method === 'POST') {
      const input = await readJson(req);
      const playerId = req.authUser.id;
      const player = getPlayer(playerId);
      if (!player) return sendJson(res, 401, { error:'Create a player profile first' });
      cleanupMatchmaking();
      const existingMatch = matchmakingResponse(playerId);
      if (existingMatch) return sendJson(res, 200, existingMatch);
      const name = (typeof input.name === 'string' ? input.name : player.name).trim().replace(/\s+/g, ' ').slice(0,20) || player.name;
      const now = Date.now();
      const current = waitingPlayers.get(playerId);
      if (current) {
        current.name = name;
        current.lastSeen = now;
        return sendJson(res, 200, { status:'searching' });
      }
      const opponent = [...waitingPlayers.values()]
        .filter(waiting => waiting.id !== playerId)
        .sort((a,b) => a.queuedAt-b.queuedAt)[0];
      if (!opponent) {
        waitingPlayers.set(playerId, { id:playerId, name, queuedAt:now, lastSeen:now });
        return sendJson(res, 200, { status:'searching' });
      }
      waitingPlayers.delete(opponent.id);
      const guest = { id:playerId, name };
      const match = {
        id:crypto.randomUUID(),
        peerId:`rep-pro-match-${crypto.randomUUID().replace(/-/g, '')}`,
        host:{ id:opponent.id, name:opponent.name },
        guest,
        createdAt:now,
      };
      activeMatches.set(match.host.id, match);
      activeMatches.set(match.guest.id, match);
      return sendJson(res, 200, matchmakingResponse(playerId));
    }
    if (url.pathname === '/api/matchmaking/status' && req.method === 'GET') {
      const playerId = req.authUser.id;
      cleanupMatchmaking();
      const match = matchmakingResponse(playerId);
      if (match) return sendJson(res, 200, match);
      const waiting = waitingPlayers.get(playerId);
      if (!waiting) return sendJson(res, 200, { status:'idle' });
      waiting.lastSeen = Date.now();
      return sendJson(res, 200, { status:'searching' });
    }
    if (url.pathname === '/api/matchmaking/cancel' && req.method === 'POST') {
      await readJson(req);
      const playerId = req.authUser.id;
      waitingPlayers.delete(playerId);
      const match = activeMatches.get(playerId);
      if (match) {
        const opponent = match.host.id === playerId ? match.guest : match.host;
        clearMatch(match);
        const now = Date.now();
        waitingPlayers.set(opponent.id, { ...opponent, queuedAt:now, lastSeen:now });
      }
      return sendJson(res, 200, { status:'cancelled' });
    }
    if (url.pathname === '/api/matchmaking/leave' && req.method === 'POST') {
      await readJson(req);
      const playerId = req.authUser.id;
      waitingPlayers.delete(playerId);
      const match = activeMatches.get(playerId);
      if (match) clearMatch(match);
      return sendJson(res, 200, { status:'left' });
    }
    if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error:'API route not found' });

    const requested = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = path.resolve(ROOT, `.${requested}`);
    if (file !== ROOT && !file.startsWith(ROOT + path.sep)) return sendJson(res, 403, { error:'Forbidden' });
    let stat;
    try { stat = await fs.promises.stat(file); } catch { return sendJson(res, 404, { error:'File not found' }); }
    if (!stat.isFile()) return sendJson(res, 404, { error:'File not found' });
    const headers = { 'Content-Type':MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'X-Content-Type-Options':'nosniff' };
    const range = req.headers.range;
    if (range && path.extname(file).toLowerCase() === '.mp4') {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match) {
        const start = match[1] ? Number(match[1]) : Math.max(0, stat.size - Number(match[2]));
        const end = match[2] && match[1] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
        if (start <= end && start < stat.size) {
          res.writeHead(206, { ...headers, 'Accept-Ranges':'bytes', 'Content-Range':`bytes ${start}-${end}/${stat.size}`, 'Content-Length':end-start+1 });
          return fs.createReadStream(file, { start, end }).pipe(res);
        }
      }
      res.writeHead(416, { 'Content-Range':`bytes */${stat.size}` }); return res.end();
    }
    res.writeHead(200, { ...headers, 'Content-Length':stat.size, ...(path.extname(file).toLowerCase() === '.mp4' ? {'Accept-Ranges':'bytes'} : {}) });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) sendJson(res, error.status || 500, { error:error.status ? error.message : 'Server error' });
    else res.destroy();
  }
});
server.listen(PORT, HOST, () => console.log(`Rep Pro running at http://localhost:${PORT}`));
process.on('SIGINT', () => server.close(async () => { await writes; process.exit(0); }));
process.on('SIGTERM', () => server.close(async () => { await writes; process.exit(0); }));
