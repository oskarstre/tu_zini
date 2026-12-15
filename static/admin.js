// Admin view: card list + editor, categories, CSV import and image upload.

const admin = { categories: [], page: 1, seen: '', editing: null, snapshot: '' };
const TABS = ['cards', 'categories', 'import'];

// ------------------------------------------------------------------ tabs

function showTab(name) {
  for (const b of document.querySelectorAll('.tabs button')) {
    b.classList.toggle('on', b.dataset.tab === name);
    b.setAttribute('aria-selected', b.dataset.tab === name);
  }
  for (const s of document.querySelectorAll('.tab')) s.hidden = s.id !== `tab-${name}`;
  $('#fab').hidden = name !== 'cards';
  history.replaceState(null, '', `#${name}`);
  window.scrollTo(0, 0);
}
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

// ----------------------------------------------------------- categories

async function loadCategories() {
  admin.categories = (await api('/api/categories')).sort((a, b) => a.name.localeCompare(b.name, 'lv'));

  const filter = $('#cat-filter');
  const current = filter.value;
  filter.replaceChildren(el('option', { value: '' }, 'Visas kategorijas'),
    ...admin.categories.map((c) => el('option', { value: c.id }, `${c.name} (${c.total})`)));
  filter.value = admin.categories.some((c) => String(c.id) === current) ? current : '';

  $('#cat-options').replaceChildren(...admin.categories.map((c) => el('option', { value: c.name })));

  $('#categories').replaceChildren(...(admin.categories.length
    ? admin.categories.map(categoryItem)
    : [el('li', { class: 'empty-state' }, 'Vēl nav nevienas kategorijas.')]));
}

function categoryItem(c) {
  const seen = c.total - c.remaining;
  const name = el('input', { class: 'cat-name', value: c.name, 'aria-label': 'Nosaukums', enterkeyhint: 'done' });
  const color = el('input', { type: 'color', class: 'swatch', value: c.color, 'aria-label': 'Krāsa' });

  const save = async () => {
    const newName = name.value.trim();
    if (newName === c.name && color.value === c.color) return;
    try {
      await api(`/api/categories/${c.id}`, { method: 'PUT', body: { name: newName, color: color.value } });
      toast('Saglabāts', 'ok');
      await refreshAll();
    } catch (e) {
      toast(e.message, 'error');
      name.value = c.name;
      color.value = c.color;
    }
  };
  name.addEventListener('change', save);
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
  color.addEventListener('change', save);

  return el('li', { class: 'item cat-item' + (seen ? ' has-actions' : '') },
    color,
    el('div', { class: 'cat-main' },
      name,
      el('div', { class: 'muted small' }, `Kārtis: ${c.total} · kavā: ${c.remaining} · redzētas: ${seen}`)),
    el('div', { class: 'cat-actions' },
      seen ? el('button', {
        class: 'btn small',
        onclick: async () => {
          const ok = await confirmDialog(`Atgriezt kavā ${seen} redzētās kategorijas “${c.name}” kārtis? Tās atkal varēs izvilkt spēlē.`, { ok: 'Atgriezt' });
          if (!ok) return;
          await guard(async () => {
            await api('/api/admin/unsee', { method: 'POST', body: { category_ids: [c.id] } });
            toast('Kārtis atgrieztas kavā', 'ok');
            await refreshAll();
          });
        },
      }, 'Atgriezt kavā') : null,
      c.total > 0 ? null : el('button', {
        class: 'icon-btn danger',
        title: 'Dzēst kategoriju',
        'aria-label': 'Dzēst kategoriju',
        onclick: async () => {
          if (!(await confirmDialog(`Dzēst kategoriju “${c.name}”?`, { ok: 'Dzēst', danger: true }))) return;
          await guard(async () => {
            await api(`/api/categories/${c.id}`, { method: 'DELETE' });
            toast('Kategorija dzēsta', 'ok');
            await refreshAll();
          });
        },
      }, icon('trash'))));
}

// ---------------------------------------------------------------- cards

async function loadCards({ append = false } = {}) {
  if (!append) admin.page = 1;
  const params = new URLSearchParams({ page: admin.page });
  const q = $('#search').value.trim();
  if (q) params.set('q', q);
  if ($('#cat-filter').value) params.set('category_id', $('#cat-filter').value);
  if (admin.seen) params.set('seen', admin.seen);
  const r = await api(`/api/cards?${params}`);

  const items = r.cards.map(cardItem);
  if (append) $('#cards').append(...items);
  else if (items.length) $('#cards').replaceChildren(...items);
  else {
    const filtered = q || $('#cat-filter').value || admin.seen;
    $('#cards').replaceChildren(el('li', { class: 'empty-state' }, filtered
      ? 'Nekas netika atrasts.'
      : 'Vēl nav nevienas kārts. Pievieno pirmo ar “+” vai importē CSV failu.'));
  }
  $('#cards-count').textContent = r.total ? `Atrastas kārtis: ${r.total}` : '';
  $('#more').hidden = r.page * r.page_size >= r.total;
}

function cardItem(c) {
  return el('li', {}, el('button', {
    class: 'item card-item', style: `--c:${c.category_color}`, onclick: () => openEditor(c),
  },
  el('div', { class: 'item-text' },
    el('div', { class: 'item-top' },
      el('span', { class: 'cat' }, el('span', { class: 'dot' }), c.category),
      el('span', { class: `status ${c.seen_at ? 'seen' : 'fresh'}` }, c.seen_at ? 'Redzēta' : 'Kavā')),
    el('div', { class: 'item-title' }, c.question || '🖼 Attēls'),
    el('div', { class: 'item-sub' }, el('b', {}, c.answer || '🖼 attēls'), ` · mājieni: ${c.hints.length}`)),
  c.question_image ? el('img', { class: 'thumb', src: c.question_image, alt: '', loading: 'lazy' }) : null));
}

let searchTimer;
$('#search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => guard(loadCards), 250);
});
$('#cat-filter').addEventListener('change', () => guard(loadCards));
$('#seen-filter').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  admin.seen = b.dataset.v;
  for (const x of $('#seen-filter').children) x.classList.toggle('on', x === b);
  guard(loadCards);
});
$('#more').addEventListener('click', () => { admin.page += 1; guard(() => loadCards({ append: true })); });

// --------------------------------------------------------------- import

function dropZone(label, input, handler) {
  input.addEventListener('change', () => {
    if (input.files.length) handler([...input.files]);
    input.value = '';
  });
  label.addEventListener('dragover', (e) => { e.preventDefault(); label.classList.add('over'); });
  label.addEventListener('dragleave', () => label.classList.remove('over'));
  label.addEventListener('drop', (e) => {
    e.preventDefault();
    label.classList.remove('over');
    if (e.dataTransfer.files.length) handler([...e.dataTransfer.files]);
  });
}

dropZone($('#csv-drop'), $('#csv-file'), async ([file]) => {
  const out = $('#import-result');
  out.replaceChildren(el('div', { class: 'result' }, `Importē “${file.name}”…`));
  const fd = new FormData();
  fd.append('file', file);
  try {
    const r = await api('/api/import', { method: 'POST', body: fd });
    out.replaceChildren(el('div', { class: 'result ok' },
      el('strong', {}, 'Imports izdevās'),
      el('span', {}, `Izveidotas: ${r.created} · atjauninātas: ${r.updated} · izlaisti dublikāti: ${r.skipped}`)));
    toast('Imports pabeigts', 'ok');
    await refreshAll();
  } catch (err) {
    const rows = err.data?.errors || [];
    out.replaceChildren(el('div', { class: 'result error' },
      el('strong', {}, rows.length ? `Nekas netika importēts — kļūdainas rindas: ${rows.length}` : 'Imports neizdevās'),
      rows.length
        ? el('ul', {}, rows.map((r) => el('li', {}, `${r.line}. rinda: ${r.error}`)))
        : el('span', {}, err.message)));
  }
});

dropZone($('#img-drop'), $('#img-files'), async (files) => {
  const fd = new FormData();
  files.forEach((f) => fd.append('files', f));
  const out = $('#upload-result');
  try {
    const r = await api('/api/upload', { method: 'POST', body: fd });
    out.prepend(
      ...r.saved.map((s) => el('li', {},
        el('img', { src: s.path, alt: '' }),
        el('code', {}, s.path.replace('/media/', '')))),
      ...r.errors.map((m) => el('li', { class: 'error' }, m)));
    if (r.saved.length) toast(`Augšupielādēti attēli: ${r.saved.length}`, 'ok');
  } catch (err) {
    toast(err.data?.errors?.join('\n') || err.message, 'error');
  }
});

// --------------------------------------------------------------- editor

const form = $('#card-form');
const dialog = $('#editor');

$('#hint-fields').replaceChildren(...[1, 2, 3].map((i) => el('div', { class: 'group' },
  el('label', { class: 'field' },
    el('span', {}, `${i}. mājiens`),
    el('textarea', { name: `hint${i}`, rows: 2, placeholder: i === 1 ? 'Grūtākais mājiens' : i === 3 ? 'Vieglākais mājiens' : '' })),
  el('div', { class: 'img-field', 'data-name': `hint${i}_image` }))));

const resolveImage = (v) => (/^(https?:)?\//.test(v) ? v : `/media/${v}`);

for (const box of form.querySelectorAll('.img-field')) {
  const input = el('input', {
    type: 'text', name: box.dataset.name, placeholder: 'Attēls (neobligāti): URL vai faila nosaukums',
    autocomplete: 'off', autocapitalize: 'off', spellcheck: false,
  });
  const thumb = el('button', {
    type: 'button', class: 'thumb-btn', 'aria-label': 'Skatīt attēlu',
    onclick: () => (input.value.trim() ? openLightbox(resolveImage(input.value.trim())) : file.click()),
  });
  const file = el('input', { type: 'file', accept: 'image/*', hidden: true });
  const clear = el('button', {
    type: 'button', class: 'icon-btn', 'aria-label': 'Noņemt attēlu', title: 'Noņemt attēlu',
    onclick: () => { input.value = ''; update(); },
  }, icon('x'));
  const upload = el('button', {
    type: 'button', class: 'icon-btn', 'aria-label': 'Augšupielādēt attēlu', title: 'Augšupielādēt attēlu',
    onclick: () => file.click(),
  }, icon('upload'));

  const update = () => {
    const v = input.value.trim();
    thumb.replaceChildren(v ? el('img', { src: resolveImage(v), alt: '' }) : icon('image'));
    clear.hidden = !v;
    upload.hidden = !!v;
  };

  file.addEventListener('change', async () => {
    if (!file.files.length) return;
    const fd = new FormData();
    fd.append('files', file.files[0]);
    await guard(async () => {
      const r = await api('/api/upload', { method: 'POST', body: fd });
      if (r.saved[0]) input.value = r.saved[0].path;
      else if (r.errors[0]) toast(r.errors[0], 'error');
      update();
    });
    file.value = '';
  });
  input.addEventListener('input', update);
  box._update = update;
  box.replaceChildren(thumb, input, upload, clear, file);
}

function formValues() {
  const f = form.elements;
  return {
    category: f.category.value,
    question: f.question.value,
    question_image: f.question_image.value,
    answer: f.answer.value,
    answer_image: f.answer_image.value,
    hints: [1, 2, 3].map((i) => ({ text: f[`hint${i}`].value, image: f[`hint${i}_image`].value })),
  };
}

function openEditor(card) {
  admin.editing = card;
  $('#editor-title').textContent = card ? `Kārts #${card.id}` : 'Jauna kārts';
  $('#editor-error').textContent = '';
  const f = form.elements;
  const lastCategory = admin.categories.find((c) => String(c.id) === $('#cat-filter').value)?.name || '';
  f.category.value = card?.category || lastCategory;
  f.question.value = card?.question || '';
  f.question_image.value = card?.question_image || '';
  f.answer.value = card?.answer || '';
  f.answer_image.value = card?.answer_image || '';
  for (let i = 1; i <= 3; i++) {
    const h = card?.hints[i - 1];
    f[`hint${i}`].value = h?.text || '';
    f[`hint${i}_image`].value = h?.image || '';
  }
  form.querySelectorAll('.img-field').forEach((b) => b._update());

  $('#editor-extra').replaceChildren(...(card ? [
    el('p', { class: 'muted small status-line' }, card.seen_at
      ? `Redzēta spēlē: ${card.seen_at}`
      : 'Šī kārts vēl ir kavā.'),
    card.seen_at ? el('button', {
      type: 'button', class: 'btn',
      onclick: async () => {
        if (!(await confirmDialog('Atgriezt šo kārti kavā? To atkal varēs izvilkt spēlē.', { ok: 'Atgriezt' }))) return;
        await guard(async () => {
          await api(`/api/cards/${card.id}/unsee`, { method: 'POST' });
          toast('Kārts atgriezta kavā', 'ok');
          dialog.close();
          await refreshAll();
        });
      },
    }, 'Atgriezt kavā') : null,
    el('button', {
      type: 'button', class: 'btn danger',
      onclick: async () => {
        if (!(await confirmDialog(`Dzēst kārti #${card.id}? To nevarēs atsaukt.`, { ok: 'Dzēst', danger: true }))) return;
        await guard(async () => {
          await api(`/api/cards/${card.id}`, { method: 'DELETE' });
          toast('Kārts dzēsta', 'ok');
          dialog.close();
          await refreshAll();
        });
      },
    }, icon('trash'), 'Dzēst kārti'),
  ] : []));

  admin.snapshot = JSON.stringify(formValues());
  dialog.showModal();
  dialog.scrollTop = 0;
  if (!card && matchMedia('(hover: hover)').matches) (f.category.value ? f.question : f.category).focus();
}

async function closeEditor() {
  const dirty = JSON.stringify(formValues()) !== admin.snapshot;
  if (dirty && !(await confirmDialog('Atmest nesaglabātās izmaiņas?', { ok: 'Atmest', danger: true }))) return;
  dialog.close();
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = formValues();
  try {
    const card = admin.editing;
    if (card) await api(`/api/cards/${card.id}`, { method: 'PUT', body });
    else await api('/api/cards', { method: 'POST', body });
    dialog.close();
    toast(card ? 'Kārts saglabāta' : 'Kārts pievienota', 'ok');
    await refreshAll();
  } catch (err) {
    $('#editor-error').textContent = err.message;
    $('#editor-error').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
});

$('#cancel').addEventListener('click', closeEditor);
dialog.addEventListener('cancel', (e) => { e.preventDefault(); closeEditor(); });
$('#fab').addEventListener('click', () => openEditor(null));

// ----------------------------------------------------------------- misc

async function guard(fn) {
  try {
    await fn();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function refreshAll() {
  await loadCategories();
  await loadCards();
}

showTab(TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'cards');
guard(refreshAll);
