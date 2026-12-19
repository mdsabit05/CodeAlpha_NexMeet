import { api, getToken, setToken } from './api.js';
import { generateKeyString } from './crypto.js';
import { joinRoom } from './room.js';

const $ = (s) => document.querySelector(s);
const views = ['auth', 'lobby', 'room'];
const show = (v) => views.forEach((n) => $('#view-' + n).classList.toggle('hidden', n !== v));

let user = null, session = null;

function toast(msg, err) {
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), 3800);
}

const RK = 'nexmeet.recent';
const recent = () => { try { return JSON.parse(localStorage.getItem(RK)) || []; } catch { return []; } };
function remember(id, name, key) {
  const list = recent().filter((r) => r.id !== id);
  list.unshift({ id, name, key, ts: Date.now() });
  localStorage.setItem(RK, JSON.stringify(list.slice(0, 8)));
}
function renderRecent() {
  const list = recent();
  $('#recent-empty').classList.toggle('hidden', !!list.length);
  const ul = $('#recent'); ul.innerHTML = '';
  list.forEach((r) => {
    const li = document.createElement('li');
    const d = document.createElement('div');
    const nm = document.createElement('strong'); nm.textContent = r.name;
    const sm = document.createElement('small'); sm.textContent = `${r.id} · ${new Date(r.ts).toLocaleDateString()}`;
    d.append(nm, sm);
    const b = document.createElement('button'); b.className = 'btn sm'; b.textContent = 'Rejoin';
    b.onclick = () => go(`/room/${r.id}#k=${r.key}`);
    li.append(d, b); ul.appendChild(li);
  });
}

function go(url) { history.pushState(null, '', url); route(); }
window.addEventListener('popstate', () => { if (session) session.leave(); else route(); });

async function route() {
  if (!user) return show('auth');
  const m = location.pathname.match(/^\/room\/([a-z0-9-]+)$/i);
  if (!m) return showLobby();
  const roomId = m[1];
  const keyStr = new URLSearchParams(location.hash.slice(1)).get('k');
  if (!keyStr) {
    toast('This link has no encryption key. Ask for the full invite link.', true);
    return go('/');
  }
  try {
    const room = await api(`/api/rooms/${roomId}`);
    remember(roomId, room.name, keyStr);
    show('room');
    session = await joinRoom({
      roomId, keyStr, user, toast,
      onLeave: () => { session = null; if (location.pathname !== '/') history.pushState(null, '', '/'); route(); },
    });
  } catch (e) {
    session = null;
    toast(e.message || 'Could not join room.', true);
    if (e.status === 401) return logout();
    history.replaceState(null, '', '/'); showLobby();
  }
}

function showLobby() {
  $('#lobby-user').textContent = user.username;
  $('#lobby-avatar').textContent = user.username[0];
  renderRecent(); show('lobby');
}

let mode = 'login';
document.querySelectorAll('#view-auth .tab').forEach((t) => t.addEventListener('click', () => {
  mode = t.dataset.mode;
  document.querySelectorAll('#view-auth .tab').forEach((x) => x.classList.toggle('active', x === t));
  $('#auth-submit').textContent = mode === 'login' ? 'Sign in' : 'Create account';
  $('#auth-form [name=password]').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  $('#auth-error').textContent = '';
}));

$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target), btn = $('#auth-submit');
  btn.disabled = true; $('#auth-error').textContent = '';
  try {
    const r = await api(mode === 'login' ? '/api/login' : '/api/register', { method: 'POST', body: { username: f.get('username'), password: f.get('password') } });
    setToken(r.token); user = r.user; e.target.reset(); route();
  } catch (err) { $('#auth-error').textContent = err.message; }
  btn.disabled = false;
});

function logout() { setToken(null); user = null; session?.leave(); history.replaceState(null, '', '/'); show('auth'); }
$('#logout').addEventListener('click', logout);

$('#create-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/rooms', { method: 'POST', body: { name: $('#room-name').value } });
    $('#room-name').value = '';
    go(`/room/${r.id}#k=${generateKeyString()}`);
  } catch (err) { toast(err.message, true); }
});

$('#join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  try {
    const u = new URL($('#join-input').value.trim(), location.origin);
    if (!/^\/room\/[a-z0-9-]+$/i.test(u.pathname) || !u.hash.includes('k=')) throw 0;
    $('#join-input').value = '';
    go(u.pathname + u.hash);
  } catch { toast('That doesn’t look like a full invite link (it must include the #k=… key).', true); }
});

$('#copy-invite').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(location.href); toast('Invite link copied — it contains the room’s encryption key.'); }
  catch { toast('Copy failed — copy the address bar URL instead.', true); }
});

(async () => {
  if (getToken()) {
    try { user = (await api('/api/me')).user; } catch { setToken(null); }
  }
  route();
})();
