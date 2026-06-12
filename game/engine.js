// ============================================================
// engine.js  —  Game state + event evaluation logic
// ============================================================

const INITIAL_RESOURCES = { L: 5, P: 5, R: 5, T: 5, W: 5 };
const FORESIGHT_DISTANCE = 5; // new events appear N rounds in the future

// ---- helpers ----
function mergeEffect(base, delta) {
  for (const k in delta) {
    base[k] = (base[k] || 0) + delta[k];
  }
}

function cloneRes(res) {
  return { ...res };
}

// Returns all commands used in rounds [round+from .. round+to]
function getCmdsInRange(history, eventRound, from, to) {
  return history.filter(h => {
    const rel = h.round - eventRound;
    return rel >= from && rel <= to;
  });
}

// Evaluate a single event definition against the command history
// Returns { effect: {L,P,R,T,W,reveal?}, condLabel: string }
function evaluateEvent(evDef, history, eventRound, isRevealed) {
  const conds  = evDef.conds;
  const mains  = conds.filter(c => c.kind === 'm' || c.kind === 'r' || c.kind === 'u');
  const extras = conds.filter(c => c.kind === 'a' || c.kind === 'ar');
  const elseC  = conds.find(c => c.kind === 'e');

  // --- find best main condition ---
  // Priority: r > most-recent cmd > u
  let matched    = null;
  let matchedAt  = -Infinity; // most recent matching round
  let matchedOrd = Infinity;  // text order for tie-breaking

  // Check "revealed" main condition first (highest priority)
  for (let i = 0; i < mains.length; i++) {
    const c = mains[i];
    if (c.kind !== 'r') continue;
    if (isRevealed) { matched = c; matchedAt = Infinity; matchedOrd = i; break; }
  }

  if (!matched) {
    // Check command conditions
    for (let i = 0; i < mains.length; i++) {
      const c = mains[i];
      if (c.kind !== 'm') continue;

      const rangeCmds = getCmdsInRange(history, eventRound, c.from, c.to);

      // orRevealed: treat event-being-revealed as if current round used a matching cmd
      let orRevMatch = c.orRevealed && isRevealed;

      const hits = rangeCmds.filter(h => c.cmds.includes(h.command));

      // Handle 'absent' requirement
      if (c.absent) {
        const absCmds = expandCmds(c.absent);
        if (rangeCmds.some(h => absCmds.includes(h.command))) continue;
      }

      const condMet = hits.length > 0 || orRevMatch;
      if (!condMet) continue;

      // most-recent round of a matching command
      const recent = orRevMatch
        ? (hits.length > 0 ? Math.max(eventRound, Math.max(...hits.map(h => h.round))) : eventRound)
        : Math.max(...hits.map(h => h.round));

      if (recent > matchedAt || (recent === matchedAt && i < matchedOrd)) {
        matchedAt  = recent;
        matchedOrd = i;
        matched    = c;
      }
    }
  }

  // "unrevealed" main condition (lowest priority among mains)
  if (!matched) {
    const uc = mains.find(c => c.kind === 'u');
    if (uc && !isRevealed) matched = uc;
  }

  let effect = {};
  if (matched) {
    mergeEffect(effect, matched.effect);

    // Apply additional conditions
    for (const ac of extras) {
      if (ac.kind === 'ar') {
        if (isRevealed) mergeEffect(effect, ac.effect);
      } else {
        const rangeCmds = getCmdsInRange(history, eventRound, ac.from, ac.to);
        if (rangeCmds.some(h => ac.cmds.includes(h.command))) {
          mergeEffect(effect, ac.effect);
        }
      }
    }
  } else if (elseC) {
    mergeEffect(effect, elseC.effect);
  }

  return effect;
}

// ============================================================
// GameState class
// ============================================================
class GameState {
  constructor() {
    this.round = 1;
    this.phase = 'start'; // 'start' | 'command' | 'end' | 'gameover'
    this.resources = cloneRes(INITIAL_RESOURCES);
    this.commandHistory = []; // [{round, command}]
    // Future events queue: {id, round, category, evDef, revealed, resolved}
    this.futureEvents = [];
    this.resolvedEvents = []; // past resolved events (for log)
    this.usedRareIds = new Set();
    this.usedStoryIds = new Set();
    this.storyQueue = [...ALL_STORY]; // story events in order
    this.log = []; // text log entries
    this.lastStartEvents = []; // for display
    this.lastEndEvents = [];
    this.currentCommand = null;

    // Seed initial events
    this._addNamedEvent('新王登基', 1);
    this._addNamedEvent('豐收', 3);
    this._addRandomEvent(4);
    this._addRandomEvent(4);
  }

  // ---- event factory ----
  _addNamedEvent(name, round) {
    const evDef = ALL_EVENTS_BY_ID[name];
    if (!evDef) return;
    this.futureEvents.push({
      id: evDef.id,
      round,
      category: evDef.category,
      evDef,
      revealed: true,  // initial named events are visible to the king
      resolved: false,
    });
  }

  _addRandomEvent(round) {
    // Roll category
    const roll = Math.random();
    let pool;
    if (roll < 1/3) pool = ALL_OPPORTUNITY;
    else if (roll < 2/3) pool = ALL_DISASTER;
    else pool = ALL_MIXED;
    const evDef = pool[Math.floor(Math.random() * pool.length)];
    this.futureEvents.push({
      id: evDef.id,
      round,
      category: evDef.category,
      evDef,
      revealed: false,
      resolved: false,
    });
  }

  _addRareEvent(round) {
    const available = ALL_RARE.filter(ev => !this.usedRareIds.has(ev.id));
    if (available.length === 0) { this._addRandomEvent(round); return; }
    const evDef = available[Math.floor(Math.random() * available.length)];
    this.usedRareIds.add(evDef.id);
    this.futureEvents.push({
      id: evDef.id, round, category: 'rare', evDef, revealed: false, resolved: false,
    });
  }

  _addStoryEvent(round) {
    const next = this.storyQueue.find(ev => !this.usedStoryIds.has(ev.id));
    if (!next) { this._addRandomEvent(round); return; }
    this.usedStoryIds.add(next.id);
    this.futureEvents.push({
      id: next.id, round, category: 'story', evDef: next, revealed: true, resolved: false,
    });
  }

  // ---- turn end: generate new events ----
  _generateNewEvents() {
    const targetRound = this.round + FORESIGHT_DISTANCE;
    const roll = Math.random();
    let weights = [0.25, 0.55, 0.65, 0.75, 0.85, 1.00];
    // 25% nothing, 30% 1×?, 10% 2×?, 10% 3×?, 10% 1×?+1×!, 15% 1×∆
    if (roll < 0.25) {
      // nothing
    } else if (roll < 0.55) {
      this._addRandomEvent(targetRound);
    } else if (roll < 0.65) {
      this._addRandomEvent(targetRound);
      this._addRandomEvent(targetRound);
    } else if (roll < 0.75) {
      this._addRandomEvent(targetRound);
      this._addRandomEvent(targetRound);
      this._addRandomEvent(targetRound);
    } else if (roll < 0.85) {
      this._addRandomEvent(targetRound);
      this._addRareEvent(targetRound);
    } else {
      this._addStoryEvent(targetRound);
    }
  }

  // ---- resolve events for a given trigger at the current round ----
  _resolveEvents(trigger) {
    const toResolve = this.futureEvents.filter(
      ev => !ev.resolved && ev.round === this.round && ev.evDef.trigger === trigger
    );
    const results = [];
    for (const ev of toResolve) {
      ev.resolved = true;
      const effect = evaluateEvent(ev.evDef, this.commandHistory, this.round, ev.revealed);
      this._applyEffect(effect);
      results.push({ name: ev.id, category: ev.category, effect: { ...effect } });
      this.resolvedEvents.push({ round: this.round, trigger, ...results[results.length - 1] });
    }
    return results;
  }

  _applyEffect(effect) {
    for (const k of ['L', 'P', 'R', 'T', 'W']) {
      if (effect[k]) this.resources[k] += effect[k];
    }
    // Handle reveal
    if (effect.reveal) {
      let count = effect.reveal;
      for (const ev of this.futureEvents) {
        if (count <= 0) break;
        if (!ev.resolved && !ev.revealed) {
          ev.revealed = true;
          count--;
        }
      }
    }
  }

  // ---- ACTIONS ----

  issueCommand(cmd) {
    if (this.phase !== 'command') return { ok: false, msg: '不在指令選擇階段' };
    if (!this._canUseCommand(cmd)) return { ok: false, msg: '條件不足，無法使用此指令' };

    const cmdDef = ALL_COMMANDS[cmd];
    if (!cmdDef) return { ok: false, msg: '未知指令' };

    this.currentCommand = cmd;

    // Apply immediate consume/gain
    const consume = cmdDef.consume;
    const gain    = cmdDef.gain;
    for (const k in consume) this.resources[k] -= consume[k];
    for (const k in gain)    this.resources[k] += gain[k];

    // Handle special commands
    if (cmd === '預知') {
      this._doPrediction();
    } else if (cmd === '重塑') {
      this._doReshape();
    }

    // Record in history
    this.commandHistory.push({ round: this.round, command: cmd });

    // 預知 costs extra if any resource < 0
    if (cmd === '預知') {
      const neg = ['R','W','L','P'].filter(k => this.resources[k] < 0);
      if (neg.length > 0) {
        const k = neg[Math.floor(Math.random() * neg.length)];
        this.resources[k] -= 1;
      }
    }

    this.phase = 'resolving_start';
    return { ok: true };
  }

  _canUseCommand(cmd) {
    const res = this.resources;
    if (['工程','行政','奴隸','徭役'].includes(cmd) && res.L < 0) return false;
    if (['戍邊','築防','擴軍','強徵'].includes(cmd) && res.P < 0) return false;
    if (['許諾','外交','慶典','分封'].includes(cmd) && res.R < 0) return false;
    if (['撥款','貿易','稅金','密謀'].includes(cmd) && res.W < 0) return false;
    // Cannot use 重塑 if no revealed non-[!] non-current-round-revealed event
    if (cmd === '重塑') {
      const eligible = this.futureEvents.filter(
        ev => !ev.resolved && ev.revealed && ev.category !== 'rare' && ev.round !== this.round
      );
      if (eligible.length === 0) return false;
    }
    return true;
  }

  _doPrediction() {
    // Reveal the next unknown (nearest round first) unrevealed event
    const sorted = this.futureEvents
      .filter(ev => !ev.resolved && !ev.revealed)
      .sort((a, b) => a.round - b.round);
    if (sorted.length > 0) sorted[0].revealed = true;
  }

  _doReshape() {
    // Find the most recent non-[!] non-current-round revealed event and re-randomise it
    const eligible = this.futureEvents
      .filter(ev => !ev.resolved && ev.revealed && ev.category !== 'rare' && ev.round !== this.round)
      .sort((a, b) => b.round - a.round);
    if (eligible.length === 0) return;
    const ev = eligible[0];
    // Re-roll it as a new random event of same type pool
    let pool;
    if (ev.category === 'opportunity') pool = ALL_OPPORTUNITY;
    else if (ev.category === 'disaster') pool = ALL_DISASTER;
    else pool = ALL_MIXED;
    const roll = Math.random();
    if (ev.category !== 'story') {
      pool = roll < 1/3 ? ALL_OPPORTUNITY : roll < 2/3 ? ALL_DISASTER : ALL_MIXED;
    }
    const newDef = pool[Math.floor(Math.random() * pool.length)];
    ev.id       = newDef.id;
    ev.category = newDef.category;
    ev.evDef    = newDef;
    ev.revealed = false; // reset to unknown after reshaping
    this.log.push(`[重塑] 一個未來事件已被重置並隨機化。`);
    // If any resource was negative, +1 to that resource
    for (const k of ['L','P','R','T','W']) {
      if (this.resources[k] < 0) { this.resources[k] += 1; break; }
    }
  }

  // Called after issueCommand to process start-of-round events, then advance to end
  processStartEvents() {
    const results = this._resolveEvents('start');
    this.lastStartEvents = results;
    this.phase = 'end';
    return results;
  }

  // Called to process end-of-round events, generate new events, then advance round
  processEndEvents() {
    const results = this._resolveEvents('end');
    this.lastEndEvents = results;
    this._generateNewEvents();
    this._checkGameOver();
    if (this.phase !== 'gameover') {
      this.round++;
      this.phase = 'start';
      this.currentCommand = null;
    }
    return results;
  }

  startCommandPhase() {
    // Called at beginning of each round (after displaying start info)
    this.phase = 'command';
  }

  _checkGameOver() {
    if (this.resources.T <= 0) {
      this.phase = 'gameover';
      this.log.push('領土歸零，王國滅亡！');
    }
  }

  // ---- queries ----

  getFutureEventDisplay() {
    return this.futureEvents
      .filter(ev => !ev.resolved)
      .sort((a, b) => a.round - b.round)
      .map(ev => ({
        round: ev.round,
        label: ev.revealed ? `[${ev.id}]` : (ev.category === 'rare' ? '[！]' : ev.category === 'story' ? '[∆]' : '[？]'),
        revealed: ev.revealed,
        category: ev.category,
      }));
  }

  getStatusString() {
    const r = this.resources;
    return `${r.L}L  ${r.P}P  ${r.R}R  ${r.T}T  ${r.W}W`;
  }

  getAvailableCommands() {
    return Object.keys(ALL_COMMANDS).filter(cmd => this._canUseCommand(cmd));
  }

  formatEffect(effect) {
    const parts = [];
    for (const k of ['L','P','R','T','W']) {
      if (effect[k] && effect[k] !== 0)
        parts.push(`${effect[k] > 0 ? '+' : ''}${effect[k]}${k}`);
    }
    if (effect.reveal) parts.push(`揭示${effect.reveal}個事件`);
    return parts.length ? parts.join(' ') : '無事發生';
  }

  buildOutputText() {
    const evDisplay = this.getFutureEventDisplay();
    const evList = evDisplay.length
      ? evDisplay.map(e => `${e.label}（第${e.round}回合）`).join('，')
      : '（無）';

    const r = this.resources;
    return [
      `上回合結束事件：${this.lastEndEvents.map(e => `[${e.name}] ${this.formatEffect(e.effect)}`).join(' / ') || '（無）'}`,
      `本回合開始事件：${this.lastStartEvents.map(e => `[${e.name}] ${this.formatEffect(e.effect)}`).join(' / ') || '（無）'}`,
      `當前回合：${this.round}`,
      `當前王座狀態：${r.L}L${r.P}P${r.R}R${r.T}T${r.W}W`,
      `請選擇您的指令`,
      `已知的事件：${evList}`,
    ].join('\n');
  }
}
