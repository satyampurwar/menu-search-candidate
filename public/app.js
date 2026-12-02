const $ = (id) => document.getElementById(id);
const els = {
  user: $('user'),
  tenant: $('tenant'),
  query: $('query'),
  submit: $('submit'),
  at: $('at'),
  form: $('search'),
  examples: $('examples'),
  status: $('status'),
  answerPanel: $('answer-panel'),
  answer: $('answer'),
  answerMeta: $('answer-meta'),
  results: $('results'),
  resultsTitle: $('results-title'),
};

const EXAMPLES = {
  loc_lumen: [
    'dinner for 2 under $30 per person',
    'tacos under $5',
    'vegan lunch',
    'a gentle meal after being unwell',
    'coffee and a pastry in Silver Lake, open right now',
    'somewhere for a date night',
    'drinks under $6',
  ],
  loc_meridian: ['oysters', 'ramen', 'cheapest pho', '$40 for 2 people', 'vegan options', 'do you have sushi?'],
};

let controller = null;

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = (cents) =>
  cents == null ? 'n/a' : cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;

function headers() {
  return { 'content-type': 'application/json', 'x-user-id': els.user.value.trim() };
}

function setStatus(text, isError = false) {
  els.status.textContent = text;
  els.status.classList.toggle('error', isError);
}

async function loadTenants() {
  localStorage.setItem('menu-search-user', els.user.value.trim());
  els.tenant.innerHTML = '<option value="">Loading…</option>';
  try {
    const res = await fetch('/api/tenants', { headers: headers() });
    if (!res.ok) throw new Error((await res.json()).message ?? res.statusText);
    const { tenants } = await res.json();
    if (tenants.length === 0) {
      els.tenant.innerHTML = '<option value="">No restaurant groups for this user</option>';
      return;
    }
    const remembered = localStorage.getItem('menu-search-tenant');
    els.tenant.innerHTML = tenants
      .map(
        (t) =>
          `<option value="${escapeHtml(t.id)}" ${t.id === remembered ? 'selected' : ''}>${escapeHtml(t.name)} (${t.restaurantCount} restaurants)</option>`,
      )
      .join('');
    onTenantChange();
  } catch (err) {
    els.tenant.innerHTML = '<option value="">Unavailable</option>';
    setStatus(`Could not load restaurant groups: ${err.message}`, true);
  }
}

function onTenantChange() {
  localStorage.setItem('menu-search-tenant', els.tenant.value);
  const list = EXAMPLES[els.tenant.value] ?? [];
  els.examples.innerHTML = list.map((q) => `<button type="button" class="chip">${escapeHtml(q)}</button>`).join('');
  // Never show one tenant's results under another tenant's name.
  clearResults();
}

function clearResults() {
  controller?.abort();
  els.results.innerHTML = '';
  els.resultsTitle.classList.add('hidden');
  els.answerPanel.classList.add('hidden');
  els.answer.innerHTML = '';
  els.answerMeta.textContent = '';
  setStatus('');
}

function renderResults(retrieval) {
  els.resultsTitle.classList.remove('hidden');
  if (retrieval.results.length === 0) {
    els.results.innerHTML = '<li class="empty">No restaurant in this group matches.</li>';
    return;
  }
  els.results.innerHTML = retrieval.results
    .map((r, i) => {
      const ref = `R${i + 1}`;
      const open =
        r.openNow === null
          ? '<span class="badge muted">hours not listed</span>'
          : r.openNow
            ? `<span class="badge open">open · ${escapeHtml(r.todayHours)}</span>`
            : `<span class="badge closed">closed · ${escapeHtml(r.todayHours)}</span>`;
      const dishes = r.items
        .map(
          (it, j) => `
          <li id="${ref}.d${j + 1}" class="dish">
            <span class="ref">${ref}.d${j + 1}</span>
            <span class="dish-name">${escapeHtml(it.name)}</span>
            <span class="price">${money(it.priceCents)}</span>
            <span class="desc">${escapeHtml(it.description)}${it.dietary.length ? ` <em>${escapeHtml(it.dietary.join(', '))}</em>` : ''}</span>
          </li>`,
        )
        .join('');
      return `
        <li id="${ref}" class="card">
          <div class="card-head">
            <span class="ref">${ref}</span>
            <h3>${escapeHtml(r.name)}</h3>
            ${open}
          </div>
          <p class="meta">${escapeHtml([r.cuisine.join(' / '), r.neighborhood, r.typicalPpCents != null ? `typical main ${money(r.typicalPpCents)}` : null].filter(Boolean).join(' · '))}</p>
          <ul class="dishes">${dishes}</ul>
          <p class="source">Source: ${r.sourcePaths.map(escapeHtml).join(', ')}</p>
        </li>`;
    })
    .join('');
}

function renderAnswer(text) {
  els.answer.innerHTML = escapeHtml(text)
    .replace(/\[((?:R\d+(?:\.d\d+)?)(?:\s*[,;]\s*R\d+(?:\.d\d+)?)*)\]/g, (_, refs) =>
      refs
        .split(/\s*[,;]\s*/)
        .map((ref) => `<button type="button" class="cite" data-ref="${ref}">${ref}</button>`)
        .join(''),
    )
    .replace(/\n/g, '<br />');
}

/** Minimal SSE parser for a fetch() body: POST is needed, which EventSource cannot do. */
async function* readSse(res) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      let event = 'message';
      let data = '';
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (data) yield { event, data: JSON.parse(data) };
    }
  }
}

async function ask(query) {
  clearResults();
  controller = new AbortController();
  els.submit.disabled = true;
  setStatus('Searching…');
  const started = performance.now();
  let answer = '';

  try {
    const res = await fetch('/api/ask', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ tenantId: els.tenant.value, query, ...(els.at.value ? { at: els.at.value } : {}) }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.message ?? `HTTP ${res.status}`);
    }
    for await (const { event, data } of readSse(res)) {
      if (event === 'results') {
        renderResults(data);
        els.answerPanel.classList.remove('hidden');
        els.answer.innerHTML = '<span class="cursor">Writing answer…</span>';
        setStatus(
          `${data.results.length} restaurant(s) in ${Math.round(performance.now() - started)} ms` +
            (data.degraded ? ' (semantic search unavailable, keyword results only)' : ''),
        );
      } else if (event === 'token') {
        answer += data.text;
        renderAnswer(answer);
      } else if (event === 'done') {
        if (data.error) {
          els.answer.innerHTML = '<span class="muted">The answer could not be generated right now. The restaurants below are still accurate.</span>';
        } else {
          renderAnswer(data.answer);
        }
        const u = data.usage;
        els.answerMeta.textContent = data.model
          ? `${data.model} · ${u ? `${u.promptTokens}+${u.completionTokens} tokens` : ''} · first token ${data.timingsMs.firstToken ?? '-'} ms · total ${data.timingsMs.total} ms`
          : '';
      } else if (event === 'error') {
        throw new Error(data.message);
      }
    }
  } catch (err) {
    if (err.name !== 'AbortError') setStatus(`Search failed: ${err.message}`, true);
  } finally {
    els.submit.disabled = false;
  }
}

els.form.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = els.query.value.trim();
  if (q && els.tenant.value) ask(q);
});
els.tenant.addEventListener('change', onTenantChange);
els.user.addEventListener('change', loadTenants);
els.examples.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  els.query.value = chip.textContent;
  els.form.requestSubmit();
});
els.answer.addEventListener('click', (e) => {
  const btn = e.target.closest('.cite');
  if (!btn) return;
  const target = document.getElementById(btn.dataset.ref);
  if (!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.remove('flash');
  void target.offsetWidth;
  target.classList.add('flash');
});

els.user.value = localStorage.getItem('menu-search-user') || 'usr_demo';
loadTenants();
