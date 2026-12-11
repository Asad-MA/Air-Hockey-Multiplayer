import { getSettings, updateSettings, onSettingsChange, DEFAULT_AUDIO } from '/game-core/utils/settings.js';
import { isDevMode, setDevMode, devModeLocked } from '/game-core/dev/devFlag.js';
import {
  EFFECTS, EFFECT_LEVELS, QUALITY_LEVELS, QUALITY_LABELS, presetEffects,
} from '/game-core/utils/fxQuality.js';

/**
 * Game settings card on the Settings page. It edits exactly the same settings object the game uses
 * (utils/settings.js, saved in localStorage), so changes apply to the next match immediately and to an open match
 * in another tab live. No data leaves the browser.
 */
const LEVEL_LABEL = { normal: 'Normal', high: 'High', veryhigh: 'Very high', ultra: 'Ultra' };

const el = (tag, props = {}, ...children) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2).toLowerCase(), v);
    else n.setAttribute(k, v);
  }
  for (const c of children) if (c) n.append(c);
  return n;
};

function render(root) {
  const st = getSettings();
  const body = root.querySelector('[data-gs-body]');
  body.replaceChildren();

  // ── presets ──
  const presets = el('div', { class: 'gs-presets', role: 'group', 'aria-label': 'Effects preset' });
  for (const q of QUALITY_LEVELS) {
    presets.append(el('button', {
      type: 'button', class: `gs-btn${st.preset === q ? ' is-on' : ''}`, 'aria-pressed': String(st.preset === q), text: QUALITY_LABELS[q],
      onclick: () => updateSettings({ preset: q }),
    }));
  }
  body.append(el('div', { class: 'gs-block' },
    el('h4', { class: 'gs-title' }, el('span', { text: 'Visual effects preset' }), st.preset === 'custom' ? el('span', { class: 'gs-custom', text: 'CUSTOM MIX' }) : null),
    presets));

  // ── each effect ──
  const list = el('div', { class: 'gs-block' }, el('h4', { class: 'gs-title', text: 'Each effect' }));
  for (const e of EFFECTS) {
    const cur = st.effects[e.id];
    const levels = el('div', { class: 'gs-levels', role: 'group', 'aria-label': `${e.label} level` });
    for (const lvl of EFFECT_LEVELS) {
      const selected = cur.on && cur.level === lvl;
      levels.append(el('button', {
        type: 'button', class: `gs-btn${selected ? ' is-on' : ''}${cur.on ? '' : ' is-dim'}`, 'aria-pressed': String(selected), text: LEVEL_LABEL[lvl],
        onclick: () => updateSettings({ effects: { [e.id]: { on: true, level: lvl } } }),
      }));
    }
    list.append(el('div', { class: `gs-row${cur.on ? '' : ' is-off'}` },
      el('div', {}, el('span', { class: 'gs-name', text: e.label }), el('span', { class: 'gs-desc', text: e.desc })),
      el('button', {
        type: 'button', class: `gs-btn${cur.on ? ' is-toggle-on' : ''}`, 'aria-pressed': String(cur.on), 'aria-label': `${e.label}: ${cur.on ? 'on' : 'off'}`, text: cur.on ? 'ON' : 'OFF',
        onclick: () => updateSettings({ effects: { [e.id]: { on: !cur.on } } }),
      }),
      levels));
  }
  body.append(list);

  // ── audio ──
  const slider = (key, label) => {
    const out = el('output', { text: `${Math.round(st[key] * 100)}%` });
    const input = el('input', { type: 'range', min: '0', max: '100', step: '1', value: String(Math.round(st[key] * 100)), id: `gs-${key}`, 'aria-label': label });
    input.addEventListener('input', () => { out.textContent = `${input.value}%`; updateSettings({ [key]: Number(input.value) / 100 }); });
    return el('div', { class: 'gs-slider' }, el('label', { for: `gs-${key}`, text: label }), input, out);
  };
  body.append(el('div', { class: 'gs-block' },
    el('h4', { class: 'gs-title', text: 'Audio' }),
    slider('music', 'Music'),
    slider('sfx', 'Sound effects'),
    el('button', {
      type: 'button', class: `gs-btn${st.muted ? ' is-muted' : ''}`, 'aria-pressed': String(st.muted), text: st.muted ? 'SOUND: MUTED' : 'SOUND: ON',
      onclick: () => updateSettings({ muted: !st.muted }),
    })));

  // ── developer mode (only visible once it was switched on with ?dev=1; a deployment can lock it off) ──
  if (!devModeLocked() && isDevMode()) {
    body.append(el('div', { class: 'gs-block' },
      el('h4', { class: 'gs-title' }, el('span', { text: 'Developer mode' }), el('span', { class: 'gs-custom', text: 'ON' })),
      el('p', { class: 'gs-desc', text: 'A Network lab panel floats over matches on this device: simulate ping, jitter, packet loss and lag spikes, see live prediction stats and draw hitboxes. Other players are not affected.' }),
      el('button', {
        type: 'button', class: 'gs-btn', text: 'TURN OFF DEVELOPER MODE',
        onclick: () => {
          setDevMode(false);
          const u = new URL(window.location.href); u.searchParams.delete('dev');   // or ?dev=1 would switch it straight back on
          window.history.replaceState(null, '', u);
          render(root);
        },
      })));
  }

  // ── footer ──
  body.append(el('div', { class: 'gs-foot' },
    el('span', { class: 'gs-saved', text: 'Saved automatically on this device.' }),
    el('button', { type: 'button', class: 'gs-btn', text: 'RESET TO DEFAULT', onclick: () => updateSettings({ preset: 'high', ...DEFAULT_AUDIO }) })));
}

function init() {
  const root = document.querySelector('[data-game-settings]');
  if (!root) return;
  let keep = null;
  const draw = (focusKey) => { render(root); if (focusKey) { const t = root.querySelector(focusKey); if (t) t.focus(); } };
  draw();
  onSettingsChange((s, changed) => {
    // while dragging a slider the slider itself is the source of truth: do not rebuild it under the pointer
    if (changed.every((k) => k === 'music' || k === 'sfx') && root.contains(document.activeElement) && document.activeElement.type === 'range') return;
    const active = document.activeElement && root.contains(document.activeElement) ? document.activeElement : null;
    const label = active && (active.getAttribute('aria-label') || active.id);
    draw();
    if (label) { const t = [...root.querySelectorAll('button,input')].find((n) => (n.getAttribute('aria-label') || n.id) === label); if (t) t.focus(); }
  });
  void keep;
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
