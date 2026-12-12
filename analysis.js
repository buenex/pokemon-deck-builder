// ═══════════════════════════════════════════════════════════
//  ANÁLISE DO DECK (por regras — roda no navegador, sem custo)
//  Usa os dados completos das cartas no TCGdex (em inglês):
//  HP, tipos, fraquezas, recuo, ataques, habilidades, textos
//  e legalidade por formato. Depende de funções do script.js.
// ═══════════════════════════════════════════════════════════

const TYPE_PT = {
  Grass: 'Planta', Fire: 'Fogo', Water: 'Água', Lightning: 'Elétrico',
  Psychic: 'Psíquico', Fighting: 'Luta', Darkness: 'Escuridão', Metal: 'Metal',
  Fairy: 'Fada', Dragon: 'Dragão', Colorless: 'Incolor'
};
const ENERGY_SYMBOL = { G: 'Grass', R: 'Fire', W: 'Water', L: 'Lightning', P: 'Psychic', F: 'Fighting', D: 'Darkness', M: 'Metal', Y: 'Fairy', N: 'Dragon', C: 'Colorless' };
const ENERGY_WORDS = {
  Grass: ['grass', 'planta'], Fire: ['fire', 'fogo'], Water: ['water', 'agua'],
  Lightning: ['lightning', 'eletrica', 'raio'], Psychic: ['psychic', 'psiquica'],
  Fighting: ['fighting', 'luta'], Darkness: ['darkness', 'escuridao', 'noturna'],
  Metal: ['metal'], Fairy: ['fairy', 'fada']
};
const FORMAT_LABEL = { standard: 'Standard', expanded: 'Expanded', unlimited: 'Sem restrição' };
const typePT = t => TYPE_PT[t] || t;

// ── Cache de detalhes (persistido) ─────────────────────────
const DETAILS_KEY = 'pkmDeckBuilder.details.v1';
const LEGAL_KEY = 'pkmDeckBuilder.legal.v1';
const LEGAL_TTL = 7 * 24 * 3600 * 1000;   // revalida legalidade a cada 7 dias
function loadJSON(k) { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch (e) { return {}; } }
function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
const detailsCache = loadJSON(DETAILS_KEY);
const legalCache = loadJSON(LEGAL_KEY);

function compactDetails(d) {
  return {
    id: d.id,
    name: d.name,
    category: d.category,
    hp: d.hp ? Number(d.hp) : null,
    types: d.types || [],
    stage: d.stage || null,
    suffix: d.suffix || null,
    evolveFrom: d.evolveFrom || null,
    weaknesses: (d.weaknesses || []).map(w => w.type),
    resistances: (d.resistances || []).map(r => r.type),
    retreat: d.retreat ?? null,
    attacks: (d.attacks || []).map(a => ({ name: a.name, cost: a.cost || [], damage: a.damage ?? '', effect: a.effect || '' })),
    abilities: (d.abilities || []).map(a => ({ name: a.name, effect: a.effect || '' })),
    effect: d.effect || '',
    trainerType: d.trainerType || null,
    energyType: d.energyType || null,
    legal: d.legal || null,
    regulationMark: d.regulationMark || null,
    image: d.image || null
  };
}
function basicEnergyType(name) {
  const m = String(name).match(/\{([A-Z])\}/);
  if (m) return ENERGY_SYMBOL[m[1]] || null;
  const n = nameKey(name);
  for (const [type, words] of Object.entries(ENERGY_WORDS)) {
    if (words.some(w => new RegExp(`\\b${w}\\b`).test(n))) return type;
  }
  return null;
}

async function fetchDetailsById(id) {
  const r = await fetch(`${TCGDEX_EN}/cards/${encodeURIComponent(id)}`);
  if (!r.ok) return null;
  return compactDetails(await r.json());
}
// Resolve os detalhes em inglês de uma carta do deck
async function resolveEntry(entry) {
  const c = entry.card;
  if (detailsCache[c.id]) return detailsCache[c.id];
  let d = null;
  if (isBasicEnergy(c)) {
    d = { name: c.name, category: 'Energy', energyType: 'Normal', provides: basicEnergyType(c.name), legal: { standard: true, expanded: true } };
  } else {
    const ids = [c.tcgdexId, (!c.manual && !String(c.id).startsWith('live-')) ? c.id : null].filter(Boolean);
    for (const id of ids) {
      try { d = await fetchDetailsById(id); } catch (e) {}
      if (d) break;
    }
    if (!d) {
      try { const raw = await lookupLiveCard(c.name, c.liveNum); if (raw) d = compactDetails(raw); } catch (e) {}
    }
  }
  if (d) { detailsCache[c.id] = d; saveJSON(DETAILS_KEY, detailsCache); }
  return d;
}

// Procura uma impressão legal da carta no formato (reimpressões contam)
async function legalPrint(name, format) {
  const ck = `${format}|${nameKey(name)}`;
  const hit = legalCache[ck];
  if (hit && Date.now() - hit.t < LEGAL_TTL) return hit.d;
  let result = null;
  try {
    const params = new URLSearchParams({ name: `eq:${name}`, 'pagination:page': '1', 'pagination:itemsPerPage': '80' });
    const r = await fetch(`${TCGDEX_EN}/cards?${params}`);
    if (r.ok) {
      let list = await r.json();
      list = (Array.isArray(list) ? list : []).filter(c => nameKey(c.name) === nameKey(name));
      for (const b of list.slice(-4).reverse()) {
        const d = await fetchDetailsById(b.id);
        if (d && (format === 'unlimited' || d.legal?.[format])) { result = d; break; }
      }
    }
  } catch (e) { return null; }   // erro de rede: não grava no cache
  legalCache[ck] = { t: Date.now(), d: result };
  saveJSON(LEGAL_KEY, legalCache);
  return result;
}

async function pool(items, limit, fn) {
  let i = 0;
  const run = async () => { while (i < items.length) { const idx = i++; await fn(items[idx], idx); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}

// ── Funções (papéis) detectadas pelo texto das cartas ──────
const ROLES = {
  draw:         { label: 'Compra de cartas', re: /\bdraws? (\d+|a|an|that many|cards?|until)\b/i },
  searchPokemon:{ label: 'Busca de Pokémon', re: /search your deck for [^.]{0,60}pok[eé]mon/i },
  searchTrainer:{ label: 'Busca de Treinador', re: /search your deck for [^.]{0,40}(trainer|item|supporter|tool|stadium)/i },
  gust:         { label: 'Puxar Pokémon do oponente (gust)', re: /switch (in )?1 of your opponent's benched pok[eé]mon|opponent's benched pok[eé]mon .{0,30}(to|into) the active spot/i },
  switch:       { label: 'Troca / recuo', re: /switch your active pok[eé]mon with 1 of your benched|has no retreat cost|retreat cost .{0,25}(less|is 0)|switch (it|this pok[eé]mon) with 1 of your benched|move your active pok[eé]mon to your bench/i },
  recovery:     { label: 'Recuperação do descarte', re: /from your discard pile into your (hand|deck)|from your discard pile .{0,40}(hand|deck)/i },
  energyAccel:  { label: 'Busca / aceleração de energia', re: /attach (up to \d+ |a |an |\d+ )?[^.]{0,40}energy[^.]{0,30} from your (deck|discard pile)|search your deck for [^.]{0,40}energy/i },
  disruption:   { label: 'Disrupção', re: /(each player|your opponent) shuffles (their|his or her) hand|your opponent discards|discard (an|1) energy from (1 of )?your opponent|opponent reveals their hand/i },
  evolution:    { label: 'Aceleração de evolução', re: /rare candy|skipping the stage 1|evolve .{0,40}(right away|during your first turn)|search your deck for a card that evolves/i },
  heal:         { label: 'Cura', re: /\bheal (\d+|all)/i }
};
function cardText(d) {
  return [d.effect, ...(d.abilities || []).map(a => a.effect)].filter(Boolean).join(' ');
}
function rolesOf(d, name) {
  const txt = cardText(d);
  const found = Object.keys(ROLES).filter(k => ROLES[k].re.test(txt));
  if (/^rare candy$/i.test(name || d.name || '')) found.push('evolution');
  return [...new Set(found)];
}

// Cartas conhecidas por função (a legalidade é conferida no TCGdex)
const STAPLES = {
  draw:          ["Professor's Research", 'Iono', "Lillie's Determination", 'Judge', 'Bibarel', 'Dudunsparce', 'Fezandipiti ex', 'Marnie', 'N'],
  searchPokemon: ['Ultra Ball', 'Nest Ball', 'Buddy-Buddy Poffin', 'Level Ball', 'Great Ball', 'Quick Ball', 'Poké Pad'],
  gust:          ["Boss's Orders", 'Prime Catcher', 'Counter Catcher', 'Pokémon Catcher', 'Lysandre'],
  switch:        ['Switch', 'Switch Cart', 'Escape Rope', 'Rescue Board', 'Air Balloon', 'Float Stone', 'Jet Energy'],
  recovery:      ['Night Stretcher', 'Super Rod', 'Energy Retrieval', 'Ordinary Rod', 'Pal Pad'],
  energyAccel:   ['Earthen Vessel', 'Energy Search', 'Superior Energy Retrieval', 'Crispin', 'Energy Retrieval'],
  evolution:     ['Rare Candy'],
  stadium:       ['Area Zero Underdepths', 'Artazon', 'Jamming Tower', "Team Rocket's Watchtower", 'Path to the Peak']
};

// ── Helpers de jogo ───────────────────────────────────────
const isRuleBox = (name, d) => /\b(ex|EX|GX|V|VMAX|VSTAR|V-UNION)$/.test(String(name).trim()) || /^(ex|EX|GX|V|VMAX|VSTAR)$/.test(d?.suffix || '');
const prizeValue = (name, d) => /\b(VMAX|V-UNION)$/.test(name) ? 3 : isRuleBox(name, d) ? 2 : 1;
function bestAttack(d) {
  let best = null;
  for (const a of d.attacks || []) {
    const dmg = parseInt(String(a.damage).replace(/[^\d]/g, ''), 10) || 0;
    const variable = /[+×x*]/.test(String(a.damage));
    if (!best || dmg > best.dmg) best = { ...a, dmg, variable };
  }
  return best;
}
function stageNum(d) {
  const s = norm(d.stage || '');
  if (s.startsWith('stage2') || s === 'stage 2') return 2;
  if (s.startsWith('stage1') || s === 'stage 1') return 1;
  if (/vmax|vstar|break|mega|level/.test(s)) return 1;
  return 0;
}

// ═══════════════════════════════════════════════════════════
//  ANÁLISE PRINCIPAL
// ═══════════════════════════════════════════════════════════
let analysisRunning = false;

async function runAnalysis() {
  if (analysisRunning) return;
  const N = totalCards();
  const out = document.getElementById('analysisOut');
  if (!N) { out.innerHTML = `<div class="empty">Adicione cartas ao deck primeiro.</div>`; return; }
  const format = document.getElementById('formatSelect').value;
  saveJSON('pkmDeckBuilder.format', { v: format });
  analysisRunning = true;
  const btn = document.getElementById('analyzeBtn');
  btn.disabled = true;

  const entries = Object.values(deck);
  let done = 0;
  const progress = () => out.innerHTML = `<div class="loading">🔎 Lendo os dados das cartas… ${done}/${entries.length}</div>`;
  progress();
  const resolved = [];
  await pool(entries, 6, async (e, i) => { resolved[i] = { ...e, d: await resolveEntry(e) }; done++; progress(); });

  out.innerHTML = `<div class="loading">⚖️ Analisando e verificando legalidade (${FORMAT_LABEL[format]})…</div>`;
  const A = analyze(resolved, N, format);

  // Legalidade das cartas do deck (considera reimpressões)
  if (format !== 'unlimited') {
    const suspects = resolved.filter(r => r.d && r.d.category !== 'Energy' && r.d.legal && !r.d.legal[format]);
    await pool(suspects, 4, async r => {
      const lp = await legalPrint(r.d.name, format);
      if (!lp) A.illegal.push(r.card.name);
    });
    if (A.illegal.length) A.issues.unshift({ sev: 'high', area: 'Formato',
      text: `Cartas não legais no ${FORMAT_LABEL[format]}: ${[...new Set(A.illegal)].join(', ')}.` });
  }

  // Sugestões de cartas para as lacunas
  await buildSuggestions(A, format);

  renderAnalysis(A, format);
  analysisRunning = false;
  btn.disabled = false;
}

function analyze(resolved, N, format) {
  const A = { issues: [], strengths: [], weakAgainst: [], roles: {}, missing: [], unknown: [], illegal: [], stats: {}, suggestions: [] };
  const add = (list, sev, area, text) => list.push({ sev, area, text });

  const known = resolved.filter(r => r.d);
  A.unknown = resolved.filter(r => !r.d).map(r => r.card.name);
  const pokes = known.filter(r => r.card.supertype === 'Pokémon' || r.d.category === 'Pokemon');
  const trainers = known.filter(r => r.card.supertype === 'Trainer' || r.d.category === 'Trainer');
  const energies = resolved.filter(r => r.card.supertype === 'Energy');
  const cnt = list => list.reduce((s, r) => s + r.count, 0);
  const pokeCount = cnt(resolved.filter(r => r.card.supertype === 'Pokémon'));
  const trainerCount = cnt(resolved.filter(r => r.card.supertype === 'Trainer'));
  const energyCount = cnt(energies);
  const basicCount = cnt(resolved.filter(r => isBasicPokemon(r.card)));
  const supporterCount = cnt(resolved.filter(r => isSupporter(r.card) || /supporter/i.test(r.d?.trainerType || '')));
  A.stats = { N, pokeCount, trainerCount, energyCount, basicCount, supporterCount };

  // ── 1. Contagem e consistência ──
  if (N !== 60) add(A.issues, 'high', 'Deck', `O deck tem ${N} cartas — um deck de torneio precisa de exatamente 60.`);
  const mull = N >= 7 ? 1 - hyperAtLeast(N, basicCount, 7, 1) : 1;
  const p2b = N >= 7 ? hyperAtLeast(N, basicCount, 7, 2) : 0;
  if (mull > MULLIGAN[1]) add(A.issues, 'high', 'Consistência', `Mulligan alto (${pct(mull)}) com ${basicCount} Pokémon básicos. Só mais Pokémon básicos reduzem o mulligan (cartas de busca não ajudam na mão inicial).`);
  else if (mull > MULLIGAN[0]) add(A.issues, 'low', 'Consistência', `Mulligan de ${pct(mull)} — aceitável, mas pode melhorar com 1–2 básicos a mais.`);
  else add(A.strengths, 'good', 'Consistência', `Mulligan baixo (${pct(mull)}).`);
  if (p2b < THRESHOLDS.basics2[1]) add(A.issues, 'med', 'Consistência', `Só ${pct(p2b)} de chance de abrir com 2+ básicos — o banco tende a demorar a montar.`);

  // ── 2. Funções presentes ──
  for (const r of known) {
    for (const role of rolesOf(r.d, r.card.name)) A.roles[role] = (A.roles[role] || 0) + r.count;
  }
  const stadiums = cnt(trainers.filter(r => /stadium|est[aá]dio/i.test(r.d.trainerType || '')));
  const tools = cnt(trainers.filter(r => /tool|ferramenta/i.test(r.d.trainerType || '')));
  const items = cnt(trainers.filter(r => /^item/i.test(r.d.trainerType || '')));
  A.roles.stadium = stadiums;
  const R = k => A.roles[k] || 0;

  const pSup = hyperAtLeast(N, supporterCount, 7, 1);
  if (supporterCount && pSup < THRESHOLDS.supporter[1]) add(A.issues, 'med', 'Consistência', `${supporterCount} apoiadores: só ${pct(pSup)} de chance de ter um na mão inicial.`);
  if (R('draw') < 4) { add(A.issues, R('draw') < 2 ? 'high' : 'med', 'Consistência', `Pouca compra de cartas (${R('draw')} carta(s) com efeito de compra).`); A.missing.push('draw'); }
  else add(A.strengths, 'good', 'Consistência', `Boa base de compra (${R('draw')} cartas que compram).`);
  if (R('searchPokemon') < 4) { add(A.issues, R('searchPokemon') < 2 ? 'high' : 'med', 'Consistência', `Pouca busca de Pokémon (${R('searchPokemon')}).`); A.missing.push('searchPokemon'); }
  else add(A.strengths, 'good', 'Consistência', `Busca de Pokémon sólida (${R('searchPokemon')} cartas).`);
  if (R('gust') < 2) { add(A.issues, R('gust') === 0 ? 'high' : 'low', 'Controle', R('gust') === 0 ? 'Nenhuma carta para puxar o Pokémon do banco do oponente (ex.: Boss\'s Orders) — difícil fechar o jogo.' : 'Só 1 carta de gust; 2+ dá mais controle sobre os prêmios.'); A.missing.push('gust'); }
  if (R('recovery') < 1) { add(A.issues, 'low', 'Recursos', 'Nenhuma recuperação do descarte (ex.: Night Stretcher, Super Rod).'); A.missing.push('recovery'); }
  if (R('disruption') >= 2) add(A.strengths, 'good', 'Controle', `Tem disrupção (${R('disruption')} cartas que atrapalham a mão/energia do oponente).`);
  if (stadiums === 0) { add(A.issues, 'low', 'Controle', 'Nenhum Estádio — o oponente controla o estádio em jogo livremente.'); A.missing.push('stadium'); }

  // ── 3. Recuo ──
  const retreats = pokes.filter(r => r.d.retreat != null);
  const avgRetreat = retreats.length ? retreats.reduce((s, r) => s + r.d.retreat * r.count, 0) / cnt(retreats) : 0;
  const heavy = retreats.filter(r => r.d.retreat >= 3).map(r => r.card.name);
  if (R('switch') === 0 && (avgRetreat >= 2 || heavy.length)) { add(A.issues, 'high', 'Mobilidade', `Recuo médio ${avgRetreat.toFixed(1)}${heavy.length ? ` (pesados: ${[...new Set(heavy)].join(', ')})` : ''} e nenhuma carta de troca.`); A.missing.push('switch'); }
  else if (R('switch') < 2 && avgRetreat >= 2) { add(A.issues, 'med', 'Mobilidade', `Recuo médio ${avgRetreat.toFixed(1)} com só ${R('switch')} carta(s) de troca.`); A.missing.push('switch'); }
  else if (R('switch') >= 3) add(A.strengths, 'good', 'Mobilidade', `Boa mobilidade (${R('switch')} cartas de troca, recuo médio ${avgRetreat.toFixed(1)}).`);
  else if (avgRetreat <= 1.5) add(A.strengths, 'good', 'Mobilidade', `Recuo baixo (média ${avgRetreat.toFixed(1)}) — dá para recuar sem cartas de troca.`);

  // ── 4. Linhas de evolução ──
  const byName = {};
  for (const r of pokes) { const k = nameKey(r.d.name); byName[k] = (byName[k] || 0) + r.count; }
  const candy = R('evolution');
  let hasStage2 = false;
  for (const r of pokes) {
    const st = stageNum(r.d);
    if (!st || !r.d.evolveFrom) continue;
    if (st === 2) hasStage2 = true;
    const pre = byName[nameKey(r.d.evolveFrom)] || 0;
    if (!pre && !(st === 2 && candy)) add(A.issues, 'high', 'Evolução', `${r.card.name} evolui de ${r.d.evolveFrom}, que não está no deck.`);
    else if (st === 1 && pre < r.count) add(A.issues, 'med', 'Evolução', `${r.count}× ${r.card.name} para só ${pre}× ${r.d.evolveFrom} — a linha está invertida.`);
    else if (st === 2 && pre + candy < r.count) add(A.issues, 'med', 'Evolução', `${r.count}× ${r.card.name} com só ${pre}× ${r.d.evolveFrom} e ${candy} Rare Candy.`);
  }
  if (hasStage2 && candy < 2) { add(A.issues, candy ? 'med' : 'high', 'Evolução', `Há Estágio 2 com ${candy} Rare Candy — evoluir vai ser lento.`); A.missing.push('evolution'); }
  else if (hasStage2) add(A.strengths, 'good', 'Evolução', `Estágio 2 com suporte (${candy} carta(s) de aceleração de evolução).`);

  // ── 5. Atacantes e dano ──
  const withAtk = pokes.map(r => ({ ...r, best: bestAttack(r.d) })).filter(r => r.best && r.best.dmg > 0);
  // Pokémon de suporte (habilidade de compra/busca/energia e dano menor que o topo) não contam como atacantes
  const topDmg = withAtk.reduce((m, r) => Math.max(m, r.best.dmg), 0);
  const isSupport = r => (r.d.abilities || []).length && r.best.dmg < topDmg
    && /draw|search your deck|attach|put .* into your hand/i.test((r.d.abilities || []).map(a => a.effect).join(' '));
  A.support = withAtk.filter(isSupport).map(r => r.card.name);
  let attackers = withAtk.filter(r => r.best.dmg >= 120 && !isSupport(r));
  if (!attackers.length) attackers = [...withAtk].filter(r => !isSupport(r)).sort((a, b) => b.best.dmg - a.best.dmg).slice(0, 2);
  if (!attackers.length) attackers = [...withAtk].sort((a, b) => b.best.dmg - a.best.dmg).slice(0, 1);
  const maxHit = attackers.reduce((m, r) => r.best.dmg > m.best.dmg ? r : m, attackers[0] || { best: { dmg: 0 } });
  if (!attackers.length) add(A.issues, 'high', 'Ataque', 'Nenhum Pokémon com ataque de dano identificado.');
  else {
    const dmg = maxHit.best.dmg;
    const v = maxHit.best.variable ? '+' : '';
    if (dmg >= 300) add(A.strengths, 'good', 'Ataque', `${maxHit.card.name} bate ${dmg}${v} (${maxHit.best.name}) — nocauteia a maioria dos Pokémon ex/Estágio 2 em 1 golpe.`);
    else if (dmg >= 220) add(A.strengths, 'good', 'Ataque', `${maxHit.card.name} bate ${dmg}${v} — nocauteia básicos ex/V em 1 golpe.`);
    else if (maxHit.best.variable) add(A.issues, 'low', 'Ataque', `Dano base de ${dmg}+ (${maxHit.card.name}, ${maxHit.best.name}) — o golpe cresce com o efeito do ataque; confira se chega aos ~300 para nocautear ex grandes.`);
    else add(A.issues, 'med', 'Ataque', `Dano máximo de ${dmg} (${maxHit.card.name}) — precisa de 2 golpes para derrubar a maioria dos ex.`);
    const lines = new Set(attackers.map(r => nameKey(r.d.name)));
    if (lines.size >= 3) add(A.strengths, 'good', 'Ataque', `Atacantes variados (${lines.size} opções): o deck não depende de uma só carta.`);
    else if (lines.size === 1) add(A.issues, 'med', 'Ataque', `Só um atacante principal (${attackers[0].card.name}) — se ele cair nos prêmios ou for nocauteado, o plano trava.`);
  }

  // ── 6. Energia ──
  const provided = new Set(energies.map(r => r.d?.provides || basicEnergyType(r.card.name)).filter(Boolean));
  const specialCount = cnt(energies.filter(r => !isBasicEnergy(r.card)));
  const needed = {};
  for (const r of attackers) for (const t of r.best.cost) if (t !== 'Colorless') needed[t] = true;
  const missingTypes = Object.keys(needed).filter(t => !provided.has(t));
  if (missingTypes.length && !specialCount) add(A.issues, 'high', 'Energia', `Ataques pedem energia ${missingTypes.map(typePT).join(', ')}, mas o deck não tem essa energia.`);
  else if (missingTypes.length) add(A.issues, 'low', 'Energia', `Ataques pedem ${missingTypes.map(typePT).join(', ')} sem energia básica desse tipo — depende das energias especiais.`);
  const avgCost = attackers.length ? attackers.reduce((s, r) => s + r.best.cost.length, 0) / attackers.length : 0;
  if (attackers.length && avgCost >= 3 && R('energyAccel') < 2) { add(A.issues, 'med', 'Energia', `Atacantes precisam em média de ${avgCost.toFixed(1)} energias e há pouca aceleração (${R('energyAccel')}).`); A.missing.push('energyAccel'); }
  else if (R('energyAccel') >= 3) add(A.strengths, 'good', 'Energia', `Boa busca/aceleração de energia (${R('energyAccel')} cartas).`);
  if (energyCount && attackers.length && avgCost <= 2 && energyCount >= 14) add(A.issues, 'low', 'Energia', `${energyCount} energias para ataques de ~${avgCost.toFixed(1)} energia — dá para cortar algumas por consistência.`);

  // ── 7. Contra o que o deck é fraco ──
  const weakCount = {};
  for (const r of pokes) for (const w of r.d.weaknesses || []) weakCount[w] = (weakCount[w] || 0) + r.count;
  const totalPokes = cnt(pokes) || 1;
  const [topWeak, topN] = Object.entries(weakCount).sort((a, b) => b[1] - a[1])[0] || [];
  const atkWeak = attackers.length && attackers.every(r => (r.d.weaknesses || []).includes(attackers[0].d.weaknesses?.[0])) ? attackers[0].d.weaknesses?.[0] : null;
  if (atkWeak) add(A.weakAgainst, attackers.length > 1 ? 'high' : 'med', 'Fraqueza', attackers.length > 1
    ? `Decks do tipo ${typePT(atkWeak)}: todos os atacantes principais têm fraqueza a ${typePT(atkWeak)} (dano em dobro).`
    : `Decks do tipo ${typePT(atkWeak)}: seu atacante principal tem fraqueza a ${typePT(atkWeak)} (dano em dobro).`);
  else if (topWeak && topN / totalPokes >= 0.6) add(A.weakAgainst, 'med', 'Fraqueza', `Decks do tipo ${typePT(topWeak)}: ${Math.round(100 * topN / totalPokes)}% dos seus Pokémon são fracos a ${typePT(topWeak)}.`);
  else if (topWeak) add(A.strengths, 'good', 'Fraqueza', 'Fraquezas espalhadas entre tipos diferentes — nenhum tipo domina o confronto.');

  const ruleBoxAtk = attackers.filter(r => isRuleBox(r.card.name, r.d));
  if (attackers.length && ruleBoxAtk.length === attackers.length) add(A.weakAgainst, 'med', 'Prêmios', 'Decks de atacantes de 1 prêmio: todos os seus atacantes entregam 2+ prêmios, então a troca de prêmios fica desfavorável.');
  else if (attackers.length && !ruleBoxAtk.length) add(A.strengths, 'good', 'Prêmios', 'Atacantes de 1 prêmio: o oponente precisa de 6 nocautes para vencer.');

  const abilityCopies = cnt(pokes.filter(r => (r.d.abilities || []).length));
  const ruleBoxAbility = cnt(pokes.filter(r => (r.d.abilities || []).length && isRuleBox(r.card.name, r.d)));
  if (abilityCopies >= 6) add(A.weakAgainst, ruleBoxAbility >= 4 ? 'high' : 'med', 'Habilidades', `Bloqueio de habilidades (ex.: Path to the Peak, Pokémon com trava de habilidade): ${abilityCopies} Pokémon do deck dependem de habilidades.`);
  if (items >= 20) add(A.weakAgainst, 'med', 'Itens', `Bloqueio de Itens: o deck tem ${items} Itens.`);
  if (tools >= 4) add(A.weakAgainst, 'low', 'Ferramentas', `Remoção de ferramentas: ${tools} Ferramentas no deck.`);
  if (specialCount >= 4) add(A.weakAgainst, 'med', 'Energia', `Remoção/bloqueio de energia especial (ex.: Enhanced Hammer): ${specialCount} energias especiais.`);
  const fragile = cnt(pokes.filter(r => stageNum(r.d) === 0 && r.d.hp && r.d.hp <= 70));
  if (fragile >= 4) add(A.weakAgainst, 'med', 'Início de jogo', `Decks agressivos e de dano espalhado: ${fragile} básicos com 70 HP ou menos podem ser nocauteados cedo.`);
  if (hasStage2 && attackers.some(r => stageNum(r.d) === 2)) add(A.weakAgainst, 'low', 'Velocidade', 'Decks rápidos (básicos que atacam no turno 2): o atacante principal é Estágio 2 e leva tempo para entrar.');

  // Pontuação
  const W = { high: 15, med: 8, low: 3 };
  const penalty = [...A.issues, ...A.weakAgainst.map(w => ({ ...w, sev: w.sev === 'high' ? 'med' : 'low' }))]
    .reduce((s, i) => s + (W[i.sev] || 0), 0);
  A.score = Math.max(0, Math.min(100, 100 - penalty));
  A.attackers = [...new Set(attackers.map(r => r.card.name))];
  A.missing = [...new Set(A.missing)];
  return A;
}
function pct(p) { return `${(p * 100).toFixed(1)}%`; }

async function buildSuggestions(A, format) {
  const inDeck = new Set(Object.values(deck).map(e => nameKey(e.card.name)));
  for (const e of Object.values(deck)) if (detailsCache[e.card.id]) inDeck.add(nameKey(detailsCache[e.card.id].name));
  const groups = [];
  for (const role of A.missing) {
    const names = (STAPLES[role] || []).filter(n => !inDeck.has(nameKey(n)));
    if (names.length) groups.push({ role, names });
  }
  const label = r => r === 'stadium' ? 'Estádio' : ROLES[r]?.label || r;
  const jobs = groups.flatMap(g => g.names.map(n => ({ role: g.role, name: n })));
  const found = {};
  await pool(jobs, 4, async j => {
    const d = await legalPrint(j.name, format);
    if (d) (found[j.role] = found[j.role] || []).push(d);
  });
  A.suggestions = groups
    .map(g => ({ role: g.role, label: label(g.role),
      cards: g.names.map(n => (found[g.role] || []).find(d => nameKey(d.name) === nameKey(n))).filter(Boolean).slice(0, 3) }))
    .filter(g => g.cards.length);
}

// ── Renderização ──────────────────────────────────────────
let lastSuggestions = [];
function renderAnalysis(A, format) {
  const out = document.getElementById('analysisOut');
  const verdict = A.score >= 80 ? ['good', 'Equilibrado'] : A.score >= 60 ? ['mid', 'Ajustes recomendados'] : ['low', 'Desequilibrado'];
  const sevOrder = { high: 0, med: 1, low: 2, good: 3 };
  const sevCls = { high: 'sev-high', med: 'sev-med', low: 'sev-low', good: 'sev-good' };
  const list = (items, empty) => items.length
    ? `<ul class="an-list">${[...items].sort((a, b) => sevOrder[a.sev] - sevOrder[b.sev]).map(i =>
        `<li class="${sevCls[i.sev]}"><span class="an-area">${esc(i.area)}</span>${esc(i.text)}</li>`).join('')}</ul>`
    : `<div class="an-empty">${empty}</div>`;

  lastSuggestions = [];
  const sugHTML = A.suggestions.length ? A.suggestions.map(g => `
      <div class="an-sug-group">
        <div class="an-sug-title">${esc(g.label)}</div>
        <div class="an-sug-cards">${g.cards.map(d => {
          const idx = lastSuggestions.push(d) - 1;
          return `<div class="an-sug-card" title="${esc(d.name)}${d.regulationMark ? ' · marca ' + d.regulationMark : ''}">
            ${d.image ? `<img src="${esc(d.image)}/low.webp" alt="" loading="lazy" onerror="this.style.visibility='hidden'">` : '<div class="an-sug-ph">🃏</div>'}
            <span>${esc(d.name)}</span>
            <button onclick="addSuggestion(${idx})" title="Adicionar 1 ao deck">+</button>
          </div>`; }).join('')}</div>
      </div>`).join('')
    : `<div class="an-empty">${A.missing.length ? `Não encontrei sugestões legais no ${FORMAT_LABEL[format]} para as lacunas.` : 'Nenhuma lacuna estrutural encontrada.'}</div>`;

  out.innerHTML = `
    <div class="an-verdict an-${verdict[0]}">
      <div class="an-score">${A.score}</div>
      <div>
        <div class="an-verdict-title">${verdict[1]}</div>
        <div class="an-verdict-sub">${A.stats.pokeCount} Pokémon · ${A.stats.trainerCount} Treinadores · ${A.stats.energyCount} Energias · formato ${FORMAT_LABEL[format]}</div>
        ${A.attackers?.length ? `<div class="an-verdict-sub">Atacantes: ${esc(A.attackers.join(', '))}${A.support?.length ? ` · Suporte: ${esc([...new Set(A.support)].join(', '))}` : ''}</div>` : ''}
      </div>
    </div>
    ${A.unknown.length ? `<div class="an-warn">⚠️ Sem dados de ${A.unknown.length} carta(s) (${esc(A.unknown.join(', '))}). A análise ignora essas cartas — cartas manuais com nome em português costumam não ser encontradas.</div>` : ''}
    <div class="an-section"><div class="an-h">💪 Pontos fortes</div>${list(A.strengths, 'Nenhum destaque identificado.')}</div>
    <div class="an-section"><div class="an-h">🛡️ Contra o que pode ser fraco</div>${list(A.weakAgainst, 'Nenhuma vulnerabilidade clara encontrada.')}</div>
    <div class="an-section"><div class="an-h">⚠️ Pontos de atenção</div>${list(A.issues, 'Nenhum problema encontrado.')}</div>
    <div class="an-section"><div class="an-h">💡 Sugestões de cartas</div>${sugHTML}</div>
    <div class="an-foot">Análise automática por regras, com base nos textos das cartas (TCGdex). Não considera o meta atual nem combos específicos. Sugestões vêm de cartas conhecidas por função, com legalidade conferida no TCGdex.</div>`;
}

function addSuggestion(idx) {
  const d = lastSuggestions[idx];
  if (!d) return;
  const card = normalizeCard(d, null);
  card.tcgdexId = d.id;
  card.code = d.id;
  if (card.images?.small) card.images = { small: `${d.image}/low.webp` };
  detailsCache[card.id] = d; saveJSON(DETAILS_KEY, detailsCache);
  addToDeck(card, 1);
}

// Restaura o formato escolhido
(function initFormat() {
  const f = loadJSON('pkmDeckBuilder.format').v;
  const sel = document.getElementById('formatSelect');
  if (sel && f && FORMAT_LABEL[f]) sel.value = f;
})();
