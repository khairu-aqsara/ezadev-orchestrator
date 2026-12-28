'use strict';
// The copy buttons need https, and Cloudflare also answers on http.
if (location.href.startsWith('http://orchestrator.ezadev.com')) location.replace(location.href.replace('http:', 'https:'));
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const css = getComputedStyle(document.documentElement);
const token = (name) => css.getPropertyValue(name).trim();
const RAMP = Array.from({ length: 8 }, (_, i) => token(`--glyph-${i}`));
const TEXT = 'orchestrator analyst architect database implementor reviewer tester plan approve T1 T2 T3 T4 pnpm test rejected signed off '.replaceAll(' ', '.');
const status = $('[data-status]');
const sleep = (ms) => new Promise((done) => setTimeout(done, calm ? Math.min(ms, 60) : ms));
const seen = (el, fn, options) => new IntersectionObserver((entries) => entries.forEach((e) => fn(e.isIntersecting)), options).observe(el);

/* Copy buttons */
$$('[data-copy]').forEach((button) => {
  const label = button.textContent;
  button.addEventListener('click', async () => {
    const text = $$('.line', document.getElementById(button.dataset.copy)).map((l) => l.textContent).join('\n');
    try { await navigator.clipboard.writeText(text); button.textContent = 'Copied'; }
    catch { button.textContent = 'Select and copy it'; }
    status.textContent = button.textContent;
    setTimeout(() => { button.textContent = label; status.textContent = ''; }, 1400);
  });
});

/* The hero: the app icon as a solid object, ray marched and printed in glyphs */
(function art() {
  const box = $('[data-art]'), canvas = $('canvas', box), pause = $('[data-pause-art]');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const CW = 6.5, CH = 12;
  let cols, rows, dpr, atlas, order, heat, ox, oy, unit;
  let running = !calm, visible = true, frame = 0, last = 0, t = 0.6, born = null, spin = 0, spinGoal = 0;
  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  const chars = [...new Set(TEXT)], sheet = document.createElement('canvas');

  function size() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    const r = box.getBoundingClientRect();
    canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
    cols = Math.floor(r.width / CW); rows = Math.floor(r.height / CH);
    ox = cols / 2; oy = rows / 2;
    unit = Math.min(r.width / 2.75, r.height / 2.95);
    heat = new Float32Array(cols * rows);
    order = Float32Array.from({ length: cols * rows }, () => Math.random());
    sheet.width = Math.ceil(chars.length * CW * dpr); sheet.height = Math.ceil(8 * CH * dpr);
    const s = sheet.getContext('2d');
    s.scale(dpr, dpr); s.textAlign = 'center'; s.textBaseline = 'middle';
    RAMP.forEach((color, level) => {
      s.fillStyle = color;
      s.font = `${level < 3 ? 400 : 700} ${level < 3 ? 7 : 10}px ${token('--font-body')}`;
      chars.forEach((c, i) => s.fillText(c, (i + 0.5) * CW, (level + 0.5) * CH));
    });
    atlas = Array.from(TEXT, (c) => chars.indexOf(c));
  }

  const { hypot, abs, max, min, sin, cos, sqrt } = Math;
  let bars = [0.95, 0.65, 1.14];
  function rbox(x, y, z, hx, hy, hz, r) {
    const a = abs(x) - hx + r, b = abs(y) - hy + r, c = abs(z) - hz + r;
    return hypot(max(a, 0), max(b, 0), max(c, 0)) + min(max(a, b, c), 0) - r;
  }
  let part = 0;
  function scene(x, y, z) {
    let d = hypot(x, y - 1.11, z) - 0.3; part = 0;
    const m = hypot(x, max(0, y - 0.95, 0.05 - y), z) - 0.07; if (m < d) { d = m; part = 1; }
    const ax = abs(x);
    const h = hypot(max(0, ax - 0.9), y - 0.5, z) - 0.07; if (h < d) { d = h; part = 1; }
    const v = hypot(ax - 0.9, max(0, y - 0.5, 0.05 - y), z) - 0.07; if (v < d) { d = v; part = 1; }
    const i = x < -0.45 ? 0 : x > 0.45 ? 2 : 1, half = bars[i] / 2;
    const b = rbox(x - (i - 1) * 0.9, y - 0.04 + half, z, 0.29, half, 0.26, 0.14); if (b < d) { d = b; part = 2; }
    return d;
  }

  function draw(now) {
    const turn = sin(t * 0.5) * 0.55 + pointer.x * 0.5 + spin, tilt = 0.18 + pointer.y * 0.25;
    const cy = cos(turn), sy = sin(turn), cx = cos(tilt), sx = sin(tilt);
    bars = [0.95, 0.65, 1.14].map((b, i) => b + 0.24 * sin(t * (2.1 + i * 0.45) + i * 2) * (0.6 + 0.4 * sin(t * 0.7 + i)));
    const toLocal = (x, y, z) => { const y1 = y * cx + z * sx, z1 = z * cx - y * sx; return [x * cy + z1 * sy, y1, z1 * cy - x * sy]; };
    const [dx, dy, dz] = toLocal(0, 0, -1);
    const [lx, ly, lz] = toLocal(-0.45, 0.6, 0.66);
    const age = calm ? 9 : (now - born) / 1500;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const w = CW * dpr, h = CH * dpr;
    for (let r = 0; r < rows; r++) {
      const settled = age * 1.4 - (r / rows) * 0.8;
      for (let c = 0; c < cols; c++) {
        const k = r * cols + c;
        const u = (c + 0.5 - ox) * CW / unit, v = (oy - r - 0.5) * CH / unit + 0.14;
        let level = 0;
        if (abs(u) < 1.45 && abs(v - 0.14) < 1.6) {
          let [x, y, z] = toLocal(u, v, 1.6), far = 0;
          for (let step = 0; step < 32 && far < 3.2; step++) {
            const d = scene(x, y, z);
            if (d < 0.012) {
              const kind = part, e = 0.01, d0 = scene(x, y, z);
              let nx = scene(x + e, y, z) - d0, ny = scene(x, y + e, z) - d0, nz = scene(x, y, z + e) - d0;
              const n = sqrt(nx * nx + ny * ny + nz * nz) || 1; nx /= n; ny /= n; nz /= n;
              let light = 0.16 + 0.8 * max(0, nx * lx + ny * ly + nz * lz) + 0.12 * max(0, ny);
              if (kind === 1) { const s = (abs(x) + 1.1 - y - t * 0.9) % 1.1; light = (s < 0 ? s + 1.1 : s) < 0.22 ? 1 : light * 0.6; }
              if (kind === 0) light += 0.12;
              level = 1 + min(7, light * 7.4);
              break;
            }
            x += dx * d; y += dy * d; z += dz * d; far += d;
          }
        }
        if (settled < order[k]) level = order[(k * 7 + (now >> 6)) % order.length] < 0.16 ? 1 + ((k + (now >> 5)) % 5) : 0;
        if (heat[k] > 0.04) { level = max(level, heat[k] * 8); heat[k] *= 0.9; }
        level |= 0;
        if (!level) continue;
        const glyph = atlas[(k + (level > 6 ? now >> 8 : 0)) % atlas.length];
        ctx.drawImage(sheet, glyph * w, (min(level, 8) - 1) * h, w, h, c * w, r * h, w, h);
      }
    }
  }

  function tick(now) {
    frame = 0;
    if (!visible || document.hidden) return;
    if (now - last > 38) {
      const dt = min(0.1, (now - last) / 1000); last = now;
      born ??= now;
      if (running) t += dt;
      pointer.x += (pointer.tx - pointer.x) * 0.12; pointer.y += (pointer.ty - pointer.y) * 0.12;
      spin += (spinGoal - spin) * 0.08;
      draw(now);
    }
    if (running) frame = requestAnimationFrame(tick);
  }
  const wake = () => { if (!frame) frame = requestAnimationFrame(tick); };

  function stir(e, reach) {
    const r = canvas.getBoundingClientRect(), px = (e.clientX - r.left) / CW, py = (e.clientY - r.top) / CH;
    for (let y = max(0, py - reach | 0); y < min(rows, py + reach); y++) for (let x = max(0, px - 2 * reach | 0); x < min(cols, px + 2 * reach); x++) {
      const d = hypot((x - px) / 2, y - py) / reach;
      if (d < 1 && order[y * cols + x] > d * 0.8) heat[y * cols + x] = max(heat[y * cols + x], 1 - d * 0.6);
    }
  }

  document.fonts.load(`700 10px ${token('--font-body')}`).catch(() => {}).then(() => {
    size(); box.classList.add('is-live');
    if (calm) { draw(0); return; }
    pause.hidden = false;
    canvas.addEventListener('pointermove', (e) => {
      if (!running) return;
      const r = canvas.getBoundingClientRect();
      pointer.tx = (e.clientX - r.left) / r.width * 2 - 1; pointer.ty = (e.clientY - r.top) / r.height * 2 - 1;
      stir(e, 3.2);
    });
    canvas.addEventListener('pointerleave', () => { pointer.tx = pointer.ty = 0; });
    canvas.addEventListener('click', (e) => { if (running) { spinGoal += Math.PI * 2; stir(e, 12); } });
    pause.addEventListener('click', () => { running = !running; pause.textContent = running ? 'Pause' : 'Play'; wake(); });
    seen(box, (on) => { visible = on; if (on) wake(); });
    document.addEventListener('visibilitychange', wake);
  });
  new ResizeObserver(() => { if (atlas) { size(); calm ? draw(0) : wake(); } }).observe(box);
})();

/* Glyph confetti */
function confetti(canvas) {
  if (calm) return;
  const r = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2), ctx = canvas.getContext('2d');
  canvas.width = r.width * dpr; canvas.height = r.height * dpr;
  const bits = Array.from({ length: 160 }, () => ({ x: r.width * (0.5 + Math.random() * 0.4), y: r.height * 0.85, vx: (Math.random() - 0.6) * 620, vy: -300 - Math.random() * 620, c: '+*$#{}<>/;'[Math.random() * 10 | 0], l: 3 + (Math.random() * 5 | 0) }));
  let last = performance.now(); const end = last + 2600;
  ctx.font = `700 ${18 * dpr}px ${token('--font-body')}`;
  requestAnimationFrame(function fall(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (now > end) return;
    ctx.globalAlpha = Math.min(1, (end - now) / 700);
    for (const b of bits) { b.vy += 900 * dt; b.x += b.vx * dt; b.y += b.vy * dt; ctx.fillStyle = RAMP[b.l]; ctx.fillText(b.c, b.x * dpr, b.y * dpr); }
    requestAnimationFrame(fall);
  });
}

/* The toy team */
(function team() {
  const pre = $('[data-map]'), log = $('[data-log]'), gate = $('[data-gate]'), form = $('[data-ask]'), input = $('input', form), W = 46, H = 19;
  const boxes = {
    orchestrator: [14, 0, ' orchestrator '], analyst: [0, 6, 'analyst'], architect: [10, 6, 'architect'], database: [22, 6, 'database'], implementor: [33, 6, 'implementor'],
    checks: [6, 12, 'checks'], reviewer: [18, 12, 'reviewer'], tester: [32, 12, 'tester'], you: [31, 16, ' you, boss '], done: [9, 16, ' done '],
  };
  const base = Array.from({ length: H }, () => Array(W).fill(' '));
  const put = (x, y, s) => [...s].forEach((c, i) => { base[y][x + i] = c; });
  put(4, 4, '-'.repeat(36)); put(4, 10, '-'.repeat(36));
  [4, 15, 26, 39].forEach((x) => { base[4][x] = '+'; base[5][x] = '|'; base[9][x] = '|'; base[10][x] = '+'; });
  base[3][22] = '|'; base[4][22] = '+'; base[10][9] = '+'; base[11][9] = '|';
  put(14, 13, '----'); put(28, 13, '----'); base[15][36] = '|'; put(17, 17, '-'.repeat(14));
  for (const [x, y, name] of Object.values(boxes)) { const edge = `+${'-'.repeat(name.length)}+`; put(x, y, edge); put(x, y + 1, `|${name}|`); put(x, y + 2, edge); }

  const lit = new Map(), tokens = new Map();
  let beat = 0, spinner = 0, run = 0;
  function render() {
    const cls = Array.from({ length: H }, () => Array(W).fill('')), out = base.map((r) => [...r]);
    for (const name of lit.keys()) {
      const [x, y, label] = boxes[name];
      for (let j = 0; j < 3; j++) for (let i = 0; i < label.length + 2; i++) cls[y + j][x + i] = 'on';
      if (name !== 'you' && name !== 'done') out[y][x + label.length] = '|/-\\'[beat % 4];
    }
    for (const [name, [x, y]] of tokens) [...name].forEach((c, i) => { if (x + i < W) { out[y][x + i] = c; cls[y][x + i] = 'tok'; } });
    pre.replaceChildren();
    out.forEach((row, y) => {
      for (let x = 0; x < W;) {
        let end = x; while (end < W && cls[y][end] === cls[y][x]) end++;
        const text = row.slice(x, end).join('');
        if (cls[y][x]) { const s = document.createElement('span'); s.className = cls[y][x]; s.textContent = text; pre.append(s); } else pre.append(text);
        x = end;
      }
      if (y < H - 1) pre.append('\n');
    });
  }
  const light = (name) => { lit.set(name, (lit.get(name) || 0) + 1); render(); };
  const dim = (name) => { const n = lit.get(name) - 1; n > 0 ? lit.set(name, n) : lit.delete(name); render(); };
  const say = (who, text, kind = '') => {
    const li = document.createElement('li'), b = document.createElement('b');
    b.textContent = who; li.className = kind; li.append(b, text); log.append(li); log.scrollTop = log.scrollHeight;
  };
  const ask = (label) => new Promise((done) => {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'btn btn--quiet'; button.textContent = label;
    button.addEventListener('click', () => { gate.replaceChildren(); done(); });
    gate.replaceChildren(button); log.scrollTop = log.scrollHeight;
    if (form.contains(document.activeElement) || document.activeElement === document.body) button.focus({ preventScroll: true });
  });
  async function travel(name, ...points) {
    let [x, y] = points[0];
    for (const [tx, ty] of points) while (x !== tx || y !== ty) {
      tokens.set(name, [x, y]); render(); await sleep(26);
      x += Math.sign(tx - x); y += Math.sign(ty - y);
    }
    tokens.delete(name); render();
  }
  const middle = { analyst: 4, architect: 15, database: 26, implementor: 39 };
  const give = (t, who) => travel(t, [22, 3], [22, 4], [middle[who], 4], [middle[who], 5]);
  const toChecks = (t, who) => travel(t, [middle[who], 9], [middle[who], 10], [9, 10], [9, 11]);
  const work = async (name, ms) => { light(name); await sleep(ms); dim(name); };

  async function task(t, who, ms, flawed) {
    await give(t, who);
    await work(who, ms);
    for (;;) {
      await toChecks(t, who); await work('checks', 500);
      await travel(t, [14, 13], [17, 13]); await work('reviewer', 800);
      if (!flawed) break;
      flawed = false;
      say('reviewer', `${t} rejected: it works, but only on Tuesdays.`, 'is-bad');
      await travel(t, [22, 11], [22, 10], [middle[who], 10], [middle[who], 9]);
      say(who, 'Fair.'); await work(who, 1300);
    }
    await travel(t, [28, 13], [31, 13]); await work('tester', 700);
    await travel(t, [36, 15], [36, 16]);
    say('tester', `${t} passed.`, 'is-good');
  }

  async function start(text) {
    if (run) return;
    run = 1;
    const controls = $$('input, button', form); controls.forEach((c) => { c.disabled = true; });
    log.replaceChildren(); lit.clear(); tokens.clear();
    if (!calm) spinner = setInterval(() => { beat++; if (lit.size) render(); }, 120);
    say('you', text); light('orchestrator'); await sleep(900);
    if (/rust/i.test(text)) { say('orchestrator', 'Of course you do.'); await sleep(700); }
    say('orchestrator', 'Four tasks in different files, so they run together. OK?');
    await ask('Approve and start');
    say('you', 'Approved.');
    await Promise.all([
      task('T1', 'analyst', 900),
      sleep(350).then(() => task('T2', 'architect', 1700)),
      sleep(700).then(() => task('T3', 'database', 2600)),
      sleep(1050).then(() => task('T4', 'implementor', 2100, true)),
    ]);
    dim('orchestrator'); light('you');
    say('orchestrator', 'All four wait for you. Agents cannot do this part.');
    await ask('Sign off');
    await travel('T*', [30, 17], [17, 17]);
    dim('you'); light('done'); say('you', 'Done.', 'is-good');
    confetti($('[data-confetti]'));
    clearInterval(spinner); run = 0;
    controls.forEach((c) => { c.disabled = false; }); input.value = '';
  }
  form.addEventListener('submit', (e) => { e.preventDefault(); start(input.value.trim() || input.placeholder); });
  $$('[data-idea]').forEach((b) => b.addEventListener('click', () => { input.value = b.textContent; start(b.textContent); }));
  render();
})();

/* The recording plays only while it is in view */
(function recording() {
  const video = $('[data-demo]'), toggle = $('[data-demo-toggle]');
  let wanted = !calm;
  const label = () => { toggle.textContent = video.paused ? 'Play' : 'Pause'; };
  video.addEventListener('play', label); video.addEventListener('pause', label);
  toggle.addEventListener('click', () => { wanted = video.paused; wanted ? video.play().catch(label) : video.pause(); });
  seen(video, (on) => { on && wanted ? video.play().catch(label) : video.pause(); }, { threshold: 0.3 });
})();

/* Figures and small scenes play once when they come into view */
if (!calm) {
  const once = (el, fn) => { const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); fn(); } }, { threshold: 0.6 }); io.observe(el); };
  $$('[data-scramble]').forEach((el, i) => {
    const final = el.textContent;
    once(el, () => { let n = 0; const id = setInterval(() => { el.textContent = ++n > 12 + i * 5 ? final : '0123456789'[Math.random() * 10 | 0]; if (n > 12 + i * 5) clearInterval(id); }, 50); });
  });
  $$('[data-frames]').forEach((el) => {
    const final = el.textContent, row = el.closest('li');
    const frames = el.dataset.frames.split('|');
    let id = 0;
    const play = () => { if (id) return; let n = 0; el.textContent = frames[0]; id = setInterval(() => { if (++n < frames.length) el.textContent = frames[n]; else { clearInterval(id); id = 0; el.textContent = final; } }, 320); };
    once(row, play); row.addEventListener('pointerenter', play);
  });
}

/* Tabs */
$$('[data-tabs]').forEach((root) => {
  const tabs = $$('[role="tab"]', root);
  const select = (tab, focus) => tabs.forEach((t) => {
    const on = t === tab;
    t.setAttribute('aria-selected', on); t.tabIndex = on ? 0 : -1;
    document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
    if (on && focus) t.focus();
  });
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(t));
    t.addEventListener('keydown', (e) => { const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (step) select(tabs[(i + step + tabs.length) % tabs.length], true); });
  });
  const platform = navigator.platform;
  select(/win/i.test(platform) ? tabs[2] : /linux/i.test(platform) && !/android/i.test(navigator.userAgent) ? tabs[1] : tabs[0]);
});

/* Glyph rain, six seconds, Escape stops it */
let raining = false;
function rain() {
  if (raining) return;
  raining = true;
  const c = document.createElement('canvas'), ctx = c.getContext('2d'), dpr = Math.min(devicePixelRatio || 1, 2);
  c.className = 'rain'; c.setAttribute('aria-hidden', 'true'); document.body.append(c);
  c.width = innerWidth * dpr; c.height = innerHeight * dpr; ctx.scale(dpr, dpr); ctx.font = `700 16px ${token('--font-body')}`;
  const n = Math.ceil(innerWidth / 14), drops = Array.from({ length: n }, () => -Math.random() * 40), end = performance.now() + 6000;
  let last = 0, stop = false;
  const key = (e) => { if (e.key === 'Escape') stop = true; };
  addEventListener('keydown', key);
  requestAnimationFrame(function fall(now) {
    if (stop || now > end) { c.remove(); removeEventListener('keydown', key); raining = false; return; }
    if (now - last > 45) {
      last = now; ctx.clearRect(0, 0, innerWidth, innerHeight);
      ctx.globalAlpha = Math.min(1, (end - now) / 900);
      drops.forEach((d, i) => { for (let k = 0; k < 14; k++) { ctx.fillStyle = RAMP[7 - (k >> 1)]; ctx.fillText(TEXT[((d | 0) - k + i * 7 + 700) % TEXT.length], i * 14, ((d | 0) - k) * 18); } drops[i] = d > innerHeight / 18 + 14 ? -Math.random() * 12 : d + 1; });
    }
    requestAnimationFrame(fall);
  });
}

/* The command prompt */
(function shell() {
  const dialog = $('[data-shell]'), out = $('[data-shell-out]'), form = $('[data-shell-form]'), input = $('input', form);
  const go = (id) => { dialog.close(); document.getElementById(id).scrollIntoView({ behavior: calm ? 'auto' : 'smooth' }); };
  const history = []; let at = 0;
  const commands = {
    help: () => 'play      give the toy team a task\ninstall   show the build commands\nteam      list the members\nsource    open the repository\nmatrix    you know what this does\nclear     clean the screen\nexit      leave\n\n# Some commands are not in this list.',
    play: () => go('play'), install: () => go('install'),
    team: () => 'orchestrator, analyst, architect, database engineer, implementor, reviewer, tester\n\n# And you. You outrank all of them.',
    source: () => { location.href = 'https://github.com/khairu-aqsara/ezadev-orchestrator'; return 'Opening GitHub.'; },
    matrix: () => { if (calm) return 'Your system asks for less motion, so the rain stays off.'; dialog.close(); rain(); },
    clear: () => { out.replaceChildren(); }, exit: () => dialog.close(),
    whoami: () => 'The only one who can move a task to Done.',
    ls: () => 'docs  node_modules  node_modules  node_modules  src', pwd: () => '/one/shared/folder',
    git: (a) => a.startsWith('worktree') ? 'fatal: my disk is on a strict diet.' : a.startsWith('push') ? 'The app never pushes. That is your job.' : 'On branch main, nothing to regret.',
    rm: (a) => a.includes('node_modules') ? 'Freed 41 imaginary gigabytes. They will be back.' : 'The app would ask you first. So: are you sure?',
    sudo: () => 'You are already the boss.', vim: () => 'Opened. Now nobody knows how to leave. Try exit.', coffee: () => 'error 418: I am an orchestrator, not a teapot.',
    claude: () => 'Bring your own. I only hold the baton.',
  };
  const print = (text, cls) => { const p = document.createElement('div'); if (cls) p.className = cls; p.textContent = text; out.append(p); out.scrollTop = out.scrollHeight; };
  const open = () => { if (dialog.open) return; if (!out.childElementCount) print('Type help and press Enter.'); dialog.showModal(); input.focus(); };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const line = input.value.trim(); input.value = '';
    if (!line) return;
    history.push(line); at = history.length; print(`$ ${line}`, 'cmd');
    const [name, ...rest] = line.split(/\s+/), key = name.toLowerCase();
    const reply = Object.hasOwn(commands, key) ? commands[key](rest.join(' ')) : `${name}: not found. The analyst asks what you meant. Try help.`;
    if (reply) print(reply);
  });
  input.addEventListener('keydown', (e) => { const step = { ArrowUp: -1, ArrowDown: 1 }[e.key]; if (step && history.length) { e.preventDefault(); at = Math.max(0, Math.min(history.length, at + step)); input.value = history[at] ?? ''; } });
  $('[data-open-shell]').addEventListener('click', open);
  $('[data-close-shell]').addEventListener('click', () => dialog.close());
  addEventListener('keydown', (e) => { if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.target.closest('input, textarea')) { e.preventDefault(); open(); } });
  const code = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a']; let n = 0;
  addEventListener('keydown', (e) => { n = e.key === code[n] ? n + 1 : e.key === code[0] ? 1 : 0; if (n === code.length) { n = 0; if (!calm) rain(); } });
})();

console.log('%cYou opened the console. The reviewer approves.\nPress / on the page and type help.', `font: 14px monospace; color: ${token('--color-accent')}; background: ${token('--color-paper')}; padding: 8px`);
