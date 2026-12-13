// Death-animation gallery for local review: http://localhost:5173/?debug
// Loaded by main.js only on localhost with ?debug, so it never shows on the hosted site.
// Keys: ←/→ previous/next trap, Space replay, F freeze at the set time, R resume.

const LABELS = {
  lightning: 'Lightning', spikes: 'Spear', cannon: 'Cannon', gauntlet: 'Gauntlet', bullets: 'Bullets', anvil: 'Anvil',
  saw: 'Buzz saw', bomb: 'Bomb', boulder: 'Boulder', axe: 'Pendulum', hammer: 'Hammer', arrows: 'Arrows',
};

export function mount(game) {
  const types = game.TRAP_TYPES;
  let current = types[0];
  let stopAll = false;

  const css = document.createElement('style');
  css.textContent = `
  #dbg{position:fixed;top:166px;right:12px;z-index:50;width:290px;max-height:calc(100vh - 220px);overflow:auto;background:rgba(20,28,44,.92);
    color:#e8eefc;font:500 12px/1.35 system-ui,sans-serif;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.35);user-select:none}
  #dbg.min{width:auto} #dbg.min .body{display:none}
  #dbg header{display:flex;align-items:center;gap:8px;padding:8px 10px;font-weight:700;cursor:pointer}
  #dbg header span{flex:1}
  #dbg .body{padding:0 10px 10px;display:flex;flex-direction:column;gap:8px}
  #dbg .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:5px}
  #dbg button{all:unset;cursor:pointer;text-align:center;padding:6px 4px;border-radius:7px;background:#2c3a57;color:#e8eefc;font-weight:600}
  #dbg button:hover{background:#3b4d73} #dbg button.on{background:#ffcf2e;color:#3a2a00}
  #dbg .row{display:flex;gap:5px;align-items:center;flex-wrap:wrap} #dbg .row > button{flex:1}
  #dbg label{opacity:.75} #dbg select,#dbg input{font:inherit;background:#0f1626;color:#e8eefc;border:1px solid #3b4d73;border-radius:6px;padding:3px 5px}
  #dbg input[type=number]{width:56px}
  #dbg .status{font:600 12px ui-monospace,monospace;color:#9fd0ff;min-height:16px}
  #dbg .hint{opacity:.55;font-size:11px}
  `;
  document.head.append(css);

  const el = document.createElement('div');
  el.id = 'dbg';
  el.innerHTML = `
    <header><span>🐞 Death animations</span><small>▾</small></header>
    <div class="body">
      <div class="grid" id="dbgTraps"></div>
      <div class="row"><button id="dbgWin">🏆 Win</button><button id="dbgAll">▶ Play all</button><button id="dbgStop">■ Stop</button></div>
      <div class="row"><label>Row</label><select id="dbgRow"></select><label>Tile</label><select id="dbgCol"></select>
        <label><input type="checkbox" id="dbgHide"> hide card</label></div>
      <div class="row"><label>Speed</label><button data-speed="1" class="on">1×</button><button data-speed="0.5">½×</button><button data-speed="0.25">¼×</button></div>
      <div class="row"><label>Camera</label><button data-cam="auto" class="on">Auto</button><button data-cam="side">Side</button><button data-cam="front">Phone</button></div>
      <div class="row"><label>Freeze at</label><input id="dbgT" type="number" step="0.05" min="0" value="0.5"><label>s</label>
        <button id="dbgFreeze">❚❚ Freeze</button><button id="dbgResume">▶ Resume</button></div>
      <div class="status" id="dbgStatus"></div>
      <div class="hint">←/→ pick · Space replay · F freeze · R resume. Freeze time counts from the moment the trap fires
        (row 1, tile 3).</div>
    </div>`;
  document.body.append(el);
  const $ = (id) => el.querySelector('#' + id);

  el.querySelector('header').onclick = () => el.classList.toggle('min');
  for (let r = 1; r <= game.ROWS; r++) $('dbgRow').add(new Option(`${r}`, r - 1));
  for (let c = 1; c <= game.COLS; c++) $('dbgCol').add(new Option(`${c}`, c - 1));
  $('dbgCol').value = 2;

  const trapBtns = {};
  for (const t of types) {
    const b = document.createElement('button');
    b.textContent = LABELS[t] ?? t;
    b.onclick = () => play(t);
    $('dbgTraps').append(b);
    trapBtns[t] = b;
  }
  const mark = (t) => { for (const [k, b] of Object.entries(trapBtns)) b.classList.toggle('on', k === t); };

  const status = (s) => { $('dbgStatus').textContent = s; };
  const timeout = (s) => new Promise((r) => setTimeout(r, s * 1000));
  const finished = (p) => Promise.race([p, timeout(20 / Math.max(game.timeScale, 0.1))]); // a reset mid-run never resolves
  const pos = () => [Number($('dbgRow').value), Number($('dbgCol').value)];

  async function play(t) {
    current = t; mark(t);
    const [r, c] = pos();
    status(`${LABELS[t]} — row ${r + 1}, tile ${c + 1}`);
    await finished(game.playTrap(t, r, c));
    if ($('dbgHide').checked) game.hideOverlay();
  }
  $('dbgWin').onclick = async () => {
    mark(null); status('Win sequence');
    await finished(game.playWin(pos()[1]));
    if ($('dbgHide').checked) game.hideOverlay();
  };
  $('dbgAll').onclick = async () => {
    stopAll = false;
    for (const t of types) {
      if (stopAll) break;
      await play(t);
      await timeout(1.2);
    }
    status(stopAll ? 'Stopped' : 'Played all 12');
  };
  $('dbgStop').onclick = () => { stopAll = true; game.reset(); status('Stopped'); };

  for (const b of el.querySelectorAll('[data-speed]')) {
    b.onclick = () => {
      game.slowmo(Number(b.dataset.speed));
      el.querySelectorAll('[data-speed]').forEach((x) => x.classList.toggle('on', x === b));
    };
  }
  for (const b of el.querySelectorAll('[data-cam]')) {
    b.onclick = () => {
      game.setCamMode(b.dataset.cam);
      el.querySelectorAll('[data-cam]').forEach((x) => x.classList.toggle('on', x === b));
    };
  }
  const freeze = () => {
    const sec = Number($('dbgT').value);
    mark(current);
    game.capture(current, sec);
    status(`${LABELS[current]} frozen at +${sec.toFixed(2)} s`);
  };
  $('dbgFreeze').onclick = freeze;
  $('dbgResume').onclick = () => { game.resume(); status(`${LABELS[current]} resumed`); };

  addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    const i = types.indexOf(current);
    if (e.key === 'ArrowRight') play(types[(i + 1) % types.length]);
    else if (e.key === 'ArrowLeft') play(types[(i - 1 + types.length) % types.length]);
    else if (e.key === ' ') { e.preventDefault(); play(current); }
    else if (e.key === 'f' || e.key === 'F') freeze();
    else if (e.key === 'r' || e.key === 'R') game.resume();
  });

  mark(null);
  status('Pick a trap — or ▶ Play all');
}
