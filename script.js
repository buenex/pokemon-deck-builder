// ── STATE ──────────────────────────────────────────────────
const cardCache = {};  // id → card object from API
const deck = {};       // id → { card, count }
let searchFilter = 'all';
let searchDebounce = null;
let simState = { active: false, deck: [], hand: [], prizes: [], turn: 0 };

// ── MATH ───────────────────────────────────────────────────
function logFact(n) {
  if (n <= 1) return 0;
  let r = 0;
  for (let i = 2; i <= n; i++) r += Math.log(i);
  return r;
}
function logC(n, k) {
  if (k < 0 || k > n) return -Infinity;
  if (k === 0 || k === n) return 0;
  return logFact(n) - logFact(k) - logFact(n - k);
}
// P(X = k) hypergeometric: N total, K successes, n draws
function hyperExact(N, K, n, k) {
  if (k < 0 || k > K || k > n || (n - k) > (N - K)) return 0;
  return Math.exp(logC(K, k) + logC(N - K, n - k) - logC(N, n));
}
// P(X >= k)
function hyperAtLeast(N, K, n, k) {
  if (K <= 0) return 0;
  if (k <= 0) return 1;
  if (K >= N) return 1;
  let acc = 0;
  for (let j = 0; j < k; j++) acc += hyperExact(N, K, n, j);
  return Math.max(0, Math.min(1, 1 - acc));
}

// ── DECK HELPERS ───────────────────────────────────────────
function totalCards() {
  return Object.values(deck).reduce((s, v) => s + v.count, 0);
}
function isBasicEnergy(card) {
  return card.supertype === 'Energy' && (card.subtypes || []).includes('Basic');
}
function isBasicPokemon(card) {
  return card.supertype === 'Pokémon' && (card.subtypes || []).some(s =>
    s === 'Basic' || s.toLowerCase() === 'basic');
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
// Max copies of a card allowed right now (respects 4-copy rule and 60-card limit)
// A regra de 4 cópias vale por NOME (versões de coleções diferentes somam juntas)
function nameKey(name) {
  return String(name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
}
function copiesByName(name, exceptId) {
  const k = nameKey(name);
  return Object.entries(deck).reduce((s, [id, e]) => s + (id !== exceptId && nameKey(e.card.name) === k ? e.count : 0), 0);
}
function maxAllowed(id, card) {
  const current = deck[id]?.count || 0;
  const room = 60 - (totalCards() - current);
  const cap = isBasicEnergy(card) ? 60 : Math.max(0, 4 - copiesByName(card.name, id));
  return Math.max(0, Math.min(cap, room));
}
// Marca/desmarca um Pokémon como Básico (corrige o cálculo de mulligan)
function toggleBasic(id) {
  const e = deck[id];
  if (!e || e.card.supertype !== 'Pokémon') return;
  const subs = (e.card.subtypes || []).filter(s => s !== 'Basic' && s !== 'Evolução' && s !== 'Estágio?');
  e.card = { ...e.card, subtypes: isBasicPokemon(e.card) ? ['Evolução', ...subs] : ['Basic', ...subs] };
  renderDeck();
}
// Add `qty` copies of a card object; clips to the rules and warns
function addToDeck(card, qty = 1) {
  const id = card.id;
  const current = deck[id]?.count || 0;
  const max = maxAllowed(id, card);
  if (totalCards() >= 60) { toast('Deck cheio! (máx. 60 cartas)'); return; }
  if (current >= max) { toast(`Máximo de ${max} cópias de "${card.name}"`); return; }
  const target = Math.min(max, current + qty);
  if (deck[id]) deck[id].count = target;
  else deck[id] = { card, count: target };
  if (target - current < qty) {
    toast(`Adicionadas ${target - current} de ${qty} (limite de 4 cópias / 60 cartas)`);
  } else {
    toast(`+${qty} ${card.name}`);
  }
  renderDeck();
}
function setCount(id, value) {
  if (!deck[id]) return;
  let n = parseInt(value, 10);
  if (isNaN(n)) n = deck[id].count;
  const max = maxAllowed(id, deck[id].card);
  if (n > max) { toast(`Máximo permitido: ${max}`); n = max; }
  if (n <= 0) delete deck[id];
  else deck[id].count = n;
  renderDeck();
}
function changeCount(id, delta) {
  if (!deck[id]) return;
  setCount(id, deck[id].count + delta);
}
function removeCard(id) {
  delete deck[id];
  renderDeck();
}
function clearDeck() {
  if (!Object.keys(deck).length) return;
  if (!confirm('Limpar o deck? Esta ação não pode ser desfeita.')) return;
  for (const k in deck) delete deck[k];
  renderDeck();
}

// ── MANUAL ADD ─────────────────────────────────────────────
function updateManualBasic() {
  const type = document.getElementById('manType').value;
  const wrap = document.getElementById('manBasicWrap');
  const label = document.getElementById('manBasicLabel');
  const box = document.getElementById('manBasic');
  wrap.style.display = '';
  if (type === 'Trainer') { label.textContent = 'Apoiador (Supporter)'; box.checked = false; return; }
  if (type === 'Pokémon') { label.textContent = 'Pokémon Básico (conta para o mulligan)'; box.checked = true; }
  else { label.textContent = 'Energia Básica (sem limite de 4 cópias)'; box.checked = true; }
}
function addManual() {
  const nameEl = document.getElementById('manName');
  const name = nameEl.value.trim();
  if (!name) { nameEl.focus(); return; }
  const type = document.getElementById('manType').value;
  const checked = document.getElementById('manBasic').checked;
  const basic = type !== 'Trainer' && checked;
  const qty = Math.max(1, parseInt(document.getElementById('manQty').value, 10) || 1);
  const slug = name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-');
  const id = `manual-${type === 'Pokémon' ? 'pkm' : type === 'Trainer' ? 'trn' : 'nrg'}-${(type === 'Trainer' ? checked : basic) ? 'b' : 's'}-${slug}`;
  let subtypes;
  if (type === 'Pokémon') subtypes = [basic ? 'Basic' : 'Evolução'];
  else if (type === 'Energy') subtypes = [basic ? 'Basic' : 'Special'];
  else subtypes = [checked ? 'Supporter' : 'Outro'];
  const card = { id, name, supertype: type, subtypes, images: {}, manual: true };
  addToDeck(card, qty);
  nameEl.value = '';
  document.getElementById('manQty').value = 1;
  nameEl.focus();
}

// ── PERSISTENCE ────────────────────────────────────────────
const STORE_KEY = 'pkmDeckBuilder.deck.v2';
function saveDeck() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(Object.values(deck))); } catch (e) {}
}
function loadDeck() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return;
    for (const { card, count } of JSON.parse(raw)) {
      if (card && card.id && count > 0) deck[card.id] = { card, count };
    }
  } catch (e) {}
}

// ── RENDER DECK ────────────────────────────────────────────
function renderDeck() {
  const total = totalCards();
  document.getElementById('deckCount').textContent = total;
  document.getElementById('deckBadge').textContent = total;
  const mCount = document.getElementById('mNavCount');
  if (mCount) mCount.textContent = total;
  saveDeck();
  const el = document.getElementById('deckList');
  if (!Object.keys(deck).length) {
    el.innerHTML = `<div class="empty"><div class="empty-icon">📦</div>Adicione cartas para montar seu deck</div>`;
    return;
  }
  const groups = {
    'Pokémon':  [],
    'Trainer':  [],
    'Energy':   [],
    'Outros':   []
  };
  for (const entry of Object.values(deck)) {
    const st = entry.card.supertype;
    if (groups[st]) groups[st].push(entry);
    else groups['Outros'].push(entry);
  }
  const labels = { 'Pokémon': '⚡ Pokémon', 'Trainer': '🃏 Treinadores', 'Energy': '🔋 Energia', 'Outros': '📄 Outros' };
  let html = '';
  for (const [key, entries] of Object.entries(groups)) {
    if (!entries.length) continue;
    const cnt = entries.reduce((s, e) => s + e.count, 0);
    html += `<div class="deck-category">
      <div class="deck-cat-title"><span>${labels[key]}</span><span>${cnt} cartas</span></div>
      ${entries.sort((a,b) => b.count - a.count).map(deckItemHTML).join('')}
    </div>`;
  }
  el.innerHTML = html;
}

function stageBadge(card) {
  const basic = isBasicPokemon(card);
  const unknown = (card.subtypes || []).includes('Estágio?');
  const cls = basic ? 'stage-basic' : unknown ? 'stage-unknown' : 'stage-evo';
  const lbl = basic ? 'Básico' : unknown ? 'Estágio?' : 'Evolução';
  return `<button class="stage-badge ${cls}" onclick="toggleBasic('${esc(card.id)}')" title="Clique para alternar Básico / Evolução (afeta o mulligan)">${lbl}</button>`;
}
function trainerBadge(card) {
  const sup = isSupporter(card);
  return `<button class="stage-badge ${sup ? 'stage-basic' : 'stage-evo'}" onclick="toggleSupporter('${esc(card.id)}')" title="Clique para marcar/desmarcar como Apoiador (usado no equilíbrio do deck)">${sup ? 'Apoiador' : 'Outro'}</button>`;
}
function toggleSupporter(id) {
  const e = deck[id];
  if (!e || e.card.supertype !== 'Trainer') return;
  const rest = (e.card.subtypes || []).filter(s => !/^(supporter|apoiador|treinador|trainer|outro)$/i.test(s));
  e.card = { ...e.card, subtypes: isSupporter(e.card) ? (rest.length ? rest : ['Outro']) : ['Supporter'] };
  renderDeck();
}
function deckItemHTML({card, count}) {
  const img = card.images?.small || '';
  const shownSubs = (card.subtypes || [card.supertype]).filter(t => t
    && !(card.supertype === 'Pokémon' && ['Basic','Evolução','Estágio?'].includes(t))
    && !(card.supertype === 'Trainer' && /^(supporter|apoiador|treinador|trainer|outro)$/i.test(t)));
  const sub = [shownSubs.join(', '), card.code, card.manual ? 'manual' : '', card.liveSet ? 'TCG Live' : ''].filter(Boolean).join(' · ');
  const icon = card.supertype === 'Pokémon' ? '⚡' : card.supertype === 'Energy' ? '🔋' : '🃏';
  const id = esc(card.id);
  return `<div class="deck-item">
    ${img ? `<img class="deck-item-img" src="${esc(img)}" alt="${esc(card.name)}" onerror="this.style.display='none'">` : `<div class="deck-item-ph">${icon}</div>`}
    <div class="deck-item-info">
      <div class="deck-item-name" title="${esc(card.name)}">${esc(card.name)}</div>
      <div class="deck-item-sub">${card.supertype === 'Pokémon' ? stageBadge(card) : card.supertype === 'Trainer' ? trainerBadge(card) : ''}${esc(sub)}</div>
    </div>
    <div class="qty-ctrl">
      <button class="qty-btn" onclick="changeCount('${id}',-1)">−</button>
      <input class="qty-input" type="number" min="0" max="60" value="${count}"
             onchange="setCount('${id}', this.value)" onkeydown="if(event.key==='Enter')this.blur()" title="Digite a quantidade">
      <button class="qty-btn" onclick="changeCount('${id}',1)">+</button>
    </div>
    <button class="del-btn" onclick="removeCard('${id}')" title="Remover">✕</button>
  </div>`;
}

// ── SEARCH ─────────────────────────────────────────────────
document.getElementById('searchInput').addEventListener('input', function() {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(doSearch, 420);
});
document.getElementById('searchInput').addEventListener('keydown', function(e) {
  if (e.key === 'Enter') { clearTimeout(searchDebounce); doSearch(); }
});

function setFilter(f, btn) {
  searchFilter = f;
  document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  if (lastResults.length) renderResults(); else doSearch();
}

// ── CARD SOURCES ───────────────────────────────────────────
// 1) API do TcgCollectionTracker (mesmo endpoint do projeto)
//    GET {TRACKER}/cards?name=…  → [{ id, name, image, rarity, code, set_id, set_name }]
//    Obs.: o CORS dessa API só libera https://buenex.github.io
// 2) TCGdex em português (a mesma fonte que o backend do projeto usa) —
//    fallback automático e fonte dos detalhes (tipo, estágio, energia)
const SOURCES = {
  tracker: 'https://buenex-my-apis.duckdns.org/tcg-tracker/v1',
  tcgdex:  'https://api.tcgdex.net/v2/pt'
};
let searchSeq = 0;
const detailPromises = {};

async function searchTracker(q) {
  const res = await fetch(`${SOURCES.tracker}/cards?name=${encodeURIComponent(q)}`);
  if (res.status === 404) return [];           // a API responde 404 quando não acha nada
  if (!res.ok) throw new Error(res.status);
  const data = await res.json();
  return (Array.isArray(data) ? data : []).map(c => ({
    id: c.id,
    name: c.name,
    images: c.image ? { small: c.image } : {},
    code: c.code || '',
    setName: c.set_name || '',
    rarity: c.rarity || '',
    brief: true
  }));
}
async function searchTcgdex(q) {
  const params = new URLSearchParams({
    name: q, 'sort:field': 'name', 'pagination:page': '1', 'pagination:itemsPerPage': '40'
  });
  const res = await fetch(`${SOURCES.tcgdex}/cards?${params}`);
  if (!res.ok) throw new Error(res.status);
  const data = await res.json();
  return (Array.isArray(data) ? data : []).map(c => ({
    id: c.id,
    name: c.name,
    images: c.image ? { small: `${c.image}/high.webp` } : {},
    code: '', setName: '', rarity: '',
    brief: true
  }));
}

// Normaliza textos em PT ou EN vindos do TCGdex
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
function mapCategory(cat) {
  const c = norm(cat);
  if (c.startsWith('pok')) return 'Pokémon';
  if (c.startsWith('trein') || c.startsWith('train')) return 'Trainer';
  if (c.startsWith('energ')) return 'Energy';
  return null;
}
function isBasicWord(s) { return /^(basic|basico|basica|base|normal)/.test(norm(s)); }

function normalizeCard(d, fallback) {
  const supertype = mapCategory(d.category) || fallback?.supertype || 'Outros';
  let subtypes = [];
  if (supertype === 'Pokémon') {
    subtypes = [...new Set([d.stage ? (isBasicWord(d.stage) ? 'Basic' : d.stage) : null, d.suffix].filter(Boolean))];
  } else if (supertype === 'Energy') {
    subtypes = [d.energyType ? (isBasicWord(d.energyType) ? 'Basic' : 'Special') : null].filter(Boolean);
  } else if (supertype === 'Trainer') {
    subtypes = [d.trainerType].filter(Boolean);
  }
  const official = d.set?.cardCount?.official;
  return {
    id: d.id,
    tcgdexId: d.id,
    name: d.name || fallback?.name,
    supertype,
    subtypes: subtypes.length ? subtypes : [supertype],
    code: fallback?.code || (d.localId && official ? `${d.localId}/${official}` : ''),
    setName: fallback?.setName || d.set?.name || '',
    images: fallback?.images?.small ? fallback.images
          : d.image ? { small: `${d.image}/high.webp` } : {}
  };
}

// Busca (uma vez) os detalhes da carta no TCGdex
function getDetails(id) {
  const cached = cardCache[id];
  if (cached && !cached.brief) return Promise.resolve(cached);
  if (!detailPromises[id]) {
    detailPromises[id] = fetch(`${SOURCES.tcgdex}/cards/${encodeURIComponent(id)}`)
      .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(d => (cardCache[id] = normalizeCard(d, cardCache[id])))
      .catch(e => { delete detailPromises[id]; throw e; });
  }
  return detailPromises[id];
}
// Carrega detalhes de várias cartas com no máx. 6 requisições simultâneas
async function enrichAll(cards, onEach) {
  let i = 0;
  const worker = async () => {
    while (i < cards.length) {
      const c = cards[i++];
      try { onEach(await getDetails(c.id)); } catch (e) { onEach(null, c); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, cards.length) }, worker));
}

let lastResults = [];
let lastSource = '';

async function doSearch() {
  const q = document.getElementById('searchInput').value.trim();
  const panel = document.getElementById('searchPanel');
  if (!q) {
    panel.innerHTML = `<div class="empty"><div class="empty-icon">🃏</div>Busque uma carta ou adicione manualmente acima</div>`;
    return;
  }
  const seq = ++searchSeq;
  panel.innerHTML = `<div class="loading">🔍 Buscando...</div>`;

  let cards = null, source = '';
  try { cards = await searchTracker(q); source = 'TCG Tracker API'; }
  catch (e) {
    try { cards = await searchTcgdex(q); source = 'TCGdex (fallback)'; }
    catch (e2) { cards = null; }
  }
  if (seq !== searchSeq) return;          // uma busca mais nova já começou

  if (cards === null) {
    panel.innerHTML = `<div class="empty">Não foi possível acessar a base de cartas agora.<br>Continue pelo formulário manual acima.</div>`;
    return;
  }
  if (!cards.length) {
    panel.innerHTML = `<div class="empty">Nenhuma carta encontrada para "<strong>${esc(q)}</strong>".<br>Use o formulário manual acima.</div>`;
    return;
  }
  cards = cards.slice(0, 40);
  cards.forEach(c => { if (!cardCache[c.id] || cardCache[c.id].brief) cardCache[c.id] = c; });
  lastResults = cards.map(c => c.id);
  lastSource = source;
  renderResults();

  // Busca tipo/estágio em segundo plano para o filtro e para a adição instantânea
  enrichAll(cards, () => { if (seq === searchSeq) scheduleRender(); });
}

let renderTimer = null;
function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(renderResults, 120);
}
function renderResults() {
  const panel = document.getElementById('searchPanel');
  const cards = lastResults.map(id => cardCache[id]).filter(Boolean);
  const pending = cards.filter(c => c.brief).length;
  const shown = searchFilter === 'all' ? cards : cards.filter(c => c.supertype === searchFilter);
  const info = `<div class="search-hint" style="padding:.5rem .75rem 0">
      Fonte: ${esc(lastSource)} · ${cards.length} resultado(s)${pending ? ` · carregando tipos (${cards.length - pending}/${cards.length})…` : ''}
    </div>`;
  if (!shown.length) {
    panel.innerHTML = info + `<div class="empty">${pending ? 'Identificando o tipo das cartas…' : 'Nenhum resultado desse tipo.'}</div>`;
    return;
  }
  panel.innerHTML = info + `<div class="card-grid">${shown.map(cardThumbHTML).join('')}</div>`;
}

async function addCard(id) {
  let card = cardCache[id];
  if (!card) return;
  if (card.brief) {
    try { card = await getDetails(id); }
    catch (e) {
      card = { ...card, supertype: 'Outros', subtypes: ['Tipo desconhecido'] };
      delete card.brief;
      toast('Não consegui ler o tipo — use o formulário manual se precisar');
    }
  }
  addToDeck(card, 1);
}

function cardThumbHTML(card) {
  const img = card.images?.small || '';
  const id = esc(card.id);
  const meta = [card.code, card.setName].filter(Boolean).join(' · ');
  return `<div class="card-thumb" onclick="addCard('${id}')" title="Adicionar ${esc(card.name)}${meta ? ' — ' + esc(meta) : ''}">
    ${img ? `<img src="${esc(img)}" alt="${esc(card.name)}" loading="lazy" onerror="this.style.display='none'">` : '<div style="height:128px;background:var(--card)"></div>'}
    <div class="card-thumb-name">${esc(card.name)}${card.code ? ` <span style="opacity:.6">${esc(card.code)}</span>` : ''}</div>
    <button class="card-thumb-add" onclick="event.stopPropagation();addCard('${id}')">+</button>
  </div>`;
}


// ── IMPORTAR DO TCG LIVE ───────────────────────────────────
// Formato do export:
//   Pokémon: 12
//   4 Charmander PAF 7
//   3 Charizard ex OBF 125
//   Trainer: 36 …   Energy: 12 …   Total Cards: 60
const TCGDEX_EN = 'https://api.tcgdex.net/v2/en';
const ENERGY_TYPES = 'grass|fire|water|lightning|psychic|fighting|darkness|metal|fairy|dragon|planta|fogo|agua|raio|eletrica|psiquica|luta|escuridao|metal|fada';

function openImport() {
  document.getElementById('importModal').classList.add('open');
  setTimeout(() => document.getElementById('importText').focus(), 50);
}
function closeImport() { document.getElementById('importModal').classList.remove('open'); }

function sectionOf(line) {
  const t = nameKey(line).replace(/[:()\d]/g, ' ').trim();
  if (/^pokemon$/.test(t)) return 'Pokémon';
  if (/^(trainer|trainers|treinador|treinadores)$/.test(t)) return 'Trainer';
  if (/^(energy|energies|energia|energias)$/.test(t)) return 'Energy';
  return null;
}
function isBasicEnergyName(name) {
  const n = nameKey(name);
  if (/\bbasic\b|\bbasica\b/.test(n)) return true;
  return new RegExp(`^(\\{[a-z]\\}\\s*)?(${ENERGY_TYPES})\\s+energy$|^energia\\s+(de\\s+)?(${ENERGY_TYPES})$`).test(n);
}

function parseLiveDeck(text) {
  const out = []; const skipped = [];
  let section = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const sec = sectionOf(line);
    if (sec) { section = sec; continue; }
    if (/^total/i.test(nameKey(line))) continue;
    let m = line.match(/^(\d+)\s+(.+?)\s+([A-Z][A-Z0-9]{1,4}(?:-[A-Z0-9]{1,4})?)\s+([A-Z]{0,3}\d+[a-z]?)$/);
    let qty, name, set = '', num = '';
    if (m) { [, qty, name, set, num] = m; }
    else if ((m = line.match(/^(\d+)\s*x?\s+(.+)$/i))) { [, qty, name] = m; }
    else { skipped.push(line); continue; }
    qty = parseInt(qty, 10);
    if (!qty) { skipped.push(line); continue; }
    let type = section || (/energ/i.test(name) ? 'Energy' : null);
    out.push({ qty, name: name.trim(), set, num, type });
  }
  return { cards: out, skipped };
}

// Procura a carta no TCGdex (inglês, idioma do export) para saber estágio, tipo e imagem
async function lookupLiveCard(name, num) {
  const tries = [`eq:${name}`, name];
  for (const q of tries) {
    const params = new URLSearchParams({ name: q, 'pagination:page': '1', 'pagination:itemsPerPage': '60' });
    const r = await fetch(`${TCGDEX_EN}/cards?${params}`);
    if (!r.ok) continue;
    const list = await r.json();
    if (!Array.isArray(list) || !list.length) continue;
    const exact = list.filter(c => nameKey(c.name) === nameKey(name));
    const pool = exact.length ? exact : list;
    const strip = v => String(v || '').replace(/^0+/, '').toLowerCase();
    const pick = (num && pool.find(c => strip(c.localId) === strip(num))) || pool[pool.length - 1];
    const d = await fetch(`${TCGDEX_EN}/cards/${encodeURIComponent(pick.id)}`);
    if (!d.ok) continue;
    return await d.json();
  }
  return null;
}

async function importDeck() {
  const text = document.getElementById('importText').value;
  const replace = document.getElementById('importReplace').checked;
  const { cards, skipped } = parseLiveDeck(text);
  if (!cards.length) { toast('Nenhuma carta reconhecida. Cole o texto exportado do TCG Live.'); return; }

  if (replace) for (const k in deck) delete deck[k];
  const toLookup = [];
  for (const c of cards) {
    let type = c.type;
    const basicEnergy = (type === 'Energy' || !type) && isBasicEnergyName(c.name);
    if (basicEnergy) type = 'Energy';
    const id = `live-${nameKey(c.name).replace(/[^a-z0-9]+/g, '-')}-${(c.set || 'x').toLowerCase()}-${(c.num || '0').toLowerCase()}`;
    let subtypes;
    if (type === 'Energy') subtypes = [basicEnergy ? 'Basic' : 'Special'];
    else if (type === 'Pokémon') subtypes = ['Estágio?'];
    else if (type === 'Trainer') subtypes = ['Treinador'];
    else subtypes = ['Desconhecido'];
    const card = {
      id, name: c.name, supertype: type || 'Outros', subtypes, images: {},
      code: [c.set, c.num].filter(Boolean).join(' '), liveSet: c.set, liveNum: c.num
    };
    if (deck[id]) deck[id].count += c.qty;
    else deck[id] = { card, count: c.qty };
    if (!basicEnergy) toLookup.push(id);
  }
  closeImport();
  document.getElementById('importText').value = '';
  renderDeck();

  const total = totalCards();
  const over = [...new Set(Object.values(deck).filter(e => !isBasicEnergy(e.card) && copiesByName(e.card.name) > 4).map(e => e.card.name))];
  let msg = `Importadas ${cards.length} linhas · ${total} cartas`;
  if (total !== 60) msg += ` (atenção: deck com ${total}/60)`;
  if (over.length) msg += ` · mais de 4 cópias: ${over.join(', ')}`;
  if (skipped.length) msg += ` · ${skipped.length} linha(s) ignorada(s)`;
  toast(msg);

  // Completa estágio / tipo / imagem em segundo plano
  const ids = [...new Set(toLookup)];
  let done = 0, failed = 0, i = 0;
  setImportStatus(`Buscando detalhes das cartas… 0/${ids.length}`);
  const worker = async () => {
    while (i < ids.length) {
      const id = ids[i++];
      const e = deck[id];
      if (!e) { done++; continue; }
      try {
        const d = await lookupLiveCard(e.card.name, e.card.liveNum);
        if (d && deck[id]) {
          const n = normalizeCard(d, null);
          const keepType = e.card.supertype !== 'Outros' ? e.card.supertype : n.supertype;
          deck[id].card = {
            ...e.card,
            supertype: keepType,
            subtypes: keepType === n.supertype ? n.subtypes : e.card.subtypes,
            images: n.images,
            tcgdexId: d.id
          };
          if (keepType === 'Pokémon' && !(n.subtypes || []).length) deck[id].card.subtypes = ['Estágio?'];
        } else failed++;
      } catch (err) { failed++; }
      done++;
      setImportStatus(`Buscando detalhes das cartas… ${done}/${ids.length}`);
      renderDeck();
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, ids.length) }, worker));
  setImportStatus(failed
    ? `${failed} carta(s) sem detalhes — confira o selo "Estágio?" e clique para marcar Básico/Evolução.`
    : '');
  if (document.getElementById('compOverview').style.display !== 'none') calculateProbabilities();
}
function setImportStatus(msg) {
  const el = document.getElementById('importStatus');
  el.textContent = msg;
  el.style.display = msg ? '' : 'none';
}

// ── PROBABILITIES ──────────────────────────────────────────
// Faixas ABSOLUTAS por categoria, calibradas para um deck de 60 cartas
// (com no máx. 4 cópias por nome). Referência — chance de ter ≥1 cópia:
//
//   cópias | mão inicial (7) | até o turno 2 (9) | por compra | todas nos prêmios
//     1    |      11,7%      |       15,0%       |    1,7%    |      10,0%
//     2    |      22,1%      |       28,0%       |    3,3%    |       0,8%
//     3    |      31,5%      |       39,1%       |    5,0%    |       0,1%
//     4    |      39,9%      |       48,8%       |    6,7%    |       0,0%
//
// Uma carta sozinha nunca passa de ~40% na mão inicial; por isso só o máximo
// real (4 cópias) fica verde, 3 cópias fica amarelo e 1–2 ficam vermelhas.
// O equilíbrio do deck é medido pelos GRUPOS (básicos, apoiadores, energia).
const MAX_COPIES = 4;
const THRESHOLDS = {
  //            Bom ≥    Médio ≥
  hand:      [0.38,    0.28  ],   // ≥1 cópia na mão inicial
  turn2:     [0.45,    0.35  ],   // ≥1 cópia até o turno 2 (9 cartas vistas)
  draw:      [0.060,   0.045 ],   // chance por compra (K/N)
  energyOld: [0.65,    0.35  ],   // energia individual — faixa antiga mantida
  // Grupos do deck
  basics2:   [0.45,    0.30  ],   // ≥2 Pokémon básicos na mão inicial
  supporter: [0.80,    0.65  ],   // ≥1 Apoiador na mão inicial
  energyT2:  [0.85,    0.70  ]    // ≥1 Energia até o turno 2
};
// Mulligan é "quanto menor melhor": Bom ≤ 15%, Médio ≤ 26%
const MULLIGAN = [0.15, 0.26];
const BANDS = {
  good: { color: 'var(--green)',  chip: 'chip-green',  label: 'Bom'   },
  mid:  { color: 'var(--yellow)', chip: 'chip-yellow', label: 'Médio' },
  low:  { color: 'var(--red)',    chip: 'chip-red',    label: 'Baixo' }
};
function bandOf(p, key) {
  const [good, mid] = THRESHOLDS[key];
  return p >= good ? 'good' : p >= mid ? 'mid' : 'low';
}
// Usado pelo simulador para energia (faixa antiga)
function probColor(p) { return BANDS[bandOf(p, 'energyOld')].color; }

// opts: { band: chave de THRESHOLDS, neutral, blue, riskChip, note }
function probRowHTML(label, p, opts = {}) {
  const pct = (p * 100).toFixed(1);
  let col, chip = '';
  if (opts.blue) col = 'var(--blue)';
  else if (opts.neutral || !opts.band) col = 'var(--fg-muted)';
  else {
    const b = BANDS[bandOf(p, opts.band)];
    col = b.color;
    chip = `<span class="chip ${b.chip}" style="margin-left:.3rem">${b.label}</span>`;
  }
  if (opts.riskChip) chip = opts.riskChip;
  return `<div class="prob-row"${opts.note ? ` title="${esc(opts.note)}"` : ''}>
    <span class="prob-row-label">${label}</span>
    <div class="prob-bar-track">
      <div class="prob-bar-fill" style="width:${Math.min(100, p * 100).toFixed(1)}%;background:${col}"></div>
    </div>
    <span class="prob-row-pct" style="color:${col}">${pct}%</span>
    ${chip}
  </div>`;
}
// Risco de TODAS as cópias irem para os prêmios
function prizeRiskChip(p) {
  const [cls, lbl] = p >= 0.05 ? ['chip-red', 'Risco alto'] : p >= 0.01 ? ['chip-yellow', 'Risco médio'] : ['chip-green', 'Risco baixo'];
  return `<span class="chip ${cls}" style="margin-left:.3rem" title="Chance de todas as cópias ficarem nos prêmios">${lbl}</span>`;
}
function isSupporter(card) {
  return card.supertype === 'Trainer' && (card.subtypes || []).some(s => /^(supporter|apoiador)/i.test(s));
}
function thumbHTML(card, cls) {
  const icon = card.supertype === 'Pokémon' ? '⚡' : card.supertype === 'Energy' ? '🔋' : '🃏';
  const img = card.images?.small;
  return img
    ? `<img class="${cls}" src="${esc(img)}" alt="" loading="lazy" onerror="this.outerHTML='<span class=&quot;${cls} ph&quot;>${icon}</span>'">`
    : `<span class="${cls} ph">${icon}</span>`;
}

// Linha do painel "Equilíbrio do deck"
function balanceRowHTML(title, sub, p, band, help) {
  if (p === null) {
    return `<div class="mulligan-row" title="${esc(help)}">
      <div><div class="mulligan-label">${title}</div><div class="balance-sub">${sub}</div></div>
      <span class="chip" style="color:var(--fg-muted);border-color:var(--border)">sem dados</span>
    </div>`;
  }
  const b = BANDS[band];
  return `<div class="mulligan-row" title="${esc(help)}">
    <div><div class="mulligan-label">${title}</div><div class="balance-sub">${sub}</div></div>
    <div style="display:flex;align-items:center;gap:.4rem;">
      <span class="mulligan-val" style="color:${b.color}">${(p * 100).toFixed(1)}%</span>
      <span class="chip ${b.chip}">${b.label}</span>
    </div>
  </div>`;
}

function calculateProbabilities() {
  const N = totalCards();
  const probList = document.getElementById('probList');
  if (N === 0) {
    probList.innerHTML = `<div class="empty">Adicione cartas ao deck primeiro</div>`;
    return;
  }
  const HAND = Math.min(7, N);
  const PRIZE = Math.min(6, N - HAND);
  const SEEN_T2 = Math.min(9, N);   // 7 da mão + 1 compra no T1 + 1 no T2

  const entries = Object.values(deck);
  const sum = f => entries.filter(e => f(e.card)).reduce((s, e) => s + e.count, 0);
  const pokemonCount = sum(c => c.supertype === 'Pokémon');
  const trainerCount = sum(c => c.supertype === 'Trainer');
  const energyCount  = sum(c => c.supertype === 'Energy');
  const basicCount   = sum(isBasicPokemon);
  const supporterCount = sum(isSupporter);
  const trainersWithType = sum(c => c.supertype === 'Trainer' && (c.subtypes || []).some(s => s !== 'Treinador' && s !== 'Trainer'));
  const unknownStage = sum(c => c.supertype === 'Pokémon' && (c.subtypes || []).includes('Estágio?'));

  document.getElementById('compOverview').style.display = '';
  document.getElementById('compGrid').innerHTML = `
    <div class="comp-stat"><div class="comp-stat-num" style="color:var(--blue)">${pokemonCount}</div><div class="comp-stat-label">Pokémon</div></div>
    <div class="comp-stat"><div class="comp-stat-num" style="color:var(--gold)">${trainerCount}</div><div class="comp-stat-label">Treinadores</div></div>
    <div class="comp-stat"><div class="comp-stat-num" style="color:var(--green)">${energyCount}</div><div class="comp-stat-label">Energia</div></div>
  `;

  // Mulligan (quanto menor, melhor)
  const pBasic = N >= 7 ? hyperAtLeast(N, basicCount, 7, 1) : 0;
  const mull = 1 - pBasic;
  const mb = mull <= MULLIGAN[0] ? 'good' : mull <= MULLIGAN[1] ? 'mid' : 'low';
  const mulLabel = { good: 'Bom', mid: 'Médio', low: 'Alto' }[mb];
  document.getElementById('mulliganRow').innerHTML = `
    <div class="mulligan-row" title="Bom ≤ 15% (≈14+ básicos) · Médio ≤ 26% (10–13) · Alto > 26% (≤ 9)">
      <div>
        <div class="mulligan-label">Taxa de Mulligan</div>
        <div class="balance-sub">${basicCount} básico(s)${unknownStage ? ` · ${unknownStage} com estágio desconhecido` : ''}</div>
      </div>
      <div style="display:flex;align-items:center;gap:.4rem;">
        <span class="mulligan-val" style="color:${BANDS[mb].color}">${(mull * 100).toFixed(1)}%</span>
        <span class="chip ${BANDS[mb].chip}">${mulLabel}</span>
      </div>
    </div>`;

  // Grupos que dizem se o deck é equilibrado
  const p2basics = N >= 7 ? hyperAtLeast(N, basicCount, HAND, 2) : 0;
  const pSup = trainersWithType ? hyperAtLeast(N, supporterCount, HAND, 1) : null;
  const pEnergy = hyperAtLeast(N, energyCount, SEEN_T2, 1);
  document.getElementById('basicHandRow').innerHTML =
    `<div class="comp-title" style="margin:.6rem 0 .4rem">Equilíbrio do deck</div>` +
    balanceRowHTML('2+ básicos na mão inicial', 'Para montar o banco no turno 1', p2basics, bandOf(p2basics, 'basics2'),
      'Bom ≥ 45% (≈14+ básicos) · Médio ≥ 30% (≈10–13) · Baixo < 30%') +
    balanceRowHTML('Apoiador na mão inicial', pSup === null ? 'Tipo dos treinadores desconhecido' : `${supporterCount} apoiador(es) no deck`,
      pSup, pSup === null ? null : bandOf(pSup, 'supporter'),
      'Bom ≥ 80% (≈12+ apoiadores) · Médio ≥ 65% (≈8–11) · Baixo < 65%. Marque os apoiadores no deck se aparecer "sem dados".') +
    balanceRowHTML('Energia até o turno 2', `${energyCount} energia(s) · 9 cartas vistas`, pEnergy, bandOf(pEnergy, 'energyT2'),
      'Bom ≥ 85% (≈13+ energias) · Médio ≥ 70% (≈9–12) · Baixo < 70%. Decks com aceleração/busca de energia podem rodar menos.');

  // Cartas individuais
  const order = ['Pokémon', 'Trainer', 'Energy'];
  const sorted = [...entries].sort((a, b) =>
    a.card.supertype !== b.card.supertype
      ? order.indexOf(a.card.supertype) - order.indexOf(b.card.supertype)
      : b.count - a.count);

  let html = '';
  for (const { card, count: K } of sorted) {
    const energy = card.supertype === 'Energy';
    let rows = '';
    // ≥1 cópia na mão inicial e até o turno 2 (as que realmente importam)
    const pHand = hyperAtLeast(N, K, HAND, 1);
    const pT2 = hyperAtLeast(N, K, SEEN_T2, 1);
    rows += probRowHTML('1ª cópia', pHand, { band: energy ? 'energyOld' : 'hand',
      note: energy ? '' : 'Máximo possível com 4 cópias: 39,9%' });
    rows += probRowHTML('até o turno 2', pT2, { band: energy ? 'energyOld' : 'turn2',
      note: '9 cartas vistas: 7 da mão + compras dos turnos 1 e 2' });
    // 2ª cópia em diante: só informativo
    for (let i = 2; i <= K && i <= 4; i++) {
      rows += probRowHTML(`${i}ª cópia`, hyperAtLeast(N, K, HAND, i), { neutral: true });
    }

    let prizeRows = '';
    for (let i = 1; i <= Math.min(K, PRIZE); i++) {
      const p = hyperAtLeast(N, K, PRIZE, i);
      const all = i === K;
      prizeRows += probRowHTML(all ? `todas (${K})` : `${i}ª premiada`, p,
        { neutral: true, riskChip: all ? prizeRiskChip(p) : '' });
    }

    const deckAfterSetup = N - HAND - PRIZE;
    const drawPct = deckAfterSetup > 0 ? K / N : 0;
    const oneIn = drawPct > 0 ? ` <span style="opacity:.7">(1 em ${(1 / drawPct).toFixed(0)})</span>` : '';
    const drawRow = energy
      ? probRowHTML('Por compra', drawPct, { blue: true })
      : probRowHTML('Por compra', drawPct, { band: 'draw' });

    const subtitle = (card.subtypes || []).filter(s => !['Treinador', 'Trainer', 'Estágio?'].includes(s)).join(', ');
    html += `<div class="prob-card">
      <div class="prob-card-header">
        ${thumbHTML(card, 'prob-thumb')}
        <div class="prob-card-title">
          <span class="prob-card-name">${esc(card.name)}</span>
          <span class="prob-card-sub">${esc(subtitle)}${card.code ? ` · ${esc(card.code)}` : ''}</span>
        </div>
        <span class="prob-card-count">${K}x${energy ? ' · faixa antiga' : ''}</span>
      </div>
      <div class="prob-section-label">🤚 Mão inicial (${HAND} cartas)</div>
      ${rows}
      <div class="prob-section-label">🏆 Prêmios (${PRIZE} cartas)</div>
      ${prizeRows}
      <div class="prob-section-label">🃏 Próxima compra (deck de ${deckAfterSetup})${oneIn}</div>
      ${drawRow}
    </div>`;
  }
  probList.innerHTML = `<button class="an-go" onclick="goToAnalysis()">🧠 Analisar o deck: equilíbrio, fraquezas e sugestões →</button>` + html;
}
function goToAnalysis() {
  if (window.matchMedia('(max-width: 860px)').matches) mobileView('stats');
  switchTab('analysis', document.getElementById('analysisTabBtn'));
  runAnalysis();
}

// ── SIMULATOR ──────────────────────────────────────────────
function buildDeckArray() {
  const arr = [];
  for (const { card, count } of Object.values(deck)) {
    for (let i = 0; i < count; i++) arr.push({ ...card });
  }
  return arr;
}
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function simStart() {
  const total = totalCards();
  if (total < 7) { toast('Precisa de pelo menos 7 cartas para simular!'); return; }
  const all = shuffle(buildDeckArray());
  simState = {
    active: true,
    deck: all.slice(13),
    hand: all.slice(6, 13),
    prizes: all.slice(0, 6),
    turn: 1
  };
  updateSimUI();
}
function simDraw() {
  if (!simState.active) { toast('Inicie o jogo primeiro!'); return; }
  if (!simState.deck.length) { toast('Deck vazio! Você perdeu!'); return; }
  const drawn = simState.deck.shift();
  simState.hand.push(drawn);
  simState.turn++;
  updateSimUI();
  toast(`Comprou: ${drawn.name}`);
}
function simReset() {
  simState = { active: false, deck: [], hand: [], prizes: [], turn: 0 };
  updateSimUI();
}

function updateSimUI() {
  const { active, deck: sd, hand, prizes, turn } = simState;
  document.getElementById('simDeckNum').textContent = active ? sd.length : '—';
  document.getElementById('simHandNum').textContent = active ? hand.length : '—';
  document.getElementById('simTurnNum').textContent = active ? turn : '—';
  document.getElementById('simPrizesLabel').textContent = active
    ? `${prizes.length} cartas viradas (ocultas)`
    : '— cartas viradas (ocultas)';

  const handEl = document.getElementById('simHand');
  if (active && hand.length) {
    handEl.innerHTML = hand.map(c => `
      <div class="sim-chip">
        ${c.images?.small ? `<img src="${esc(c.images.small)}" alt="${esc(c.name)}" onerror="this.style.display='none'">` : ''}
        <span>${esc(c.name)}</span>
      </div>`).join('');
  } else if (active) {
    handEl.innerHTML = '<span style="color:var(--fg-muted);font-size:.72rem;">Mão vazia</span>';
  } else {
    handEl.innerHTML = '<span style="color:var(--fg-muted);font-size:.72rem;">Inicie o jogo para ver sua mão</span>';
  }

  updateSimProbs();
}

function updateSimProbs() {
  const el = document.getElementById('simProbs');
  if (!simState.active) {
    el.innerHTML = '<span style="color:var(--fg-muted);font-size:.72rem;">Inicie o jogo para ver as probabilidades</span>';
    return;
  }
  const remaining = simState.deck;
  const N = remaining.length;
  if (!N) { el.innerHTML = '<span style="color:var(--red);font-size:.72rem;">Deck vazio!</span>'; return; }

  // Count by id
  const counts = {};
  for (const c of remaining) {
    if (!counts[c.id]) counts[c.id] = { card: c, n: 0 };
    counts[c.id].n++;
  }
  const sorted = Object.values(counts).sort((a,b) => b.n - a.n);
  el.innerHTML = sorted.map(({ card, n }) => {
    const p = n / N;
    const pct = (p * 100).toFixed(1);
    const energy = card.supertype === 'Energy';
    // Máximo possível agora: 4 cópias no deck restante
    // Por compra: comparado ao máximo de 4 cópias no deck restante
    // (4 restantes = Bom, 3 = Médio, 1–2 = Baixo). Energia mantém a faixa antiga.
    const band = n >= MAX_COPIES ? 'good' : n === 3 ? 'mid' : 'low';
    const col = energy ? probColor(p) : BANDS[band].color;
    const width = energy ? p * 100 : Math.min(1, n / MAX_COPIES) * 100;
    return `<div class="prob-row" style="margin-bottom:.3rem;" title="1 em ${(1 / p).toFixed(1)}">
      <span class="prob-row-label sim-label">${thumbHTML(card, 'sim-thumb')}<span>${esc(card.name)} (${n})</span></span>
      <div class="prob-bar-track">
        <div class="prob-bar-fill" style="width:${width.toFixed(1)}%;background:${col}"></div>
      </div>
      <span class="prob-row-pct" style="color:${col}">${pct}%</span>
    </div>`;
  }).join('');
}

// ── UI HELPERS ─────────────────────────────────────────────
function switchTab(tab, btn) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
  btn.classList.add('active');
  document.getElementById(`${tab}Pane`).classList.add('active');
}

let toastTimer = null;
function toast(msg) {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();
  clearTimeout(toastTimer);
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  toastTimer = setTimeout(() => el.remove(), 2600);
}

function toggleTheme() {
  const root = document.documentElement;
  const current = root.getAttribute('data-theme');
  if (current === 'light') {
    root.removeAttribute('data-theme');
    document.querySelector('.theme-btn').textContent = '🌙';
  } else if (!current) {
    root.setAttribute('data-theme', 'light');
    document.querySelector('.theme-btn').textContent = '☀️';
  } else {
    root.removeAttribute('data-theme');
    document.querySelector('.theme-btn').textContent = '🌙';
  }
}

// ── NAVEGAÇÃO MOBILE ───────────────────────────────────────
// No celular só um painel aparece por vez; a barra inferior troca entre eles.
const PANEL_IDS = { search: 'panelSearch', deck: 'panelDeck', stats: 'panelStats' };
function mobileView(view) {
  for (const [k, id] of Object.entries(PANEL_IDS)) {
    document.getElementById(id).classList.toggle('m-active', k === view);
  }
  document.querySelectorAll('.mnav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  try { localStorage.setItem('pkmDeckBuilder.mview', view); } catch (e) {}
  document.getElementById(PANEL_IDS[view]).scrollTop = 0;
}
function initMobileView() {
  let v = null;
  try { v = localStorage.getItem('pkmDeckBuilder.mview'); } catch (e) {}
  if (!PANEL_IDS[v]) v = totalCards() ? 'deck' : 'search';
  mobileView(v);
}

// ── INIT ───────────────────────────────────────────────────
loadDeck();
renderDeck();
initMobileView();
