import { api, getToken } from './api.js';
import { importKey, encryptBytes, decryptBytes, encryptJSON, decryptJSON } from './crypto.js';
import { createBoard } from './board.js';

const $ = (s, r = document) => r.querySelector(s);
const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] };
const MAX_FILE = 25 * 1024 * 1024;
const COLORS = ['#111827', '#ef4444', '#f59e0b', '#22c55e', '#3b82f6', '#8b5cf6', '#ec4899'];

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (n) => `<svg class="i"><use href="#i-${n}"/></svg>`;
const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const fmtTime = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export async function joinRoom({ roomId, keyStr, user, toast, onLeave }) {
  const key = await importKey(keyStr);
  const socket = io({ auth: { token: getToken() } });
  const cleanups = [];
  const listen = (el, ev, fn, o) => { el.addEventListener(ev, fn, o); cleanups.push(() => el.removeEventListener(ev, fn, o)); };

  let camTrack = null, screenTrack = null, micTrack = null;
  const mic = { on: true };
  const gum = (c, ms) => Promise.race([
    navigator.mediaDevices.getUserMedia(c),
    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms)),
  ]);
  toast('Allow camera & microphone access in your browser if prompted…');
  try {
    const s = await gum({ audio: { echoCancellation: true, noiseSuppression: true }, video: { width: 1280, height: 720 } }, 20000);
    micTrack = s.getAudioTracks()[0]; camTrack = s.getVideoTracks()[0];
  } catch {
    try {
      const s = await gum({ audio: true }, 8000);
      micTrack = s.getAudioTracks()[0];
      toast('Camera unavailable (blocked or in use) — joined with audio only.', true);
    } catch { toast('No camera/microphone access — you can still chat, share files and draw.', true); }
  }
  if (!micTrack) mic.on = false;

  const videoTrack = () => screenTrack || camTrack || null;
  const myState = () => ({ mic: mic.on && !!micTrack, cam: !!videoTrack(), screen: !!screenTrack });

  const info = await new Promise((resolve) => {
    socket.on('connect_error', (e) => resolve({ error: e.message === 'unauthorized' ? 'Session expired. Please sign in again.' : 'Cannot reach server.' }));
    if (socket.connected) socket.emit('join', { roomId }, resolve);
    else socket.once('connect', () => socket.emit('join', { roomId }, resolve));
  });
  if (info.error) { stopMedia(); socket.close(); throw new Error(info.error); }
  const self = info.self;

  const grid = $('#grid'), stage = $('#stage'), side = $('#side');
  grid.innerHTML = '';
  $('#room-title').textContent = info.room.name;

  const tiles = new Map(); // id -> {el, video, name}
  function addTile(id, name, local) {
    const el = document.createElement('div');
    el.className = 'tile' + (local ? ' local' : '');
    el.innerHTML = `<video autoplay playsinline ${local ? 'muted' : ''}></video><div class="avatar">${esc(name[0] || '?')}</div><div class="label"><span class="mic-off hidden">${icon('mic-off')}</span><span>${esc(name)}${local ? ' (You)' : ''}</span></div>`;
    grid.appendChild(el);
    const t = { el, video: $('video', el), name };
    tiles.set(id, t);
    grid.dataset.n = Math.min(tiles.size, 8);
    return t;
  }
  function setTileState(id, s) {
    const t = tiles.get(id); if (!t) return;
    t.el.classList.toggle('has-video', !!s.cam);
    t.el.classList.toggle('screen', !!s.screen);
    $('.mic-off', t.el).classList.toggle('hidden', !!s.mic);
  }
  function removeTile(id) { tiles.get(id)?.el.remove(); tiles.delete(id); grid.dataset.n = Math.max(1, Math.min(tiles.size, 8)); }

  const selfTile = addTile(self, user.username, true);
  const showLocal = () => {
    selfTile.video.srcObject = videoTrack() ? new MediaStream([videoTrack()]) : null;
    setTileState(self, myState());
  };
  showLocal();

  const roster = new Map([[self, { name: user.username, state: myState() }]]);
  function renderPeople() {
    $('#people').innerHTML = [...roster.entries()].map(([id, p]) =>
      `<li><span class="avatar">${esc(p.name[0])}</span><span>${esc(p.name)}${id === self ? ' (You)' : ''}</span>${p.state.mic ? '' : icon('mic-off')}</li>`).join('');
  }

  let playHint = false;
  const peers = new Map(); // id -> {pc, stream, aSender, vSender, chain}
  function ensurePeer(id, name, state) {
    let p = peers.get(id);
    if (!p) {
      p = { pc: null, stream: new MediaStream(), chain: Promise.resolve() };
      peers.set(id, p);
      const t = addTile(id, name || 'Guest');
      t.video.srcObject = p.stream;
      roster.set(id, { name: name || 'Guest', state: state || { mic: true, cam: true, screen: false } });
      setTileState(id, roster.get(id).state);
      renderPeople();
    }
    return p;
  }
  function initPc(id, p) {
    const pc = new RTCPeerConnection(ICE);
    p.pc = pc;
    pc.onicecandidate = (e) => e.candidate && socket.emit('signal', { to: id, data: { candidate: e.candidate } });
    pc.ontrack = (e) => {
      if (!p.stream.getTracks().includes(e.track)) p.stream.addTrack(e.track);
      const vid = tiles.get(id).video;
      vid.srcObject = p.stream;
      vid.play().catch(() => {
        if (!playHint) { playHint = true; toast('Click anywhere to start incoming audio/video.'); }
        document.addEventListener('click', () => vid.play().catch(() => {}), { once: true });
      });
      if (e.track.kind === 'audio') watchSpeaking(id, p.stream);
    };
    pc.onconnectionstatechange = () => {
      const t = tiles.get(id); if (!t) return;
      let c = $('.conn', t.el);
      if (['connected', 'closed'].includes(pc.connectionState)) return c?.remove();
      if (!c) { c = document.createElement('div'); c.className = 'conn'; t.el.appendChild(c); }
      c.textContent = pc.connectionState === 'failed' ? 'Connection failed' : 'Connecting…';
      if (pc.connectionState === 'failed') pc.restartIce?.();
    };
    return pc;
  }
  // newcomer sends the offers
  async function callPeer(id) {
    const p = ensurePeer(id);
    const pc = initPc(id, p);
    const a = pc.addTransceiver(micTrack || 'audio', { direction: 'sendrecv' });
    const v = pc.addTransceiver(videoTrack() || 'video', { direction: 'sendrecv' });
    p.aSender = a.sender; p.vSender = v.sender;
    await pc.setLocalDescription(await pc.createOffer());
    socket.emit('signal', { to: id, data: { sdp: pc.localDescription } });
  }
  function onSignal({ from, data }) {
    const p = ensurePeer(from);
    p.chain = p.chain.then(async () => {
      if (data.sdp) {
        if (data.sdp.type === 'offer') {
          const pc = p.pc || initPc(from, p);
          await pc.setRemoteDescription(data.sdp);
          for (const t of pc.getTransceivers()) {
            t.direction = 'sendrecv';
            const kind = t.receiver.track.kind;
            if (kind === 'audio') { p.aSender = t.sender; if (micTrack) await t.sender.replaceTrack(micTrack); }
            else { p.vSender = t.sender; if (videoTrack()) await t.sender.replaceTrack(videoTrack()); }
          }
          await pc.setLocalDescription(await pc.createAnswer());
          socket.emit('signal', { to: from, data: { sdp: pc.localDescription } });
        } else await p.pc.setRemoteDescription(data.sdp);
      } else if (data.candidate && p.pc) {
        try { await p.pc.addIceCandidate(data.candidate); } catch {}
      }
    }).catch((e) => console.error('signal error', e));
  }
  function dropPeer(id) {
    const p = peers.get(id);
    p?.pc?.close(); peers.delete(id); roster.delete(id); removeTile(id); renderPeople();
  }

  // speaking indicator
  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const analysers = new Map();
  function watchSpeaking(id, stream) {
    if (analysers.has(id) || !stream.getAudioTracks().length) return;
    const an = audioCtx.createAnalyser(); an.fftSize = 256;
    audioCtx.createMediaStreamSource(stream).connect(an);
    analysers.set(id, { an, buf: new Uint8Array(an.frequencyBinCount) });
  }
  if (micTrack) watchSpeaking(self, new MediaStream([micTrack]));
  const speakTimer = setInterval(() => {
    for (const [id, { an, buf }] of analysers) {
      an.getByteFrequencyData(buf);
      const lvl = buf.reduce((a, b) => a + b, 0) / buf.length;
      const t = tiles.get(id);
      t?.el.classList.toggle('speaking', lvl > 18 && (id !== self || mic.on));
    }
  }, 200);
  cleanups.push(() => clearInterval(speakTimer));

  const broadcastState = () => {
    const s = myState();
    roster.get(self).state = s; setTileState(self, s); renderPeople();
    socket.emit('state', s);
  };

  socket.on('peer-joined', ({ id, username, state }) => { ensurePeer(id, username, state); toast(`${username} joined`); });
  socket.on('peer-left', ({ id }) => { const n = roster.get(id)?.name; dropPeer(id); if (n) toast(`${n} left`); });
  socket.on('signal', onSignal);
  socket.on('state', ({ id, state }) => {
    const r = roster.get(id); if (!r) return;
    r.state = state; setTileState(id, state); renderPeople();
  });
  socket.on('disconnect', () => { toast('Connection to server lost.', true); leave(); });

  for (const p of info.peers) { ensurePeer(p.id, p.username, p.state); }
  renderPeople();
  for (const p of info.peers) callPeer(p.id).catch((e) => console.error(e));

  const setBtn = (b, onCls, offCls, ic, label) => {
    b.classList.remove('on', 'off'); if (onCls) b.classList.add(onCls);
    b.innerHTML = `${icon(ic)}<span>${label}</span>` + (b.id === 'btn-side' ? b.querySelector('.dot')?.outerHTML || '' : '');
  };
  const refreshButtons = () => {
    const m = myState();
    setBtn($('#btn-mic'), m.mic ? '' : 'off', '', m.mic ? 'mic' : 'mic-off', m.mic ? 'Mic' : 'Unmute');
    setBtn($('#btn-cam'), camTrack ? '' : 'off', '', camTrack ? 'video' : 'video-off', 'Camera');
    setBtn($('#btn-screen'), screenTrack ? 'on' : '', '', 'monitor', screenTrack ? 'Stop share' : 'Share');
  };
  refreshButtons();

  const pushVideo = async () => {
    const t = videoTrack();
    await Promise.all([...peers.values()].map((p) => p.vSender?.replaceTrack(t).catch(() => {})));
    showLocal(); broadcastState(); refreshButtons();
  };

  listen($('#btn-mic'), 'click', toggleMic);
  function toggleMic() {
    if (!micTrack) return toast('No microphone available.', true);
    mic.on = !mic.on; micTrack.enabled = mic.on;
    broadcastState(); refreshButtons();
  }
  listen($('#btn-cam'), 'click', toggleCam);
  async function toggleCam() {
    if (camTrack) { camTrack.stop(); camTrack = null; }
    else {
      try { camTrack = (await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } })).getVideoTracks()[0]; }
      catch { return toast('Could not access camera.', true); }
    }
    await pushVideo();
  }
  listen($('#btn-screen'), 'click', async () => {
    if (screenTrack) return stopScreen();
    if (!navigator.mediaDevices.getDisplayMedia) return toast('Screen sharing is not supported in this browser.', true);
    try {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: false });
      screenTrack = s.getVideoTracks()[0];
      screenTrack.addEventListener('ended', stopScreen);
      await pushVideo();
    } catch { /* user cancelled */ }
  });
  async function stopScreen() {
    if (!screenTrack) return;
    screenTrack.stop(); screenTrack = null; await pushVideo();
  }
  const keyHandler = (e) => {
    if (/input|textarea/i.test(e.target.tagName)) return;
    if (e.key === 'm') toggleMic(); if (e.key === 'v') toggleCam();
  };
  listen(document, 'keydown', keyHandler);

  let unread = 0;
  const showPanel = (name) => {
    side.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.panel === name));
    ['chat', 'files', 'people'].forEach((n) => $('#panel-' + n).classList.toggle('hidden', n !== name));
  };
  side.querySelectorAll('.tab').forEach((t) => listen(t, 'click', () => showPanel(t.dataset.panel)));
  const sideOpen = () => !side.classList.contains('hidden');
  const setUnread = (n) => { unread = n; $('#unread').classList.toggle('hidden', !n); };
  listen($('#btn-side'), 'click', () => { side.classList.toggle('hidden'); if (sideOpen()) { setUnread(0); scrollMsgs(); } });
  setUnread(0);

  const msgsEl = $('#msgs'), fileList = $('#filelist');
  const scrollMsgs = () => { msgsEl.scrollTop = msgsEl.scrollHeight; };
  msgsEl.innerHTML = ''; fileList.innerHTML = '';
  const fileCard = (meta, who) => `<div class="fcard">${icon('clip')}<div><span class="nm" title="${esc(meta.name)}">${esc(meta.name)}</span></div><small>${fmtSize(meta.size)}${who ? ' · ' + esc(who) : ''}</small></div><button class="icon-btn" data-dl="${esc(meta.fileId)}" data-name="${esc(meta.name)}" data-type="${esc(meta.type || '')}" title="Download &amp; decrypt">${icon('download')}</button></div>`;

  async function renderMessage(m, live) {
    const data = await decryptJSON(key, m.payload);
    const mine = m.userId === user.id;
    const div = document.createElement('div');
    div.className = 'msg' + (mine ? ' mine' : '');
    let body;
    if (!data) body = `<div class="bubble bad">🔒 Can't decrypt — wrong room key</div>`;
    else if (m.kind === 'file') {
      body = `<div class="bubble">${fileCard(data)}</div>`;
      const li = document.createElement('li'); li.innerHTML = fileCard(data, m.username); fileList.prepend(li);
    } else body = `<div class="bubble">${esc(data.text)}</div>`;
    div.innerHTML = `<div class="meta">${mine ? '' : esc(m.username) + ' · '}${fmtTime(m.ts)}</div>${body}`;
    msgsEl.appendChild(div);
    if (live && !mine && !sideOpen()) setUnread(unread + 1);
    if (sideOpen()) scrollMsgs();
  }
  const queue = Promise.resolve();
  let msgChain = queue;
  const pushMsg = (m, live) => (msgChain = msgChain.then(() => renderMessage(m, live)));
  info.messages.forEach((m) => pushMsg(m, false));
  socket.on('chat', (m) => pushMsg(m, true));

  listen($('#chat-form'), 'submit', async (e) => {
    e.preventDefault();
    const input = $('#chat-input'), text = input.value.trim();
    if (!text) return;
    input.value = '';
    socket.emit('chat', { kind: 'text', payload: await encryptJSON(key, { text }) });
  });

  async function shareFile(file) {
    if (file.size > MAX_FILE) return toast(`${file.name} is larger than 25 MB.`, true);
    toast(`Encrypting & uploading ${file.name}…`);
    try {
      const enc = await encryptBytes(key, new Uint8Array(await file.arrayBuffer()));
      const { id } = await api(`/api/rooms/${roomId}/files`, { method: 'POST', body: enc, raw: true });
      socket.emit('chat', { kind: 'file', payload: await encryptJSON(key, { fileId: id, name: file.name, size: file.size, type: file.type }) });
    } catch (e) { toast(`Upload failed: ${e.message}`, true); }
  }
  const fileInput = $('#file-input');
  listen(fileInput, 'change', () => { [...fileInput.files].forEach(shareFile); fileInput.value = ''; });
  const drop = $('#drop');
  ['dragover', 'dragenter'].forEach((ev) => listen(side, ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => listen(side, ev, () => drop.classList.remove('over')));
  listen(side, 'drop', (e) => { e.preventDefault(); [...e.dataTransfer.files].forEach(shareFile); });

  async function onDownload(e) {
    const b = e.target.closest('[data-dl]'); if (!b) return;
    try {
      const cipher = new Uint8Array(await api(`/api/files/${b.dataset.dl}`));
      const plain = await decryptBytes(key, cipher);
      const url = URL.createObjectURL(new Blob([plain], { type: b.dataset.type || 'application/octet-stream' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: b.dataset.name });
      a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch { toast('Could not download or decrypt this file.', true); }
  }
  listen(msgsEl, 'click', onDownload); listen(fileList, 'click', onDownload);

  const board = createBoard($('#board'), $('#canvas-box'), async (item) => socket.emit('wb', await encryptJSON(key, item)));
  const loadBoard = async (payloads) => board.load((await Promise.all(payloads.map((p) => decryptJSON(key, p)))).filter(Boolean));
  let wbChain = loadBoard(info.board);
  socket.on('wb', (p) => { wbChain = wbChain.then(async () => { const it = await decryptJSON(key, p); if (it) board.apply(it); }); });
  socket.on('wb-clear', () => board.clear());

  const sw = $('#swatches'); sw.innerHTML = '';
  COLORS.forEach((c, i) => {
    const b = document.createElement('button'); b.style.background = c; b.title = c;
    if (i === 0) b.classList.add('active');
    listen(b, 'click', () => { board.state.color = c; sw.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b)); if (board.state.tool === 'eraser') selectTool('pen'); });
    sw.appendChild(b);
  });
  const selectTool = (t) => { board.state.tool = t; $('#tools').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.tool === t)); };
  $('#tools').querySelectorAll('button').forEach((b) => listen(b, 'click', () => selectTool(b.dataset.tool)));
  selectTool('pen');
  $('#size').value = 4; board.state.size = 4;
  listen($('#size'), 'input', (e) => (board.state.size = +e.target.value));
  listen($('#board-clear'), 'click', () => { if (confirm('Clear the whiteboard for everyone?')) { board.clear(); socket.emit('wb-clear'); } });
  listen($('#board-save'), 'click', () => Object.assign(document.createElement('a'), { href: board.png(), download: `whiteboard-${roomId}.png` }).click());
  listen($('#btn-board'), 'click', () => {
    const on = stage.classList.toggle('board-mode');
    $('#btn-board').classList.toggle('on', on);
  });
  stage.classList.remove('board-mode'); $('#btn-board').classList.remove('on');
  side.classList.add('hidden');
  showPanel('chat');

  function stopMedia() {
    [micTrack, camTrack, screenTrack].forEach((t) => t?.stop());
  }
  let left = false;
  function leave() {
    if (left) return; left = true;
    peers.forEach((p) => p.pc?.close());
    stopMedia(); cleanups.forEach((f) => f()); audioCtx.close().catch(() => {});
    socket.close(); grid.innerHTML = ''; stage.classList.remove('board-mode');
    onLeave?.();
  }
  listen($('#btn-leave'), 'click', leave);
  window.addEventListener('pagehide', leave, { once: true });

  return { leave };
}
