// ============================================================
// ui.js  —  DOM rendering and interaction
// ============================================================

const CMD_GROUPS = [
  { label: '保守指令', cls: 'conservative', cmds: ['許諾','談判','撥款','工程','戍邊'] },
  { label: '穩健指令', cls: 'stable',       cmds: ['外交','開墾','貿易','行政','築防'] },
  { label: '激進指令', cls: 'aggressive',   cmds: ['慶典','擴張','稅金','奴隸','擴軍'] },
  { label: '轉換指令', cls: 'conversion',   cmds: ['分封','密謀','徭役','強徵','侵略'] },
  { label: '奧秘指令', cls: 'arcane',       cmds: ['預知','重塑'] },
];

const CMD_HINT = {
  '許諾':'-1R','外交':'+1R','慶典':'+2R','分封':'-1T +3R',
  '談判':'-1T','開墾':'+1T','擴張':'+2T','侵略':'-1P +3T',
  '撥款':'-1W','貿易':'+1W','稅金':'+2W','密謀':'-1R +3W',
  '工程':'-1L','行政':'+1L','奴隸':'+2L','徭役':'-1W +3L',
  '戍邊':'-1P','築防':'+1P','擴軍':'+2P','強徵':'-1L +3P',
  '預知':'揭示最近未知事件','重塑':'重隨機化已揭示事件',
};

const RES_LABELS = { L:'人力', P:'軍事', R:'聲望', T:'領土', W:'財富' };
const CAT_COLOR  = {
  opportunity:'var(--green)', disaster:'var(--red)',
  mixed:'var(--blue)', rare:'var(--rare)', story:'var(--story)',
  unknown:'var(--text-dim)',
};

let game;    // GameState instance
let logEl, cmdAreaEl, evListEl, outputTextEl, phaseInfoEl, continueBtnEl;
let resChips = {};

function initUI() {
  logEl        = document.getElementById('event-log');
  cmdAreaEl    = document.getElementById('command-buttons');
  evListEl     = document.getElementById('event-list');
  outputTextEl = document.getElementById('output-text');
  phaseInfoEl  = document.getElementById('phase-info');
  continueBtnEl= document.getElementById('continue-btn');

  // Resource chips
  for (const k of ['L','P','R','T','W']) {
    const chip = document.getElementById(`res-${k}`);
    resChips[k] = chip ? chip.querySelector('.res-value') : null;
  }

  document.getElementById('copy-btn').addEventListener('click', () => {
    navigator.clipboard.writeText(outputTextEl.textContent)
      .then(() => { document.getElementById('copy-btn').textContent = '已複製！'; setTimeout(() => { document.getElementById('copy-btn').textContent = '複製'; }, 1500); })
      .catch(() => {});
  });

  document.getElementById('restart-btn').addEventListener('click', () => {
    document.getElementById('gameover-overlay').classList.remove('visible');
    startGame();
  });

  buildCommandButtons();
  startGame();
}

function startGame() {
  game = new GameState();
  clearLog();
  addLogEntry('system', `── 遊戲開始，瓦爾王國第一回合 ──`);
  advanceToCommandPhase();
}

function buildCommandButtons() {
  cmdAreaEl.innerHTML = '';
  for (const grp of CMD_GROUPS) {
    const groupEl = document.createElement('div');
    groupEl.className = 'cmd-group';
    groupEl.innerHTML = `<div class="cmd-group-label">${grp.label}</div>`;
    const btnsEl = document.createElement('div');
    btnsEl.className = 'cmd-buttons';
    for (const cmd of grp.cmds) {
      const btn = document.createElement('button');
      btn.className = `cmd-btn ${grp.cls}`;
      btn.dataset.cmd = cmd;
      btn.innerHTML = `${cmd}<span class="cmd-cost">${CMD_HINT[cmd] || ''}</span>`;
      btn.addEventListener('click', () => onCommandClick(cmd));
      btnsEl.appendChild(btn);
    }
    groupEl.appendChild(btnsEl);
    cmdAreaEl.appendChild(groupEl);
  }
}

function updateCommandButtons() {
  const available = game.phase === 'command' ? new Set(game.getAvailableCommands()) : new Set();
  document.querySelectorAll('.cmd-btn').forEach(btn => {
    btn.disabled = !available.has(btn.dataset.cmd);
  });
}

function updateResources() {
  const r = game.resources;
  for (const k of ['L','P','R','T','W']) {
    const chip = document.getElementById(`res-${k}`);
    if (!chip) continue;
    chip.querySelector('.res-value').textContent = r[k];
    chip.classList.toggle('negative', r[k] < 0);
  }
}

function updateEventSidebar() {
  evListEl.innerHTML = '';
  const events = game.getFutureEventDisplay();
  if (events.length === 0) {
    evListEl.innerHTML = '<div style="color:var(--text-dim);font-size:12px;text-align:center;padding:16px;">（無預知事件）</div>';
    return;
  }
  for (const ev of events) {
    const card = document.createElement('div');
    const cat  = ev.revealed ? ev.category : 'unknown';
    card.className = `event-card ${cat}`;
    card.innerHTML = `
      <span class="ev-name">${ev.label}</span>
      <span class="ev-round">第 ${ev.round} 回合</span>`;
    evListEl.appendChild(card);
  }
}

function updateOutputText() {
  outputTextEl.textContent = game.buildOutputText();
}

function updatePhaseBar(msg, canContinue) {
  phaseInfoEl.textContent = msg;
  continueBtnEl.disabled = !canContinue;
}

function addLogEntry(type, html) {
  const entry = document.createElement('div');
  entry.className = `log-entry ${type}`;
  entry.innerHTML = html;
  logEl.appendChild(entry);
  logEl.scrollTop = logEl.scrollHeight;
}

function clearLog() {
  logEl.innerHTML = '';
}

function formatEffect(effect) {
  const parts = [];
  for (const k of ['L','P','R','T','W']) {
    const v = effect[k];
    if (v && v !== 0) {
      const cls = v > 0 ? 'eff-pos' : 'eff-neg';
      parts.push(`<span class="${cls}">${v > 0 ? '+' : ''}${v}${k}</span>`);
    }
  }
  if (effect.reveal) parts.push(`<span class="eff-pos">揭示${effect.reveal}個事件</span>`);
  return parts.length ? parts.join(' ') : '<span class="eff-neutral">無事發生</span>';
}

function logEventResults(results, trigger) {
  if (results.length === 0) return;
  const label = trigger === 'start' ? '開始事件' : '結束事件';
  for (const ev of results) {
    addLogEntry(ev.category,
      `<b>[${ev.name}]</b> ${label}：${formatEffect(ev.effect)}`);
  }
}

// ── Turn flow ──────────────────────────────────────────────

function advanceToCommandPhase() {
  updateResources();
  updateEventSidebar();
  game.startCommandPhase();
  updateCommandButtons();
  updateOutputText();
  document.getElementById('round-num').textContent = game.round;
  updatePhaseBar(`第 ${game.round} 回合 — 請選擇您的指令`, false);
  continueBtnEl.style.display = 'none';
}

function onCommandClick(cmd) {
  if (game.phase !== 'command') return;

  const result = game.issueCommand(cmd);
  if (!result.ok) {
    addLogEntry('system', `⚠️ ${result.msg}`);
    return;
  }

  addLogEntry('command', `<b>指令：${cmd}</b>　${CMD_HINT[cmd] || ''}`);
  updateResources();
  updateEventSidebar();
  updateCommandButtons();

  // Process start events immediately
  const startEvs = game.processStartEvents();
  logEventResults(startEvs, 'start');
  updateResources();
  updateEventSidebar();

  // Now waiting for player to click continue to process end events
  updateOutputText();
  updatePhaseBar(`指令 [${cmd}] 已下達。回合開始事件已結算。點擊「回合結束」繼續。`, true);
  continueBtnEl.textContent = '回合結束 →';
  continueBtnEl.style.display = '';
  continueBtnEl.onclick = onEndPhase;
}

function onEndPhase() {
  const endEvs = game.processEndEvents();
  logEventResults(endEvs, 'end');
  updateResources();
  updateEventSidebar();

  if (game.phase === 'gameover') {
    updateOutputText();
    addLogEntry('system', `<b>領土歸零，瓦爾王國滅亡！遊戲結束。存活了 ${game.round} 回合。</b>`);
    document.getElementById('gameover-overlay').classList.add('visible');
    document.getElementById('gameover-rounds').textContent = game.round;
    continueBtnEl.style.display = 'none';
    return;
  }

  addLogEntry('system', `── 第 ${game.round} 回合開始 ──`);
  advanceToCommandPhase();
}
