const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const STORAGE_KEY = 'rep-pro-state-v3';
const LEVELS = [
  { name: 'Evergreen Rookie', wins: 0 },
  { name: 'Snow Sprinter', wins: 5 },
  { name: 'Aurora Ace', wins: 10 },
  { name: 'North Star', wins: 20 },
];

let saved = {};
try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; } catch {}
let playerId = '';
let me = saved.name || 'Player One';
let authSession = null;
let authenticatedUser = null;
let supabaseClient = null;
let authMode = 'signin';
let initializedUserId = '';
let wins = 0;
let best = 0;
let score = 0;
let opponentScore = 0;
let seconds = 60;
let timer = null;
let countdownTimer = null;
let countingEnabled = false;
let practiceMode = false;
let stream = null;
let pose = null;
let cameraSetupPromise = null;
let raf = 0;
let phase = 'up';
let lastRep = 0;
let elbowSamples = [];
let shoulderLevelSamples = [];
let downShoulderLevel = null;
const REP_DOWN_ANGLE = 138;
const REP_UP_ANGLE = 133;
const REP_COOLDOWN_MS = 350;
const MIN_SHOULDER_TRAVEL = 0.015;
let peer = null;
let conn = null;
let role = '';
let online = false;
let localReady = false;
let rivalReady = false;
let roundLive = false;
let leaderboard = [];
let currentPeriod = 'week';
let profileSaveTimer;
let matchPollTimer = null;
let matchSearchActive = false;
let matchPollInFlight = false;
let matchSearchGeneration = 0;
let matchSearchStartedAt = 0;
let autoMatchId = '';
let matchConnectTimeout = null;
let suppressPeerCloseNotice = false;
const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1']);
const PRODUCTION_API_ORIGIN = 'https://rep-pro-kochi.onrender.com';
const cameraTabId = crypto.randomUUID();
const cameraChannel = 'BroadcastChannel' in window ? new BroadcastChannel('rep-pro-camera') : null;
cameraChannel?.addEventListener('message', (event) => {
  if (event.data?.type === 'claim' && event.data.tabId !== cameraTabId) stopCamera();
});

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
}
async function api(url, options = {}) {
  const apiOrigin = LOCAL_DEV_HOSTS.has(location.hostname) ? PRODUCTION_API_ORIGIN : '';
  const headers = { 'Content-Type':'application/json', ...(options.headers || {}) };
  if (supabaseClient) {
    const { data } = await supabaseClient.auth.getSession();
    authSession = data.session;
    if (authSession?.access_token) headers.Authorization = `Bearer ${authSession.access_token}`;
  }
  const response = await fetch(`${apiOrigin}${url}`, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `Server error (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return data;
}
function persistLocal() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ name:me })); } catch {}
}
function authMessage(message, isError = false) {
  const node = $('#authMessage');
  node.textContent = message;
  node.classList.toggle('error', isError);
}
function setAuthMode(mode) {
  authMode = mode;
  const signingUp = mode === 'signup';
  const recovering = mode === 'recovery';
  $('#authNameWrap').hidden = !signingUp;
  $('#authName').required = signingUp;
  $('#authEmailWrap').hidden = recovering;
  $('#authEmail').required = !recovering;
  $('#authConfirmWrap').hidden = mode === 'signin';
  $('#authConfirm').required = mode !== 'signin';
  $('#authPassword').autocomplete = mode === 'signin' ? 'current-password' : 'new-password';
  $('#authToggle').hidden = recovering;
  $('#authReset').hidden = mode !== 'signin';
  $('#authSocial').hidden = recovering;
  $('#authToggle').textContent = signingUp ? 'BACK TO SIGN IN' : 'CREATE ACCOUNT';
  $('#authSubmit').innerHTML = recovering ? 'UPDATE PASSWORD <span>↗</span>' : signingUp ? 'CREATE ACCOUNT <span>↗</span>' : 'SIGN IN <span>↗</span>';
  $('#authTitle').innerHTML = recovering ? 'RESET YOUR<br><span>PASSWORD.</span>' : signingUp ? 'JOIN THE<br><span>RIVALRY.</span>' : 'WELCOME<br><span>BACK.</span>';
  authMessage('');
}
function showAuthGate(message = '') {
  $('#authGate').hidden = false;
  $('#siteHeader').hidden = true;
  $('#appMain').hidden = true;
  if (message) authMessage(message);
}
function showSignedIn() {
  $('#authGate').hidden = true;
  $('#siteHeader').hidden = false;
  $('#appMain').hidden = false;
  $('#signedInAs').textContent = authenticatedUser?.email || '';
}
async function activateSession(session, preferredName = '') {
  if (!session?.user?.id) return;
  authSession = session;
  authenticatedUser = session.user;
  playerId = session.user.id;
  if (initializedUserId === playerId) { showSignedIn(); return; }
  const userMetadata = session.user.user_metadata || {};
  const metadataName = [userMetadata.display_name, userMetadata.full_name, userMetadata.name]
    .find((value) => typeof value === 'string' && value.trim()) || '';
  me = (preferredName || metadataName || saved.name || session.user.email?.split('@')[0] || 'Player One').trim().replace(/\s+/g, ' ').slice(0,20) || 'Player One';
  $('#playerName').value = me;
  score = 0; opponentScore = 0; scoreUI();
  persistLocal();
  try {
    const data = await api('/api/bootstrap');
    let player = data.player;
    if (!player) {
      const created = await api('/api/profile', { method:'PUT', body:JSON.stringify({ id:playerId, name:me }) });
      player = created.player;
      leaderboard = created.leaderboard || data.leaderboard || [];
      position = created.position ?? data.position;
    } else {
      me = player.name;
      $('#playerName').value = me;
      leaderboard = data.leaderboard || [];
      position = data.position;
    }
    wins = player.wins;
    best = player.best;
    renderRankings();
    initializedUserId = playerId;
    showSignedIn();
    $('#connection').textContent = '● LEAGUE CONNECTED';
  } catch (error) {
    showAuthGate();
    authMessage(`Could not load your league profile: ${error.message}`, true);
    if (error.status === 401) await supabaseClient.auth.signOut();
  }
}
async function initializeSupabase() {
  showAuthGate();
  try {
    const config = await api('/api/config');
    if (!config.configured) {
      $('#authSubmit').disabled = true;
      $('#authToggle').disabled = true;
      $('#authReset').disabled = true;
      $('#authGoogle').disabled = true;
      authMessage('Add your Supabase project URL and publishable key to .env, then restart Rep Pro.', true);
      return;
    }
    if (!window.supabase?.createClient) throw new Error('Supabase client did not load. Restart the app after npm install.');
    supabaseClient = window.supabase.createClient(config.supabaseUrl, config.supabaseKey, {
      auth:{ persistSession:true, autoRefreshToken:true, detectSessionInUrl:true },
    });
    $('#authSubmit').disabled = false;
    $('#authToggle').disabled = false;
    $('#authReset').disabled = false;
    $('#authGoogle').disabled = false;
    const { data, error } = await supabaseClient.auth.getSession();
    if (error) throw error;
    authSession = data.session;
    supabaseClient.auth.onAuthStateChange((event, session) => {
      authSession = session;
      if (event === 'PASSWORD_RECOVERY') {
        setAuthMode('recovery');
        authMessage('Set a new password for your account.');
      }
      if (session && event !== 'PASSWORD_RECOVERY') setTimeout(() => { void activateSession(session); }, 0);
      else if (event === 'SIGNED_OUT') {
        initializedUserId = '';
        authenticatedUser = null;
        playerId = '';
        showAuthGate('You are signed out.');
      }
    });
    if (data.session && authMode !== 'recovery') await activateSession(data.session);
  } catch (error) {
    authMessage(`Could not connect to Supabase: ${error.message}`, true);
  }
}
$('#authToggle').onclick = () => setAuthMode(authMode === 'signup' ? 'signin' : 'signup');
$('#authGoogle').onclick = async () => {
  if (!supabaseClient) return authMessage('Supabase is not configured yet.', true);
  const button = $('#authGoogle');
  button.disabled = true;
  $('#authSubmit').disabled = true;
  $('#authToggle').disabled = true;
  $('#authReset').disabled = true;
  authMessage('Opening Google sign-in…');
  try {
    const { error } = await supabaseClient.auth.signInWithOAuth({
      provider:'google',
      options:{ redirectTo:`${location.origin}${location.pathname}` },
    });
    if (error) throw error;
  } catch (error) {
    authMessage(`Google sign-in failed: ${error.message}`, true);
    button.disabled = false;
    $('#authSubmit').disabled = false;
    $('#authToggle').disabled = false;
    $('#authReset').disabled = false;
  }
};
$('#authReset').onclick = async () => {
  if (!supabaseClient) return authMessage('Supabase is not configured yet.', true);
  const email = $('#authEmail').value.trim();
  if (!email || !$('#authEmail').checkValidity()) return authMessage('Enter your email address first.', true);
  $('#authReset').disabled = true;
  try {
    const { error } = await supabaseClient.auth.resetPasswordForEmail(email, { redirectTo:`${location.origin}${location.pathname}` });
    if (error) throw error;
    authMessage('If that account exists, a password reset link is on its way.');
  } catch (error) { authMessage(error.message, true); }
  finally { $('#authReset').disabled = false; }
};
$('#authForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!supabaseClient) return authMessage('Supabase is not configured yet.', true);
  const email = $('#authEmail').value.trim();
  const password = $('#authPassword').value;
  if (authMode !== 'recovery' && (!email || !$('#authEmail').checkValidity())) return authMessage('Enter a valid email address.', true);
  if (password.length < 8) return authMessage('Use a password with at least 8 characters.', true);
  if (authMode !== 'signin' && password !== $('#authConfirm').value) return authMessage('Those passwords do not match.', true);
  const submit = $('#authSubmit');
  submit.disabled = true;
  $('#authToggle').disabled = true;
  $('#authReset').disabled = true;
  $('#authGoogle').disabled = true;
  authMessage(authMode === 'signup' ? 'Creating your account…' : authMode === 'recovery' ? 'Updating your password…' : 'Signing in…');
  try {
    if (authMode === 'signup') {
      const name = $('#authName').value.trim().replace(/\s+/g, ' ').slice(0,20);
      if (!name) throw new Error('Choose a display name.');
      const { data, error } = await supabaseClient.auth.signUp({
        email,
        password,
        options:{ data:{ display_name:name }, emailRedirectTo:`${location.origin}${location.pathname}` },
      });
      if (error) throw error;
      if (data.session) await activateSession(data.session, name);
      else { setAuthMode('signin'); $('#authEmail').value = email; authMessage('Account created. Check your email to verify it, then sign in.'); }
    } else if (authMode === 'recovery') {
      const { error } = await supabaseClient.auth.updateUser({ password });
      if (error) throw error;
      await supabaseClient.auth.signOut();
      setAuthMode('signin');
      authMessage('Password updated. Sign in with your new password.');
    } else {
      const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
      if (error) throw error;
      await activateSession(data.session);
    }
  } catch (error) { authMessage(error.message, true); }
  finally {
    submit.disabled = false;
    $('#authToggle').disabled = false;
    $('#authReset').disabled = false;
    $('#authGoogle').disabled = false;
  }
});
$('#signOut').onclick = async () => {
  if (matchSearchActive) {
    matchSearchGeneration++;
    clearInterval(matchPollTimer);
    matchPollTimer = null;
    setMatchSearchActive(false);
    await api('/api/matchmaking/cancel', { method:'POST', body:'{}' }).catch(() => {});
  }
  if (autoMatchId) await api('/api/matchmaking/leave', { method:'POST', body:'{}' }).catch(() => {});
  autoMatchId = '';
  clearInterval(timer);
  timer = null;
  roundLive = false;
  clearTimeout(profileSaveTimer);
  stopCamera();
  peer?.destroy?.();
  peer = null; conn = null; online = false; role = '';
  await supabaseClient?.auth.signOut();
};
function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(node.dataset.timeout);
  node.dataset.timeout = setTimeout(() => node.classList.remove('show'), 2800);
}
function page(id) {
  $$('.page').forEach((node) => node.classList.toggle('show', node.id === id));
  $$('.nav').forEach((node) => node.classList.toggle('active', node.dataset.page === id));
  window.scrollTo({ top:0, behavior:'smooth' });
}
$$('.nav').forEach((button) => button.onclick = () => { page(button.dataset.page); $('nav').classList.remove('open'); });
$$('[data-go]').forEach((button) => button.onclick = () => page(button.dataset.go));
$('.menu').onclick = () => $('nav').classList.toggle('open');

function getLevel(wonCount) {
  return [...LEVELS].reverse().find((level) => wonCount >= level.wins) || LEVELS[0];
}
function updateProgress() {
  const levelIndex = LEVELS.findIndex((level) => level.name === getLevel(wins).name);
  const nextLevel = LEVELS[Math.min(levelIndex + 1, LEVELS.length - 1)];
  const currentLevel = LEVELS[levelIndex];
  const needed = Math.max(0, nextLevel.wins - wins);
  const span = Math.max(1, nextLevel.wins - currentLevel.wins);
  const percentage = Math.min(100, ((wins - currentLevel.wins) / span) * 100);
  $('#rankWins').textContent = needed ? `${needed}` : 'MAX';
  $('#rankPosition').textContent = position ? `#${position}` : '—';
  $('#homeLevel').innerHTML = `${String(levelIndex + 1).padStart(2,'0')}<span> / 04</span>`;
  $('#homeLevelName').textContent = currentLevel.name.toUpperCase();
  $('#personalBest').textContent = String(best).padStart(2,'0');
  $('#levelWins').textContent = `${wins} / ${nextLevel.wins} WINS`;
  $('.map-summary span').textContent = needed ? `${needed} wins until ${nextLevel.name}` : 'Top level reached';
  $('.progress span').style.width = `${percentage}%`;
  $('.next-chapter h2').textContent = nextLevel.name;
  $('.next-chapter p').textContent = needed ? `Win ${needed} more ${needed === 1 ? 'duel' : 'duels'} to unlock the next level.` : 'You reached the final winter level.';
  $('.unlock-circle:first-child').textContent = String(wins).padStart(2, '0');
  $('.unlock-circle:last-of-type').textContent = String(nextLevel.wins).padStart(2, '0');
  $('.unlock-graphic > span').textContent = needed ? `${needed} WINS LEFT` : 'MAX LEVEL';
  const currentNode = $('.node.current');
  const nextNode = $('.node.locked');
  if (currentNode) { currentNode.querySelector('b').textContent = currentLevel.name; currentNode.querySelector('small').textContent = `YOU ARE HERE · ${wins}/${nextLevel.wins} WINS`; }
  if (nextNode) { nextNode.querySelector('b').textContent = nextLevel.name; nextNode.querySelector('small').textContent = needed ? `WIN ${needed} MORE DUELS` : 'UNLOCKED'; }
}
let position = null;
function renderRankings() {
  const rows = leaderboard;
  const mini = $('#leaderMini');
  mini.innerHTML = rows.slice(0, 3).map((player, index) => `<div class="leader-chip"><span class="place">#${index+1}</span><span>${String(index+1).padStart(2,'0')}</span><div><b>${escapeHtml(player.name)}</b><small>${player.reps} clean reps · ${escapeHtml(player.level)}</small></div></div>`).join('') || '<p class="empty-state">No scores yet. Finish a duel to post the first result.</p>';
  $('#leaderRows').innerHTML = rows.map((player, index) => `<div class="leader-row ${player.id === playerId ? 'me' : ''}"><b>#${index+1}</b><span class="player-cell"><i>${String(index+1).padStart(2,'0')}</i>${escapeHtml(player.name)}${player.id === playerId ? ' (you)' : ''}</span><span>${player.wins}</span><span>${player.reps}</span><span class="level-cell">${escapeHtml(player.level)}</span></div>`).join('') || '<p class="empty-state">The league is waiting for its first completed duel.</p>';
  position = rows.findIndex((player) => player.id === playerId) + 1 || null;
  updateProgress();
}
async function refreshLeaderboard() {
  try {
    const result = await api(`/api/leaderboard?period=${currentPeriod === 'week' ? 'week' : 'all'}`);
    leaderboard = result.leaderboard;
    renderRankings();
  } catch (error) { toast(`Leaderboard unavailable: ${error.message}`); }
}
function scoreUI() {
  $('#myScore').textContent = String(score).padStart(2, '0');
  $('#rivalScore').textContent = String(opponentScore).padStart(2, '0');
  $('#timer').textContent = `${String(Math.floor(seconds/60)).padStart(2, '0')}:${String(seconds%60).padStart(2, '0')}`;
  $('#scoreName').textContent = me.toUpperCase();
}
function saveProfile() {
  me = $('#playerName').value.trim().replace(/\s+/g, ' ').slice(0,20) || 'Player One';
  scoreUI();
  persistLocal();
  clearTimeout(profileSaveTimer);
  profileSaveTimer = setTimeout(async () => {
    try {
      const result = await api('/api/profile', { method:'PUT', body:JSON.stringify({ id:playerId, name:me }) });
      wins = result.player.wins;
      best = result.player.best;
      await refreshLeaderboard();
    } catch (error) { toast(`Profile could not save: ${error.message}`); }
  }, 350);
}
$('#playerName').value = me;
$('#playerName').onchange = saveProfile;
$('#playerName').onkeydown = (event) => { if (event.key === 'Enter') { event.target.blur(); saveProfile(); } };
$('#roundLength').onchange = (event) => { if (!timer) { seconds = Number(event.target.value); scoreUI(); } };
function state(text) { $('#roundState').textContent = text; }
function send(data) { if (conn?.open) { try { conn.send(data); } catch {} } }
function roundResultText(ownScore, rivalScore) {
  if (ownScore === rivalScore) return `DRAW · ${ownScore}–${rivalScore}`;
  return ownScore > rivalScore
    ? `YOU WIN · ${ownScore}–${rivalScore}`
    : `RIVAL WINS · ${rivalScore}–${ownScore}`;
}

async function finish(notifyOpponent = true) {
  clearInterval(timer); timer = null;
  clearInterval(countdownTimer); countdownTimer = null;
  countingEnabled = false; practiceMode = false; roundLive = false;
  localReady = false; rivalReady = false;
  $('#startMatch').disabled = Boolean(autoMatchId);
  $('#startMatch').textContent = online ? 'READY UP ↗' : 'Play again';
  const outcome = roundResultText(score, opponentScore);
  state(outcome);
  toast(outcome);
  if (notifyOpponent) send({ type:'finish', score, opponentScore });
  try {
    const result = await api('/api/sessions', { method:'POST', body:JSON.stringify({ playerId, reps:score, rivalReps:opponentScore, duration:Number($('#roundLength').value), official:online, opponentName:$('#rivalName').textContent }) });
    wins = result.player.wins;
    best = result.player.best;
    position = result.position;
    leaderboard = result.leaderboard;
    renderRankings();
    toast(online && score > opponentScore ? 'Win saved to the league' : online ? 'Duel saved to the league' : 'Practice saved · online duels count for wins');
  } catch (error) { toast(`Round ended; could not save result: ${error.message}`); }
  if (autoMatchId) await endAutoMatch();
}
function startClock() {
  if (timer || countdownTimer) return;
  roundLive = true;
  practiceMode = false;
  countingEnabled = false;
  seconds = Number($('#roundLength').value);
  score = 0; opponentScore = 0; phase = 'up'; scoreUI();
  $('#startMatch').disabled = true;
  let countdown = 3;
  state(`Get ready… ${countdown}`);
  countdownTimer = setInterval(() => {
    countdown--;
    if (countdown > 0) state(`Get ready… ${countdown}`);
    else {
      clearInterval(countdownTimer);
      countdownTimer = null;
      if (!roundLive) return;
      state('GO! Push-ups count now');
      countingEnabled = true;
      $('#startMatch').textContent = 'Round in progress';
      timer = setInterval(() => {
        seconds--;
        scoreUI();
        if (seconds <= 0) finish();
      }, 1000);
    }
  }, 700);
}
function startOnlineRound() {
  if (role !== 'host' || !online || !localReady || !rivalReady || roundLive || timer) return;
  send({ type:'start', duration:Number($('#roundLength').value) });
  startClock();
}
$('#startMatch').onclick = async () => {
  if (timer || roundLive) return;
  if (matchSearchActive) { state('Wait for a rival before starting the round'); return; }
  if ((autoMatchId || peer) && !online) { state('Connecting to your rival…'); return; }
  if (!await setupCamera()) {
    state('Camera access is needed to start the round');
    roomNotice('Allow camera access, then tap Start Round again.');
    return;
  }
  if (online) {
    if (localReady) return;
    localReady = true;
    send({ type:'ready' });
    $('#startMatch').disabled = true;
    $('#startMatch').textContent = 'READY · WAITING';
    state(role === 'host' ? 'Ready · waiting for your rival' : 'Ready · waiting for the host');
    if (role === 'host' && rivalReady) startOnlineRound();
    return;
  }
  startClock();
};
function resetRound(notifyOpponent = true) {
  clearInterval(timer); timer = null;
  clearInterval(countdownTimer); countdownTimer = null;
  countingEnabled = false; practiceMode = false; roundLive = false;
  localReady = false; rivalReady = false;
  score = 0; opponentScore = 0; seconds = Number($('#roundLength').value);
  $('#startMatch').disabled = false; $('#startMatch').textContent = online ? 'READY UP ↗' : 'START ROUND ↗';
  state('Ready when you are'); scoreUI();
  if (notifyOpponent) send({ type:'reset', duration:seconds });
}
$('#resetMatch').onclick = () => resetRound();
function pushRep() {
  if (!stream || !pose || !countingEnabled) return;
  score++; scoreUI();
  if (roundLive && !practiceMode) send({ type:'score', score });
  else if (practiceMode) state(`Practice tracking · ${score} reps`);
  if (score % 5 === 0) toast(`${score} reps — keep it going!`);
}
$('#practiceBtn').onclick = () => {
  roundLive = true; practiceMode = true; countingEnabled = true;
  state('Practice active · tap to add a sample rep'); toast('Practice mode started');
  $('#practiceBtn').textContent = '＋ Add practice rep';
  $('#practiceBtn').onclick = () => { score++; scoreUI(); state('Practice rep added'); };
};

function loadPeer() {
  return new Promise((resolve, reject) => {
    if (window.Peer) return resolve(window.Peer);
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js';
    script.onload = () => window.Peer ? resolve(window.Peer) : reject(Error('Peer library failed'));
    script.onerror = () => reject(Error('Could not load online room service'));
    document.head.append(script);
  });
}
function roomNotice(text) { $('#roomNotice').textContent = text; }
function lockOnlineActions(locked) {
  $('#findRival').disabled = locked;
  $('#createRoom').disabled = locked;
  $('#joinRoom').disabled = locked;
}
function setMatchSearchActive(active) {
  matchSearchActive = active;
  $('#findRival').hidden = active;
  $('#cancelSearch').hidden = !active;
  lockOnlineActions(active || Boolean(autoMatchId) || online || Boolean(peer));
  $('#startMatch').disabled = active;
}
function stopMatchPolling() {
  clearInterval(matchPollTimer);
  matchPollTimer = null;
}
async function cancelMatchSearch() {
  if (!matchSearchActive) return;
  matchSearchGeneration++;
  stopMatchPolling();
  setMatchSearchActive(false);
  $('#connection').textContent = '● PRACTICE RIVAL';
  roomNotice('Match search cancelled.');
  try { await api('/api/matchmaking/cancel', { method:'POST', body:'{}' }); }
  catch (error) { roomNotice(`Search cancelled locally. ${error.message}`); }
}
async function leaveAutoMatch() {
  if (!autoMatchId) return;
  autoMatchId = '';
  clearTimeout(matchConnectTimeout);
  matchConnectTimeout = null;
  try { await api('/api/matchmaking/leave', { method:'POST', body:'{}' }); } catch {}
}
function closeCurrentPeer() {
  clearTimeout(matchConnectTimeout);
  matchConnectTimeout = null;
  const oldPeer = peer;
  peer = null;
  conn = null;
  if (oldPeer) {
    suppressPeerCloseNotice = Boolean(online);
    oldPeer.destroy();
  }
  online = false;
  role = '';
  localReady = false;
  rivalReady = false;
}
async function endAutoMatch() {
  if (!autoMatchId) return;
  await leaveAutoMatch();
  closeCurrentPeer();
  $('#connection').textContent = '● PRACTICE RIVAL';
  $('#startMatch').disabled = false;
  $('#startMatch').textContent = 'START ROUND ↗';
  lockOnlineActions(false);
  roomNotice('Duel complete. Find another rival or create a room.');
}
async function failAutoMatch(message) {
  if (!autoMatchId) return;
  await leaveAutoMatch();
  closeCurrentPeer();
  $('#connection').textContent = '● PRACTICE RIVAL';
  $('#startMatch').disabled = false;
  $('#startMatch').textContent = 'START ROUND ↗';
  lockOnlineActions(false);
  roomNotice(`${message} Find another rival or use a room code.`);
}
async function connectAutoMatch(match) {
  if (!match?.id || !match?.peerId || !match?.opponent) {
    roomNotice('Match details were incomplete. Search again or use a room code.');
    $('#connection').textContent = '● PRACTICE RIVAL';
    lockOnlineActions(false);
    return;
  }
  autoMatchId = match.id;
  role = match.role;
  lockOnlineActions(true);
  $('#startMatch').disabled = true;
  $('#startMatch').textContent = 'Connecting…';
  const rivalName = String(match.opponent.name || 'Rival').slice(0,20);
  $('#rivalName').textContent = rivalName;
  $('#connection').textContent = '● MATCH FOUND';
  if (!stream || !pose) void setupCamera();
  roomNotice(stream && pose
    ? `Matched with ${rivalName}. Camera is ready; connecting…`
    : `Matched with ${rivalName}. Connecting… camera will be required before Ready.`);
  try {
    const Peer = await loadPeer();
    closeCurrentPeer();
    role = match.role;
    if (role === 'host') {
      peer = new Peer(match.peerId);
      peer.on('open', () => roomNotice(`Matched with ${rivalName}. Waiting for connection…`));
      peer.on('connection', wireConnection);
    } else {
      peer = new Peer();
      peer.on('open', () => {
        const connection = peer.connect(match.peerId, { reliable:true });
        wireConnection(connection);
        roomNotice(`Matched with ${rivalName}. Connecting…`);
      });
    }
    peer.on('error', (error) => { void failAutoMatch(`Could not connect to rival (${error.type || 'connection error'}).`); });
    matchConnectTimeout = setTimeout(() => {
      if (autoMatchId && !online) void failAutoMatch('The rival connection timed out.');
    }, 20_000);
  } catch (error) { await failAutoMatch(`Match connection failed: ${error.message}`); }
}
async function acceptQueuedMatch(match, generation) {
  if (generation !== matchSearchGeneration || !matchSearchActive) return;
  stopMatchPolling();
  setMatchSearchActive(false);
  await connectAutoMatch(match);
}
async function pollMatchmaking(generation) {
  if (!matchSearchActive || generation !== matchSearchGeneration || matchPollInFlight) return;
  matchPollInFlight = true;
  try {
    let result = await api('/api/matchmaking/status');
    if (!matchSearchActive || generation !== matchSearchGeneration) return;
    if (result.status === 'matched') return await acceptQueuedMatch(result.match, generation);
    if (result.status === 'idle') {
      result = await api('/api/matchmaking/join', { method:'POST', body:JSON.stringify({ name:$('#playerName').value.trim() || me }) });
      if (!matchSearchActive || generation !== matchSearchGeneration) return;
      if (result.status === 'matched') return await acceptQueuedMatch(result.match, generation);
    }
    if (result.status !== 'searching') throw new Error('The matchmaking queue returned an unexpected status. Try searching again.');
    const waited = Math.floor((Date.now() - matchSearchStartedAt) / 1000);
    roomNotice(waited < 60
      ? `Searching online for a rival · ${waited}s · keep this screen open.`
      : `No rival yet · ${waited}s. Keep searching or share this link with another signed-in player.`);
  } catch (error) {
    if (generation === matchSearchGeneration) {
      stopMatchPolling();
      setMatchSearchActive(false);
      $('#connection').textContent = '● PRACTICE RIVAL';
      lockOnlineActions(false);
      roomNotice(`Match search failed: ${error.message}. Try again or use a room code.`);
    }
  } finally { matchPollInFlight = false; }
}
async function startMatchmaking() {
  if (matchSearchActive || autoMatchId || online || peer) return;
  if (!authSession || !playerId) { roomNotice('Sign in before finding a rival.'); return; }
  if (timer || roundLive) { roomNotice('Finish the current round before searching for another rival.'); return; }
  const generation = ++matchSearchGeneration;
  matchSearchStartedAt = Date.now();
  setMatchSearchActive(true);
  $('#connection').textContent = '● SEARCHING';
  roomNotice('Camera starting · searching for another signed-in player…');
  void setupCamera();
  try {
    const result = await api('/api/matchmaking/join', { method:'POST', body:JSON.stringify({ name:$('#playerName').value.trim() || me }) });
    if (!matchSearchActive || generation !== matchSearchGeneration) {
      await api('/api/matchmaking/cancel', { method:'POST', body:'{}' }).catch(() => {});
      return;
    }
    if (result.status === 'matched') return await acceptQueuedMatch(result.match, generation);
    if (result.status !== 'searching') throw new Error('The matchmaking queue did not accept the search. Try again.');
    matchPollTimer = setInterval(() => { void pollMatchmaking(generation); }, 1500);
  } catch (error) {
    if (generation === matchSearchGeneration) {
      setMatchSearchActive(false);
      $('#connection').textContent = '● PRACTICE RIVAL';
      lockOnlineActions(false);
      roomNotice(`Could not join matchmaking: ${error.message}`);
    }
  }
}
$('#findRival').onclick = startMatchmaking;
$('#cancelSearch').onclick = cancelMatchSearch;
$('#shareInvite').onclick = async () => {
  const inviteUrl = LOCAL_DEV_HOSTS.has(location.hostname) ? PRODUCTION_API_ORIGIN : location.origin;
  try {
    await navigator.clipboard.writeText(inviteUrl);
    roomNotice('Live invite link copied. Your rival must sign in and tap Find a Rival.');
    toast('Invite link copied');
  } catch {
    window.prompt('Copy this live invite link and send it to your rival:', inviteUrl);
  }
};
function wireConnection(connection) {
  conn = connection;
  connection.on('open', () => {
    clearTimeout(matchConnectTimeout);
    matchConnectTimeout = null;
    online = true;
    localReady = false; rivalReady = false;
    lockOnlineActions(true);
    $('#startMatch').disabled = false;
    $('#startMatch').textContent = 'READY UP ↗';
    $('#connection').textContent = '● CONNECTED';
    roomNotice(stream && pose
      ? 'Connected · camera ready. Both players tap Ready to begin.'
      : 'Connected · tap Ready to enable your camera and begin.');
    state('Both players get ready, then tap Ready');
    send({ type:'hello', name:me });
  });
  connection.on('data', (message) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'hello') { $('#rivalName').textContent = String(message.name || 'Rival').slice(0,20); roomNotice(`${$('#rivalName').textContent} joined the duel`); }
    if (message.type === 'score') { opponentScore = Math.max(0, Number(message.score) || 0); scoreUI(); }
    if (message.type === 'start' && role === 'join') {
      if (!localReady) { roomNotice('Your rival is ready. Tap Ready to join the round.'); return; }
      seconds = Number(message.duration) || 60; $('#roundLength').value = seconds; startClock();
    }
    if (message.type === 'reset') resetRound(false);
    if (message.type === 'finish') {
      opponentScore = Math.max(0, Number(message.score) || 0); scoreUI();
      if (roundLive) void finish(false);
      else {
        localReady = false; rivalReady = false;
        $('#startMatch').disabled = false; $('#startMatch').textContent = 'READY UP ↗';
        const outcome = roundResultText(score, opponentScore);
        state(outcome); toast(outcome);
      }
    }
    if (message.type === 'ready') {
      rivalReady = true;
      if (role === 'host' && localReady) startOnlineRound();
      else {
        toast('Your rival is ready!');
        state(role === 'host' ? 'Rival is ready · tap Ready to start' : 'Host is ready · tap Ready to join');
      }
    }
  });
  connection.on('close', () => {
    if (suppressPeerCloseNotice) { suppressPeerCloseNotice = false; return; }
    const wasAutoMatched = Boolean(autoMatchId);
    localReady = false; rivalReady = false;
    closeCurrentPeer();
    $('#connection').textContent = '● PRACTICE RIVAL';
    $('#startMatch').disabled = false;
    $('#startMatch').textContent = 'Start round';
    lockOnlineActions(false);
    if (wasAutoMatched) void leaveAutoMatch();
    state('Rival disconnected · scores remain on this device');
    roomNotice('Connection closed. You can find another rival or return to practice.');
    $('#startMatch').disabled = false;
  });
  connection.on('error', () => {
    roomNotice('Connection interrupted. Rejoin or use practice mode.');
    if (autoMatchId) void failAutoMatch('The rival connection was interrupted.');
    else { closeCurrentPeer(); lockOnlineActions(false); }
  });
}
$('#createRoom').onclick = async () => {
  if (matchSearchActive || autoMatchId || online || peer) return;
  lockOnlineActions(true);
  void setupCamera();
  try {
    const Peer = await loadPeer();
    role = 'host';
    const code = Math.random().toString(36).slice(2,8).toUpperCase();
    peer = new Peer(`rep-pro-${code.toLowerCase()}`);
    roomNotice('Creating room…');
    peer.on('open', () => { roomNotice(`Room code: ${code} · Share this code with your rival.`); navigator.clipboard?.writeText(code).then(() => toast('Room code copied')).catch(() => {}); });
    peer.on('connection', wireConnection);
    peer.on('error', (error) => {
      roomNotice(`Room setup failed: ${error.type || 'connection error'}`);
      closeCurrentPeer(); lockOnlineActions(false);
    });
  } catch (error) { roomNotice(`${error.message} · Start a local practice duel instead.`); closeCurrentPeer(); lockOnlineActions(false); }
};
$('#joinRoom').onclick = async () => {
  if (matchSearchActive || autoMatchId || online || peer) return;
  const code = prompt('Enter the 6-character room code');
  if (!code) return;
  lockOnlineActions(true);
  void setupCamera();
  try {
    const Peer = await loadPeer(); role = 'join'; peer = new Peer();
    peer.on('open', () => { const connection = peer.connect(`rep-pro-${code.trim().toLowerCase()}`, { reliable:true }); wireConnection(connection); roomNotice('Connecting to room…'); });
    peer.on('error', (error) => {
      roomNotice(`Could not join that room: ${error.type || 'check the code and try again'}`);
      closeCurrentPeer(); lockOnlineActions(false);
    });
  } catch (error) { roomNotice(error.message); closeCurrentPeer(); lockOnlineActions(false); }
};

let detectorBusy = false;
async function setupCamera() {
  if (stream && pose) return true;
  if (cameraSetupPromise) return cameraSetupPromise;
  const button = $('#setupCamera');
  if (!navigator.mediaDevices?.getUserMedia) {
    $('#cameraStatus').textContent = 'Camera needs HTTPS or localhost. Use the secure app link and try again.';
    return false;
  }
  let setupStage = 'camera start';
  const start = async () => {
    try {
      button.disabled = true;
      button.textContent = 'STARTING CAMERA…';
      elbowSamples = [];
      shoulderLevelSamples = [];
      downShoulderLevel = null;
      phase = 'up';
      lastRep = 0;
      cameraChannel?.postMessage({ type:'claim', tabId:cameraTabId });
      await new Promise((resolve) => setTimeout(resolve, 180));
      stream = await navigator.mediaDevices.getUserMedia({ video:{ facingMode:'user', width:{ ideal:640 }, height:{ ideal:480 } }, audio:false });
      const video = $('#camera'); video.srcObject = stream; video.style.display = 'block'; await video.play();
      $('#cameraStatus').textContent = 'Loading on-device pose model…'; $('#cameraStatus').classList.add('ready');
      setupStage = 'MediaPipe runtime';
      const { FilesetResolver, PoseLandmarker } = await import('@mediapipe/tasks-vision');
      setupStage = 'local MediaPipe WASM files';
      const wasmPath = new URL('./node_modules/@mediapipe/tasks-vision/wasm/', import.meta.url).href;
      const vision = await FilesetResolver.forVisionTasks(wasmPath);
      setupStage = 'pretrained pose model';
      const modelPath = new URL('./pose_landmarker_lite.task', import.meta.url).href;
      const modelCheck = await fetch(modelPath, { method:'HEAD' });
      if (!modelCheck.ok) throw new Error(`Model file returned HTTP ${modelCheck.status}`);
      pose = await PoseLandmarker.createFromOptions(vision, { baseOptions:{ modelAssetPath:modelPath }, runningMode:'VIDEO', numPoses:1, minPoseDetectionConfidence:.55, minTrackingConfidence:.55 });
      $('#cameraStatus').textContent = 'Ready · get side-on in a plank with your full body visible';
      button.textContent = 'CAMERA READY ✓';
      detect();
      return true;
    } catch (error) {
      stopCamera();
      console.error('Rep Pro camera setup failed:', setupStage, error);
      $('#cameraStatus').textContent = error.name === 'NotAllowedError'
        ? 'Camera permission denied. Allow camera access for this site, then tap Enable Camera again.'
        : error.name === 'NotReadableError'
          ? 'Camera is busy in another app or tab. Rep Pro asked its other tabs to release it; close other camera apps and retry.'
          : `Setup failed at ${setupStage} (${error.name || 'Error'}): ${error.message || 'Unknown error'}`;
      toast('Camera setup failed');
      return false;
    } finally {
      button.disabled = false;
    }
  };
  cameraSetupPromise = start();
  try { return await cameraSetupPromise; }
  finally { cameraSetupPromise = null; }
}
function drawPose(landmarks) {
  const video = $('#camera'), canvas = $('#poseCanvas'), ctx = canvas.getContext('2d');
  canvas.width = video.videoWidth; canvas.height = video.videoHeight; canvas.style.display = 'block'; ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.strokeStyle = '#c9f879'; ctx.fillStyle = '#eaffc8'; ctx.lineWidth = 4;
  const bones = [[11,13],[13,15],[12,14],[14,16],[11,12],[11,23],[12,24],[23,24],[23,25],[25,27],[24,26],[26,28]];
  for (const [a,b] of bones) if (landmarkConfidence(landmarks[a]) > .45 && landmarkConfidence(landmarks[b]) > .45) { ctx.beginPath(); ctx.moveTo(landmarks[a].x*canvas.width,landmarks[a].y*canvas.height); ctx.lineTo(landmarks[b].x*canvas.width,landmarks[b].y*canvas.height); ctx.stroke(); }
  for (const point of landmarks) if (landmarkConfidence(point) > .5) { ctx.beginPath(); ctx.arc(point.x*canvas.width,point.y*canvas.height,3,0,Math.PI*2); ctx.fill(); }
}
function landmarkConfidence(point) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return 0;
  return Number.isFinite(point.visibility) ? point.visibility : 1;
}
function bestPushupMeasurement(landmarks) {
  const sides = [[11,13,15,23,27],[12,14,16,24,28]]
    .map(([shoulderIndex,elbowIndex,wristIndex,hipIndex,ankleIndex]) => {
      const shoulder = landmarks[shoulderIndex], elbow = landmarks[elbowIndex], wrist = landmarks[wristIndex];
      const hip = landmarks[hipIndex], ankle = landmarks[ankleIndex];
      const points = [shoulder,elbow,wrist,hip,ankle];
      const confidence = Math.min(...points.map(landmarkConfidence));
      if (confidence <= .12) return null;
      const video = $('#camera');
      const aspect = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 1;
      const bodyX = (ankle.x - shoulder.x) * aspect, bodyY = ankle.y - shoulder.y;
      const bodyLength = Math.hypot(bodyX,bodyY);
      if (bodyLength < .15) return null;
      const hipOffset = Math.abs(bodyX*(hip.y-shoulder.y)-bodyY*(hip.x-shoulder.x)) / bodyLength;
      return {
        confidence,
        elbowAngle:angle(shoulder,elbow,wrist),
        shoulderLevel:(shoulder.y-ankle.y) / bodyLength,
        isPlank:Math.abs(bodyY)/bodyLength < .9 && hipOffset/bodyLength < .42,
      };
    })
    .filter(Boolean)
    .sort((a,b) => b.confidence-a.confidence);
  return sides[0] || null;
}
function smoothElbowAngle(value) {
  elbowSamples.push(value);
  if (elbowSamples.length > 3) elbowSamples.shift();
  const ordered = [...elbowSamples].sort((a,b) => a-b);
  return ordered[Math.floor(ordered.length / 2)];
}
function smoothShoulderLevel(value) {
  shoulderLevelSamples.push(value);
  if (shoulderLevelSamples.length > 3) shoulderLevelSamples.shift();
  const ordered = [...shoulderLevelSamples].sort((a,b) => a-b);
  return ordered[Math.floor(ordered.length / 2)];
}
function angle(a,b,c) {
  const video = $('#camera');
  const aspect = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 1;
  const u = [(a.x-b.x)*aspect,a.y-b.y], v = [(c.x-b.x)*aspect,c.y-b.y], denominator = Math.hypot(...u)*Math.hypot(...v);
  return denominator ? Math.acos(Math.min(1,Math.max(-1,(u[0]*v[0]+u[1]*v[1])/denominator)))*180/Math.PI : 180;
}
function detect() {
  if (!stream || !pose) return;
  const video = $('#camera');
  if (!detectorBusy && video.readyState >= 2) {
    detectorBusy = true;
    try {
      const result = pose.detectForVideo(video, performance.now()), landmarks = result.landmarks?.[0];
      if (landmarks) {
        drawPose(landmarks);
        const measurement = bestPushupMeasurement(landmarks);
        if (measurement?.isPlank) {
          const elbow = smoothElbowAngle(measurement.elbowAngle);
          const shoulderLevel = smoothShoulderLevel(measurement.shoulderLevel);
          if (elbow <= REP_DOWN_ANGLE && phase === 'up') {
            phase = 'down';
            downShoulderLevel = shoulderLevel;
            $('#cameraStatus').textContent = `Tracking · elbow ${Math.round(elbow)}° · press above ${REP_UP_ANGLE}°`;
          } else if (phase === 'down') {
            downShoulderLevel = Math.max(downShoulderLevel ?? shoulderLevel, shoulderLevel);
            if (elbow >= REP_UP_ANGLE) {
              const shoulderTravel = downShoulderLevel - shoulderLevel;
              phase = 'up';
              downShoulderLevel = null;
              if (shoulderTravel >= MIN_SHOULDER_TRAVEL && Date.now() - lastRep >= REP_COOLDOWN_MS) {
                lastRep = Date.now();
                pushRep();
                $('#cameraStatus').textContent = `Rep counted · ${Math.round(shoulderTravel*100)}% body travel`;
              } else if (shoulderTravel < MIN_SHOULDER_TRAVEL) {
                $('#cameraStatus').textContent = 'No rep · lower your chest, then press back up';
              } else {
                $('#cameraStatus').textContent = `Tracking · bend below ${REP_DOWN_ANGLE}°, then press back up`;
              }
            } else {
              $('#cameraStatus').textContent = `Tracking · elbow ${Math.round(elbow)}° · press above ${REP_UP_ANGLE}°`;
            }
          } else {
            $('#cameraStatus').textContent = `Tracking · elbow ${Math.round(elbow)}° · ${phase === 'up' ? `bend below ${REP_DOWN_ANGLE}°` : `press above ${REP_UP_ANGLE}°`}`;
          }
        } else {
          elbowSamples = [];
          shoulderLevelSamples = [];
          phase = 'up';
          downShoulderLevel = null;
          $('#cameraStatus').textContent = measurement
            ? 'No rep · get side-on with shoulders, hips, and ankles aligned'
            : 'Move back · keep your full body, shoulder through ankle, in frame';
        }
      }
    } catch {} finally { detectorBusy = false; }
  }
  raf = requestAnimationFrame(detect);
}
$('#setupCamera').onclick = setupCamera;
function stopCamera() {
  cancelAnimationFrame(raf);
  stream?.getTracks().forEach((track) => track.stop()); stream = null;
  pose?.close?.(); pose = null; elbowSamples = []; shoulderLevelSamples = []; downShoulderLevel = null;
  $('#camera').style.display = 'none'; $('#poseCanvas').style.display = 'none';
  $('#cameraStatus').textContent = 'CAMERA OFF'; $('#cameraStatus').classList.remove('ready');
  $('#setupCamera').textContent = 'ENABLE CAMERA ↗'; $('#setupCamera').disabled = false;
}
window.addEventListener('pagehide', () => {
  stopCamera();
  const queueAction = matchSearchActive ? 'cancel' : autoMatchId ? 'leave' : '';
  if (queueAction && authSession?.access_token) {
    const apiOrigin = location.port === '5500' ? 'http://127.0.0.1:4174' : '';
    fetch(`${apiOrigin}/api/matchmaking/${queueAction}`, {
      method:'POST',
      headers:{ 'Content-Type':'application/json', Authorization:`Bearer ${authSession.access_token}` },
      body:'{}',
      keepalive:true,
    }).catch(() => {});
  }
  peer?.destroy?.();
});

$$('.tab').forEach((button, index) => button.onclick = () => {
  $$('.tab').forEach((tab) => tab.classList.toggle('selected', tab === button));
  currentPeriod = index === 0 ? 'week' : 'all';
  refreshLeaderboard();
});

scoreUI();
setAuthMode('signin');
void initializeSupabase();
