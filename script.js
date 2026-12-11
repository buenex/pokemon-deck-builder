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
function maxAllowed(id, card) {
  const current = deck[id]?.count || 0;
  const room = 60 - (totalCards() - current);
  const cap = isBasicEnergy(card) ? 60 : 4;
  return Math.max(0, Math.min(cap, room));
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
  if (type === 'Trainer') { wrap.style.display = 'none'; return; }
  wrap.style.display = '';
  if (type === 'Pokémon') { label.textContent = 'Pokémon Básico (conta para o mulligan)'; box.checked = true; }
  else { label.textContent = 'Energia Básica (sem limite de 4 cópias)'; box.checked = true; }
}
function addManual() {
  const nameEl = document.getElementById('manName');
  const name = nameEl.value.trim();
  if (!name) { nameEl.focus(); return; }
  const type = document.getElementById('manType').value;
  const basic = type !== 'Trainer' && document.getElementById('manBasic').checked;
  const qty = Math.max(1, parseInt(document.getElementById('manQty').value, 10) || 1);
  const slug = name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-');
  const id = `manual-${type === 'Pokémon' ? 'pkm' : type === 'Trainer' ? 'trn' : 'nrg'}-${basic ? 'b' : 's'}-${slug}`;
  let subtypes;
  if (type === 'Pokémon') subtypes = [basic ? 'Basic' : 'Evolução'];
  else if (type === 'Energy') subtypes = [basic ? 'Basic' : 'Special'];
  else subtypes = ['Treinador'];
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

function deckItemHTML({card, count}) {
  const img = card.images?.small || '';
  const sub = [(card.subtypes || [card.supertype]).filter(Boolean).join(', '), card.code, card.manual ? 'manual' : ''].filter(Boolean).join(' · ');
  const icon = card.supertype === 'Pokémon' ? '⚡' : card.supertype === 'Energy' ? '🔋' : '🃏';
  const id = esc(card.id);
  return `<div class="deck-item">
    ${img ? `<img class="deck-item-img" src="${esc(img)}" alt="${esc(card.name)}" onerror="this.style.display='none'">` : `<div class="deck-item-ph">${icon}</div>`}
    <div class="deck-item-info">
      <div class="deck-item-name" title="${esc(card.name)}">${esc(card.name)}</div>
      <div class="deck-item-sub">${esc(sub)}</div>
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


// ── PROBABILITIES ──────────────────────────────────────────
function probColor(p) {
  if (p >= 0.65) return 'var(--green)';
  if (p >= 0.35) return 'var(--yellow)';
  return 'var(--red)';
}
function probChipClass(p) {
  if (p >= 0.65) return 'chip-green';
  if (p >= 0.35) return 'chip-yellow';
  return 'chip-red';
}
function probLabel(p) {
  if (p >= 0.65) return 'Boa';
  if (p >= 0.35) return 'Ok';
  return 'Baixo';
}

function probRowHTML(label, p, barClass, noChip) {
  const pct = (p * 100).toFixed(1);
  const col = barClass === 'bg-blue' ? 'var(--blue)' : probColor(p);
  const chip = noChip ? '' : `<span class="chip ${probChipClass(p)}" style="margin-left:.3rem">${probLabel(p)}</span>`;
  return `<div class="prob-row">
    <span class="prob-row-label">${label}</span>
    <div class="prob-bar-track">
      <div class="prob-bar-fill ${barClass}" style="width:${pct}%;background:${col}"></div>
    </div>
    <span class="prob-row-pct" style="color:${col}">${pct}%</span>
    ${chip}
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

  // Competitive overview
  const entries = Object.values(deck);
  const pokemonCount = entries.filter(e => e.card.supertype === 'Pokémon').reduce((s,e)=>s+e.count,0);
  const trainerCount = entries.filter(e => e.card.supertype === 'Trainer').reduce((s,e)=>s+e.count,0);
  const energyCount  = entries.filter(e => e.card.supertype === 'Energy').reduce((s,e)=>s+e.count,0);
  const basicPokemonCount = entries
    .filter(e => isBasicPokemon(e.card))
    .reduce((s,e) => s+e.count, 0);
  const pMulligan = N >= 7 ? hyperAtLeast(N, basicPokemonCount, 7, 1) : 0;
  const mulliganRate = 1 - pMulligan;

  document.getElementById('compOverview').style.display = '';
  document.getElementById('compGrid').innerHTML = `
    <div class="comp-stat"><div class="comp-stat-num" style="color:var(--blue)">${pokemonCount}</div><div class="comp-stat-label">Pokémon</div></div>
    <div class="comp-stat"><div class="comp-stat-num" style="color:var(--gold)">${trainerCount}</div><div class="comp-stat-label">Treinadores</div></div>
    <div class="comp-stat"><div class="comp-stat-num" style="color:var(--green)">${energyCount}</div><div class="comp-stat-label">Energia</div></div>
  `;
  const mulClass = mulliganRate < 0.03 ? 'chip-green' : mulliganRate < 0.08 ? 'chip-yellow' : 'chip-red';
  document.getElementById('mulliganRow').innerHTML = `
    <div class="mulligan-row">
      <div>
        <div class="mulligan-label">Taxa de Mulligan</div>
        <div style="font-size:.65rem;color:var(--fg-muted)">P(sem Pokémon básico na mão)</div>
      </div>
      <div style="display:flex;align-items:center;gap:.4rem;">
        <span class="mulligan-val" style="color:${mulliganRate<0.03?'var(--green)':mulliganRate<0.08?'var(--yellow)':'var(--red)'}">${(mulliganRate*100).toFixed(1)}%</span>
        <span class="chip ${mulClass}">${mulliganRate<0.03?'Excelente':mulliganRate<0.08?'Aceitável':'Alto'}</span>
      </div>
    </div>`;
  const basicHandClass = pMulligan >= 0.97 ? 'chip-green' : pMulligan >= 0.92 ? 'chip-yellow' : 'chip-red';
  document.getElementById('basicHandRow').innerHTML = `
    <div class="mulligan-row">
      <div>
        <div class="mulligan-label">Básico na mão inicial</div>
        <div style="font-size:.65rem;color:var(--fg-muted)">${basicPokemonCount} Pokémon básico(s) no deck</div>
      </div>
      <div style="display:flex;align-items:center;gap:.4rem;">
        <span class="mulligan-val" style="color:${pMulligan>=0.97?'var(--green)':pMulligan>=0.92?'var(--yellow)':'var(--red)'}">${(pMulligan*100).toFixed(1)}%</span>
        <span class="chip ${basicHandClass}">${pMulligan>=0.97?'Excelente':pMulligan>=0.92?'Ok':'Risco'}</span>
      </div>
    </div>`;

  // Per-card probabilities
  const sorted = [...entries].sort((a,b) => {
    if (a.card.supertype !== b.card.supertype) {
      const order = ['Pokémon','Trainer','Energy'];
      return order.indexOf(a.card.supertype) - order.indexOf(b.card.supertype);
    }
    return b.count - a.count;
  });

  let html = '';
  for (const { card, count: K } of sorted) {
    // For hand: show P(X>=1), P(X>=2), … up to P(X>=K)
    let handRows = '';
    for (let i = 1; i <= K; i++) {
      const p = hyperAtLeast(N, K, HAND, i);
      handRows += probRowHTML(`${i}ª cópia`, p, '', false);
    }
    // For prizes: show P(X>=1), P(X>=2), … up to min(K,PRIZE)
    let prizeRows = '';
    for (let i = 1; i <= Math.min(K, PRIZE); i++) {
      const p = hyperAtLeast(N, K, PRIZE, i);
      prizeRows += probRowHTML(`${i}ª premiada`, p, '', false);
    }
    // Draw rate from deck after setup (remaining cards)
    const deckAfterSetup = N - HAND - PRIZE;
    const drawPct = deckAfterSetup > 0 ? K / N : 0; // expected K in deck / deck size ≈ K/N
    const drawRow = probRowHTML('Por compra', drawPct, 'bg-blue', true);

    html += `<div class="prob-card">
      <div class="prob-card-header">
        <span class="prob-card-name">${esc(card.name)}</span>
        <span class="prob-card-count">${K}x no deck</span>
      </div>
      <div class="prob-section-label">🤚 Mão inicial (${HAND} cartas)</div>
      ${handRows}
      <div class="prob-section-label">🏆 Prêmios (${PRIZE} cartas)</div>
      ${prizeRows}
      <div class="prob-section-label">🃏 Próxima compra (deck de ${deckAfterSetup})</div>
      ${drawRow}
    </div>`;
  }
  probList.innerHTML = html;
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
    const col = probColor(p);
    return `<div class="prob-row" style="margin-bottom:.3rem;">
      <span class="prob-row-label" style="width:120px;font-size:.68rem;">${esc(card.name)} (${n})</span>
      <div class="prob-bar-track">
        <div class="prob-bar-fill bg-blue" style="width:${pct}%;background:${col}"></div>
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
  document.getElementById(tab === 'probs' ? 'probsPane' : 'simPane').classList.add('active');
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

// ── INIT ───────────────────────────────────────────────────
loadDeck();
renderDeck();
