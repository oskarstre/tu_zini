// Game view: draw a card, reveal hints one by one, then the answer.
// Every drawn card is flagged as seen on the server and never drawn again.

const CURRENT_KEY = 'tz.current';
const SELECTED_KEY = 'tz.selected';

const state = {
  categories: [],
  selected: new Set(JSON.parse(localStorage.getItem(SELECTED_KEY) || '[]')),
  card: null,
  step: 0,          // 0 = question only, 1..n = hints shown, n+1 = answer shown
  exhausted: false,
  busy: false,
  fresh: false,     // card was just drawn (animate in)
  just: null,       // index of the part that was just revealed (animate + scroll to it)
  loaded: false,
};

// The current card is already marked as seen on the server, so keep it across
// reloads (e.g. an accidental pull-to-refresh on a phone) instead of losing it.
try {
  const saved = JSON.parse(localStorage.getItem(CURRENT_KEY) || 'null');
  if (saved?.card) Object.assign(state, { card: saved.card, step: saved.step || 0 });
} catch { /* ignore */ }

const lastStep = () => (state.card ? state.card.hints.length + 1 : 0);
const buzz = (ms) => navigator.vibrate?.(ms);

function persist() {
  if (state.card) localStorage.setItem(CURRENT_KEY, JSON.stringify({ card: state.card, step: state.step }));
  else localStorage.removeItem(CURRENT_KEY);
}

function saveSelection() {
  localStorage.setItem(SELECTED_KEY, JSON.stringify([...state.selected]));
}

function pool() {
  return state.selected.size ? state.categories.filter((c) => state.selected.has(c.id)) : state.categories;
}

async function loadCategories() {
  state.categories = (await api('/api/categories')).sort((a, b) => a.name.localeCompare(b.name, 'lv'));
  state.loaded = true;
  const known = new Set(state.categories.map((c) => c.id));
  for (const id of [...state.selected]) if (!known.has(id)) state.selected.delete(id);
  saveSelection();
  renderHeader();
  if ($('#cat-sheet').open) renderSheet();
}

// --------------------------------------------------------------- header

function renderHeader() {
  const chosen = pool();
  const left = chosen.reduce((sum, c) => sum + c.remaining, 0);
  let label = 'Visas';
  if (state.selected.size === 1) label = chosen[0]?.name || label;
  else if (state.selected.size > 1) label = `Izvēlētas: ${state.selected.size}`;
  $('#cat-btn').replaceChildren(
    el('span', { class: 'dots' }, chosen.slice(0, 4).map((c) => el('span', { class: 'dot', style: `--c:${c.color}` }))),
    el('span', { class: 'label-text' }, label),
    el('span', { class: 'pill-count', title: 'Kārtis kavā' }, String(left)),
    icon('down'));
}

// ------------------------------------------------------- category sheet

function renderSheet() {
  // An empty selection means "all categories", so everything shows as ticked.
  const isOn = (id) => state.selected.size === 0 || state.selected.has(id);
  const toggle = (id) => {
    const all = state.categories.map((c) => c.id);
    const next = new Set(state.selected.size ? state.selected : all);
    next.has(id) ? next.delete(id) : next.add(id);
    if (next.size === 0) {
      toast('Jāizvēlas vismaz viena kategorija');
      return;
    }
    state.selected = next.size === all.length ? new Set() : next;
    onSelectionChange();
  };
  const rows = state.categories.map((c) => el('button', {
    class: 'cat-row' + (isOn(c.id) ? ' on' : '') + (c.remaining ? '' : ' empty'),
    style: `--c:${c.color}`,
    onclick: () => toggle(c.id),
  },
  el('span', { class: 'dot' }),
  el('span', { class: 'name' }, c.name),
  el('span', { class: 'count' }, `${c.remaining}/${c.total}`),
  el('span', { class: 'check' }, icon('check'))));

  $('#cat-list').replaceChildren(...(rows.length ? rows
    : [el('p', { class: 'muted' }, 'Vēl nav nevienas kategorijas.')]));
  $('#cat-all').disabled = state.selected.size === 0;
}

function onSelectionChange() {
  saveSelection();
  state.exhausted = false;
  renderHeader();
  renderSheet();
  render();
}

function openSheet() {
  renderSheet();
  $('#cat-sheet').showModal();
}

$('#cat-btn').addEventListener('click', openSheet);
$('#cat-done').addEventListener('click', () => $('#cat-sheet').close());
$('#cat-all').addEventListener('click', () => { state.selected.clear(); onSelectionChange(); });
closeOnBackdrop($('#cat-sheet'));

// ---------------------------------------------------------------- stage

function content(text, image) {
  return el('div', { class: 'content' },
    image ? el('img', { src: image, alt: '', onclick: (e) => { e.stopPropagation(); openLightbox(image); } }) : null,
    text ? el('p', {}, text) : null);
}

function intro() {
  if (!state.loaded) return el('div', { class: 'intro' });
  const total = state.categories.reduce((s, c) => s + c.total, 0);
  const left = pool().reduce((s, c) => s + c.remaining, 0);
  if (state.exhausted || (total && !left)) {
    return el('div', { class: 'intro' },
      el('div', { class: 'logo done' }, '✓'),
      el('h2', {}, 'Kava ir tukša'),
      el('p', {}, 'Visas izvēlēto kategoriju kārtis jau ir izspēlētas. Izvēlies citas kategorijas vai pievieno jaunas kārtis.'),
      el('button', { class: 'btn', onclick: openSheet }, 'Mainīt kategorijas'));
  }
  if (!total) {
    return el('div', { class: 'intro' },
      el('div', { class: 'logo' }, '?'),
      el('h2', {}, 'Vēl nav nevienas kārts'),
      el('p', {}, 'Pievieno kārtis administrēšanas sadaļā — pa vienai vai ar CSV importu.'),
      el('a', { class: 'btn', href: '/admin' }, 'Uz administrēšanu'));
  }
  return el('div', { class: 'intro' },
    el('div', { class: 'logo' }, '?'),
    el('h2', {}, 'Tu zini?'),
    el('p', {}, `Kavā ir ${left} ${left % 10 === 1 && left % 100 !== 11 ? 'kārts' : 'kārtis'}. Velc kārti, atklāj mājienus pa vienam un tad atbildi.`));
}

function render() {
  const stage = $('#stage');
  const c = state.card;

  if (!c) {
    stage.replaceChildren(intro());
  } else {
    const n = c.hints.length;
    const hints = c.hints.map((h, i) => {
      if (i < state.step) {
        return el('li', { class: 'hint revealed' + (state.just === i + 1 ? ' just' : '') },
          el('div', { class: 'label' }, `${i + 1}. mājiens`),
          content(h.text, h.image));
      }
      const next = i === state.step;
      return el('li', {}, el('button', {
        class: 'hint locked' + (next ? ' next' : ''), disabled: !next, onclick: advance,
      }, next ? null : icon('lock'), next ? `Atklāt ${i + 1}. mājienu` : `${i + 1}. mājiens`));
    });

    const answerShown = state.step > n;
    const answer = answerShown
      ? el('section', { class: 'answer revealed' + (state.just === n + 1 ? ' just' : '') },
        el('div', { class: 'label' }, 'Atbilde'), content(c.answer, c.answer_image))
      : el('button', {
        class: 'answer locked' + (state.step === n ? ' next' : ''), disabled: state.step !== n, onclick: advance,
      }, state.step === n ? null : icon('lock'), state.step === n ? 'Atklāt atbildi' : 'Atbilde');

    const dots = Array.from({ length: n + 1 }, (_, i) => el('i', {
      class: (i < state.step ? 'on' : '') + (i === n ? ' ans' : ''),
    }));

    stage.replaceChildren(el('article', { class: 'card' + (state.fresh ? ' enter' : ''), style: `--c:${c.category_color}` },
      el('div', { class: 'card-head' }, el('span', { class: 'badge' }, c.category), el('div', { class: 'progress' }, dots)),
      el('section', { class: 'question' }, content(c.question, c.question_image)),
      n ? el('ol', { class: 'hints', style: `--n:${n}` }, hints) : null,
      answer));

    if (state.fresh) stage.scrollTop = 0;
    const just = stage.querySelector('.just');
    if (just) requestAnimationFrame(() => just.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
  }
  state.fresh = false;
  state.just = null;
  renderControls();
}

function renderControls() {
  const c = state.card;
  const step = $('#step');
  if (!c && state.exhausted) step.textContent = 'Mainīt kategorijas';
  else if (!c || state.step >= lastStep()) step.textContent = c ? 'Nākamā kārts' : 'Vilkt kārti';
  else if (state.step < c.hints.length) step.textContent = `Atklāt ${state.step + 1}. mājienu`;
  else step.textContent = 'Atklāt atbildi';
  step.disabled = state.busy;
  $('#back').disabled = !c || state.step === 0;
  $('#new').disabled = state.busy || !c;
}

// --------------------------------------------------------------- actions

async function draw() {
  if (state.busy) return;
  state.busy = true;
  renderControls();
  try {
    const res = await api('/api/game/next', { method: 'POST', body: { category_ids: [...state.selected] } });
    state.card = res.card;
    state.step = 0;
    state.exhausted = !res.card;
    state.fresh = true;
    if (res.card) buzz(15);
    persist();
    await loadCategories();
  } catch (e) {
    toast(`Neizdevās izvilkt kārti: ${e.message}`, 'error');
  } finally {
    state.busy = false;
    render();
  }
}

function advance() {
  if (state.busy) return;
  if (!state.card && state.exhausted) return openSheet();
  if (!state.card || state.step >= lastStep()) return draw();
  state.step += 1;
  state.just = state.step;
  buzz(8);
  persist();
  render();
}

function back() {
  if (state.card && state.step > 0) {
    state.step -= 1;
    persist();
    render();
  }
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.();
}

$('#step').addEventListener('click', (e) => { e.currentTarget.blur(); advance(); });
$('#back').addEventListener('click', (e) => { e.currentTarget.blur(); back(); });
$('#new').addEventListener('click', (e) => { e.currentTarget.blur(); draw(); });
$('#fullscreen').addEventListener('click', (e) => { e.currentTarget.blur(); toggleFullscreen(); });

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
  const actions = {
    ' ': advance, Enter: advance, ArrowRight: advance,
    ArrowLeft: back, Backspace: back,
    n: draw, N: draw,
    f: toggleFullscreen, F: toggleFullscreen,
  };
  const action = actions[e.key];
  if (action) {
    e.preventDefault();
    action();
  }
});

render();
loadCategories().then(render).catch((e) => toast(`Neizdevās ielādēt: ${e.message}`, 'error'));
