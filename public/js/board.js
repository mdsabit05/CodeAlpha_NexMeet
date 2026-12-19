// whiteboard, fixed 1600x900 canvas
const W = 1600, H = 900;

export function createBoard(canvas, box, emit) {
  const ctx = canvas.getContext('2d');
  canvas.width = W; canvas.height = H;
  const st = { tool: 'pen', color: '#111827', size: 4 };

  const paintBg = () => { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); };
  paintBg();

  function draw(it) {
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = ctx.fillStyle = it.c;
    ctx.lineWidth = it.s;
    switch (it.t) {
      case 'eraser': ctx.strokeStyle = '#fff'; ctx.lineWidth = it.s * 4; // falls through
      case 'pen': {
        ctx.beginPath();
        const [f, ...rest] = it.p;
        ctx.moveTo(f[0], f[1]);
        if (!rest.length) ctx.lineTo(f[0] + 0.01, f[1]);
        rest.forEach((p) => ctx.lineTo(p[0], p[1]));
        ctx.stroke(); break;
      }
      case 'line':
        ctx.beginPath(); ctx.moveTo(...it.a); ctx.lineTo(...it.b); ctx.stroke(); break;
      case 'rect':
        ctx.strokeRect(it.a[0], it.a[1], it.b[0] - it.a[0], it.b[1] - it.a[1]); break;
      case 'ellipse':
        ctx.beginPath();
        ctx.ellipse((it.a[0] + it.b[0]) / 2, (it.a[1] + it.b[1]) / 2, Math.abs(it.b[0] - it.a[0]) / 2, Math.abs(it.b[1] - it.a[1]) / 2, 0, 0, Math.PI * 2);
        ctx.stroke(); break;
      case 'text': {
        const px = it.s * 4 + 14;
        ctx.font = `${px}px "Segoe UI", sans-serif`; ctx.textBaseline = 'top';
        String(it.text).split('\n').forEach((l, i) => ctx.fillText(l, it.a[0], it.a[1] + i * px * 1.25));
      }
    }
  }

  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return [Math.round(((e.clientX - r.left) * W) / r.width), Math.round(((e.clientY - r.top) * H) / r.height)];
  };

  let cur = null, base = null, pending = [], last = null, timer = null;

  const flush = () => {
    clearTimeout(timer); timer = null;
    if (pending.length && cur) {
      emit({ t: cur.t, c: cur.c, s: cur.s, p: [last, ...pending] });
      last = pending[pending.length - 1]; pending = [];
    }
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const p = pos(e);
    if (st.tool === 'text') return textInput(p);
    canvas.setPointerCapture(e.pointerId);
    cur = { t: st.tool, c: st.color, s: st.size, a: p, b: p };
    if (st.tool === 'pen' || st.tool === 'eraser') {
      last = p; pending = [];
      const dot = { ...cur, p: [p] }; draw(dot); emit(dot);
    } else base = ctx.getImageData(0, 0, W, H);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!cur) return;
    const p = pos(e);
    if (cur.t === 'pen' || cur.t === 'eraser') {
      const prev = pending.length ? pending[pending.length - 1] : last;
      draw({ ...cur, p: [prev, p] });
      pending.push(p);
      if (!timer) timer = setTimeout(flush, 40);
    } else {
      cur.b = p; ctx.putImageData(base, 0, 0); draw(cur);
    }
  });

  const end = () => {
    if (!cur) return;
    if (cur.t === 'pen' || cur.t === 'eraser') flush();
    else { ctx.putImageData(base, 0, 0); draw(cur); emit({ t: cur.t, c: cur.c, s: cur.s, a: cur.a, b: cur.b }); }
    cur = base = null;
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  function textInput(p) {
    box.querySelector('.board-text')?.remove();
    const r = canvas.getBoundingClientRect(), br = box.getBoundingClientRect();
    const inp = document.createElement('input');
    inp.className = 'board-text'; inp.placeholder = 'Type, press Enter';
    inp.style.left = `${r.left - br.left + (p[0] * r.width) / W}px`;
    inp.style.top = `${r.top - br.top + (p[1] * r.height) / H}px`;
    box.appendChild(inp); setTimeout(() => inp.focus());
    let done = false;
    const commit = (ok) => {
      if (done) return; done = true;
      const text = inp.value.trim(); inp.remove();
      if (ok && text) { const it = { t: 'text', c: st.color, s: st.size, a: p, text }; draw(it); emit(it); }
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(true); if (e.key === 'Escape') commit(false); });
    inp.addEventListener('blur', () => commit(true));
  }

  return {
    state: st,
    apply: draw,
    load(items) { paintBg(); items.forEach(draw); },
    clear() { paintBg(); },
    png() { return canvas.toDataURL('image/png'); },
  };
}
