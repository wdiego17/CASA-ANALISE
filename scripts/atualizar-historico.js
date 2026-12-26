const fs = require('fs');
const path = require('path');

const BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const ARQUIVO_JOGOS = path.join(__dirname, '../data/jogos.json');
const ARQUIVO_HISTORICO = path.join(__dirname, '../data/historico.json');

const LIGAS = [
  'all','eng.1','eng.2','eng.3','esp.1','esp.2',
  'ita.1','ita.2','ger.1','ger.2','fra.1','fra.2',
  'por.1','ned.1','bel.1','tur.1','gre.1','sco.1',
  'usa.1','mex.1','bra.1','bra.2','arg.1','arg.2',
  'chi.1','col.1','uru.1','par.1','per.1','ecu.1',
  'ucl','uefa.europa','uefa.europa.conf',
  'fifa.world','fifa.cwc','fifa.friendly',
  'conmebol.libertadores','conmebol.sudamericana'
];

const pausa = ms => new Promise(r => setTimeout(r, ms));

function normalizar(s) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\b(fc|cf|sc|ac|afc|club|football|deportivo)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

async function buscar(url) {
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 CASA-ANALISE' },
      signal: AbortSignal.timeout(18000)
    });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

function extrairTimes(dados) {
  const saida = [];
  if (!dados) return saida;

  function andar(obj) {
    if (!obj || typeof obj !== 'object') return;

    if (obj.team && obj.team.id) {
      saida.push(obj.team);
    } else if (obj.id && (obj.displayName || obj.name)) {
      saida.push(obj);
    }

    if (Array.isArray(obj)) {
      for (const x of obj) andar(x);
    } else {
      for (const [k, v] of Object.entries(obj)) {
        if (k !== 'links') andar(v);
      }
    }
  }

  andar(dados);
  return saida;
}

function placar(valor) {
  if (valor && typeof valor === 'object') {
    valor = valor.value ?? valor.displayValue ?? valor.score;
  }
  const n = Number(String(valor ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function extrairPartida(e, equipeId) {
  const c = e.competitions?.[0];
  if (!c) return null;

  const competidores = c.competitors || [];
  const casa = competidores.find(x => x.homeAway === 'home');
  const fora = competidores.find(x => x.homeAway === 'away');
  if (!casa || !fora) return null;

  const estado = c.status?.type?.state || e.status?.type?.state;
  if (estado !== 'post') return null;

  const gc = placar(casa.score);
  const gf = placar(fora.score);
  if (gc === null || gf === null) return null;

  const tc = casa.team || {};
  const tf = fora.team || {};

  if (!tc.displayName || !tf.displayName) return null;

  return {
    id: String(e.id || ''),
    casa: tc.displayName,
    fora: tf.displayName,
    golsCasa: gc,
    golsFora: gf,
    campeonato:
      e.season?.name ||
      e.league?.name ||
      e.competitions?.[0]?.series?.name ||
      'Futebol',
    data: e.date || null,
    status: 'Finalizado',
    fonte: 'ESPN'
  };
}

async function executar() {
  console.log('\n========== COLETA GLOBAL ESPN ==========');

  const jogos = JSON.parse(fs.readFileSync(ARQUIVO_JOGOS, 'utf8'));
  const nomes = new Map();

  for (const j of jogos) {
    if (j.casa) nomes.set(normalizar(j.casa), j.casa);
    if (j.fora) nomes.set(normalizar(j.fora), j.fora);
  }

  console.log('Jogos cadastrados:', jogos.length);
  console.log('Times únicos encontrados:', nomes.size);

  const catalogo = new Map();

  console.log('\nBuscando cadastro de equipes nas ligas ESPN...');

  for (const liga of LIGAS) {
    const dados = await buscar(`${BASE}/${liga}/teams?limit=1000`);
    const times = extrairTimes(dados);

    for (const t of times) {
      if (!t.id) continue;

      const nomesTime = [
        t.displayName, t.name, t.shortDisplayName,
        t.abbreviation, t.location, t.nickname
      ].filter(Boolean);

      for (const nome of nomesTime) {
        const chave = normalizar(nome);
        if (chave && !catalogo.has(chave)) {
          catalogo.set(chave, {
            id: String(t.id),
            nome: t.displayName || t.name || nome
          });
        }
      }
    }

    await pausa(120);
  }

  console.log('Nomes/aliases catalogados:', catalogo.size);

  const encontrados = new Map();
  const naoLocalizados = [];

  for (const [chave, nome] of nomes) {
    const time = catalogo.get(chave);

    if (time) {
      encontrados.set(time.id, time);
      console.log('LOCALIZADO:', nome, '->', time.id);
    } else {
      naoLocalizados.push(nome);
      console.log('NÃO LOCALIZADO:', nome);
    }
  }

  const historicoAnterior = fs.existsSync(ARQUIVO_HISTORICO)
    ? JSON.parse(fs.readFileSync(ARQUIVO_HISTORICO, 'utf8'))
    : [];

  const partidas = new Map();

  for (const j of historicoAnterior) {
    if (j.id) partidas.set(String(j.id), j);
  }

  console.log('\nBuscando histórico de', encontrados.size, 'equipes...');

  const lista = [...encontrados.values()];
  let processados = 0;
  let falhas = 0;

  for (let i = 0; i < lista.length; i += 4) {
    const lote = lista.slice(i, i + 4);

    const resultados = await Promise.all(lote.map(async time => {
      const dados = await buscar(
        `${BASE}/all/teams/${time.id}/schedule`
      );

      if (!dados) return { time, eventos: null };

      const eventos = dados.events || dados.items || [];
      return { time, eventos };
    }));

    for (const resultado of resultados) {
      processados++;
      if (!resultado.eventos) {
        falhas++;
        console.log('FALHA:', resultado.time.nome);
        continue;
      }

      let validos = 0;

      for (const evento of resultado.eventos) {
        const partida = extrairPartida(evento, resultado.time.id);
        if (!partida) continue;

        const chave = partida.id ||
          `${partida.data}-${normalizar(partida.casa)}-${normalizar(partida.fora)}`;

        partidas.set(chave, partida);
        validos++;
      }

      console.log(
        resultado.time.nome + ':',
        validos,
        'resultados válidos'
      );
    }

    await pausa(250);
  }

  const resultadoFinal = [...partidas.values()]
    .filter(j =>
      j.casa && j.fora &&
      Number.isFinite(Number(j.golsCasa)) &&
      Number.isFinite(Number(j.golsFora))
    );

  resultadoFinal.sort((a, b) =>
    String(b.data || '').localeCompare(String(a.data || ''))
  );

  const temporario = ARQUIVO_HISTORICO + '.tmp';
  fs.writeFileSync(temporario, JSON.stringify(resultadoFinal, null, 2));
  fs.renameSync(temporario, ARQUIVO_HISTORICO);

  console.log('\n========== RELATÓRIO ==========');
  console.log('Times encontrados:', encontrados.size);
  console.log('Times não localizados:', naoLocalizados.length);
  console.log('Equipes consultadas:', processados);
  console.log('Consultas com falha:', falhas);
  console.log('Histórico total:', resultadoFinal.length);

  if (naoLocalizados.length) {
    console.log('\nTIMES QUE PRECISAM DE IDENTIFICAÇÃO:');
    console.log(naoLocalizados.join('\n'));
  }

  fs.writeFileSync(
    path.join(__dirname, '../data/relatorio-historico.json'),
    JSON.stringify({
      atualizado: new Date().toISOString(),
      jogosCadastrados: jogos.length,
      timesUnicos: nomes.size,
      timesLocalizados: encontrados.size,
      timesNaoLocalizados: naoLocalizados,
      consultasComFalha: falhas,
      totalHistorico: resultadoFinal.length
    }, null, 2)
  );

  console.log('\nHistórico gravado com sucesso.');
}

executar().catch(e => {
  console.error('ERRO NA COLETA:', e.message);
  process.exitCode = 1;
});
