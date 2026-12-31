const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3005;
const DB = path.join(__dirname, 'data', 'jogos.json');
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/soccer/all/scoreboard';

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function readDB() {
  try {
    const d = JSON.parse(fs.readFileSync(DB, 'utf8'));
    return Array.isArray(d) ? d : [];
  } catch {
    return [];
  }
}

function saveDB(data) {
  fs.mkdirSync(path.dirname(DB), { recursive: true });
  fs.writeFileSync(DB, JSON.stringify(data, null, 2));
}

let ultimaAtualizacao = null;
let erroAtualizacao = null;
let atualizando = false;

async function atualizarESPN() {
  if (atualizando) return { sucesso: false, mensagem: 'Atualização já em andamento.' };

  atualizando = true;

  try {
    const resposta = await fetch(ESPN, {
      headers: { 'User-Agent': 'Mozilla/5.0 SPORTS-ANALYTICS' },
      signal: AbortSignal.timeout(20000)
    });

    if (!resposta.ok) throw new Error('ESPN respondeu HTTP ' + resposta.status);

    const dados = await resposta.json();
    const eventos = dados.events || [];
    const jogos = readDB();
    let adicionados = 0;
    let atualizados = 0;

    for (const evento of eventos) {
      const competicao = evento.competitions?.[0];
      const times = competicao?.competitors || [];

      const casa = times.find(t => t.homeAway === 'home') || times[0];
      const fora = times.find(t => t.homeAway === 'away') || times[1];

      if (!casa?.team?.displayName || !fora?.team?.displayName) continue;

      const dataEvento = new Date(evento.date);
      if (isNaN(dataEvento.getTime())) continue;

      const data = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Fortaleza',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(dataEvento);

      const hora = new Intl.DateTimeFormat('pt-BR', {
        timeZone: 'America/Fortaleza',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).format(dataEvento);

      const tipo = evento.status?.type || {};
      const descricao = String(tipo.description || '');
      const detalhe = String(tipo.shortDetail || '');
      const nomeEstado = String(tipo.name || '');
      const estado = tipo.state || '';

      const textoEstado = (descricao + ' ' + detalhe + ' ' + nomeEstado).toLowerCase();

      const emIntervalo = estado === 'in' &&
        /halftime|half time|interval|break|entretiempo|intervalo|end of 1st half/i.test(textoEstado);

      let status = 'Agendado';

      if (emIntervalo) status = 'Intervalo';
      else if (estado === 'in') status = 'Ao vivo';
      else if (estado === 'post' || /full time|final|ended/i.test(textoEstado)) status = 'Finalizado';
      else if (/cancel/i.test(textoEstado)) status = 'Cancelado';

      const nomeLiga =
        competicao.notes?.[0]?.headline ||
        evento.season?.name ||
        evento.league?.name ||
        'Futebol internacional';

      const relogioESPN = String(evento.status?.displayClock ?? '').trim();
      const periodoESPN = Number(evento.status?.period || 0);

      const relogioNormalizado = relogioESPN
        .normalize('NFKC')
        .replace(/[’‘´\`]/g, "'")
        .replace(/\s+/g, '');

      const partesRelogio = relogioNormalizado.match(/^(\d+):(\d{1,2})$/);
      const partesMinutos = relogioNormalizado.match(/^(\d+)(?:'\+(\d+)'?|\+(\d+))?'?$/);

      let segundosJogados = null;

      if (partesRelogio) {
        segundosJogados =
          Number(partesRelogio[1]) * 60 + Number(partesRelogio[2]);
      } else if (partesMinutos) {
        segundosJogados =
          (Number(partesMinutos[1]) +
          Number(partesMinutos[2] || partesMinutos[3] || 0)) * 60;
      }

      const jogo = {
        id: 'espn-' + evento.id,
        fonte: 'ESPN',
        fonteId: String(evento.id),
        casa: casa.team.displayName,
        fora: fora.team.displayName,
        campeonato: nomeLiga,
        data,
        hora,
        status,
        relogio: relogioESPN,
        periodo: periodoESPN,
        segundosJogados,
        relogioAtualizadoEm: status === 'Ao vivo' ? new Date().toISOString() : null,
        golsCasa: casa.score !== undefined && casa.score !== '' ? Number(casa.score) : null,
        golsFora: fora.score !== undefined && fora.score !== '' ? Number(fora.score) : null,
        analise: 'Partida importada automaticamente. Consulte os dados e acompanhe a atualização do placar.',
        probCasa: null,
        probEmpate: null,
        probFora: null
      };

      const indice = jogos.findIndex(j =>
        String(j.fonteId || '') === String(evento.id)
      );

      if (indice >= 0) {
        const anterior = jogos[indice];
        jogo.finalizadoEm = status === 'Finalizado'
          ? (anterior.status === 'Finalizado' && anterior.finalizadoEm
              ? anterior.finalizadoEm : new Date().toISOString())
          : null;
        jogos[indice] = { ...anterior, ...jogo };
        atualizados++;
      } else {
        if (status === 'Finalizado') {
          jogo.finalizadoEm = new Date().toISOString();
        }
        jogos.push(jogo);
        adicionados++;
      }
    }

    saveDB(jogos);
    ultimaAtualizacao = new Date().toISOString();
    erroAtualizacao = null;

    return {
      sucesso: true,
      encontrados: eventos.length,
      adicionados,
      atualizados,
      ultimaAtualizacao
    };
  } catch (e) {
    erroAtualizacao = e.message;
    return { sucesso: false, mensagem: e.message };
  } finally {
    atualizando = false;
  }
}


// API_ANALISE_POISSON
function poisson(lambda, gols) {
  if (lambda <= 0) return gols === 0 ? 1 : 0;

  let p = Math.exp(-lambda);

  for (let i = 1; i <= gols; i++) {
    p *= lambda / i;
  }

  return p;
}


function readHistorico() {
  try {
    const arquivo = path.join(__dirname, 'data', 'historico.json');
    const dados = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
    return Array.isArray(dados) ? dados : [];
  } catch {
    return [];
  }
}

function calcularAnalise(jogo) {
  function normalizar(nome) {
    return String(nome || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\b(football club|football|club|fc|cf|sc|ac|afc|deportivo)\b/g, '')
      .replace(/[^a-z0-9]/g, '');
  }

  function normalizarLiga(nome) {
    return normalizar(nome)
      .replace('spanishlaliga', 'laliga')
      .replace('englishpremierleague', 'premierleague');
  }

  function valido(j) {
    return j &&
      String(j.status || '').toLowerCase() === 'finalizado' &&
      j.golsCasa !== null && j.golsCasa !== '' &&
      j.golsFora !== null && j.golsFora !== '' &&
      Number.isFinite(Number(j.golsCasa)) &&
      Number.isFinite(Number(j.golsFora)) &&
      Number(j.golsCasa) >= 0 &&
      Number(j.golsFora) >= 0 &&
      j.casa && j.fora && j.data;
  }

  function chave(j) {
    const id = String(j.fonteId || j.id || '')
      .replace(/^espn-/, '');
    if (id && id !== 'undefined' && id !== 'null')
      return 'ID:' + id;

    return 'JOGO:' + String(j.data).slice(0,10) +
      ':' + normalizar(j.casa) + ':' + normalizar(j.fora);
  }

  const dataLimite = String(
    jogo.data || new Date().toISOString()
  ).slice(0,10);

  const mapa = new Map();

  for (const j of [...readHistorico(), ...readDB()]) {
    if (!valido(j)) continue;
    if (String(j.data).slice(0,10) > dataLimite) continue;
    mapa.set(chave(j), j);
  }

  const historico = [...mapa.values()]
    .filter(j => chave(j) !== chave(jogo))
    .sort((a,b) => String(b.data).localeCompare(String(a.data)));

  const liga = historico.filter(j =>
    normalizarLiga(j.campeonato) ===
    normalizarLiga(jogo.campeonato)
  );

  const baseDados = liga.length >= 8 ? liga : historico;

  function media(valores) {
    let soma = 0;
    let pesos = 0;

    valores.forEach((valor, i) => {
      const peso = Math.pow(0.94, i);
      soma += Number(valor) * peso;
      pesos += peso;
    });

    return pesos ? soma / pesos : null;
  }

  const baseCasa = media(baseDados.map(j => j.golsCasa)) ?? 1.40;
  const baseFora = media(baseDados.map(j => j.golsFora)) ?? 1.10;

  function dadosTime(nome) {
    const n = normalizar(nome);

    const partidas = historico.filter(j =>
      normalizar(j.casa) === n ||
      normalizar(j.fora) === n
    );

    const emCasa = partidas.filter(j => normalizar(j.casa) === n);
    const foraCasa = partidas.filter(j => normalizar(j.fora) === n);

    const feitos = partidas.map(j =>
      normalizar(j.casa) === n ? Number(j.golsCasa) : Number(j.golsFora)
    );

    const sofridos = partidas.map(j =>
      normalizar(j.casa) === n ? Number(j.golsFora) : Number(j.golsCasa)
    );

    const ataqueGeral = media(feitos);
    const defesaGeral = media(sofridos);

    const ataqueCasa = media(emCasa.map(j => Number(j.golsCasa)));
    const defesaCasa = media(emCasa.map(j => Number(j.golsFora)));

    const ataqueFora = media(foraCasa.map(j => Number(j.golsFora)));
    const defesaFora = media(foraCasa.map(j => Number(j.golsCasa)));

    function combinar(especifico, geral, quantidade, base) {
      if (geral === null && especifico === null) return base;

      const valor = especifico === null ? geral : especifico;
      const referencia = geral === null ? base : geral;

      return (valor * quantidade + referencia * 5) /
        (quantidade + 5);
    }

    return {
      jogos: partidas.length,
      jogosNoMando: emCasa.length,
      jogosFora: foraCasa.length,
      ataqueReal: ataqueGeral,
      defesaReal: defesaGeral,
      ataqueCasa: combinar(ataqueCasa, ataqueGeral, emCasa.length, baseCasa),
      defesaCasa: combinar(defesaCasa, defesaGeral, emCasa.length, baseFora),
      ataqueFora: combinar(ataqueFora, ataqueGeral, foraCasa.length, baseFora),
      defesaFora: combinar(defesaFora, defesaGeral, foraCasa.length, baseCasa)
    };
  }

  const casa = dadosTime(jogo.casa);
  const fora = dadosTime(jogo.fora);

  const limitar = (n,min,max) =>
    Math.max(min, Math.min(max, n));

  let lambdaCasa = baseCasa * Math.sqrt(
    (casa.ataqueCasa / Math.max(baseCasa, 0.1)) *
    (fora.defesaFora / Math.max(baseCasa, 0.1))
  );

  let lambdaFora = baseFora * Math.sqrt(
    (fora.ataqueFora / Math.max(baseFora, 0.1)) *
    (casa.defesaCasa / Math.max(baseFora, 0.1))
  );

  lambdaCasa = limitar(lambdaCasa, 0.05, 5);
  lambdaFora = limitar(lambdaFora, 0.05, 5);

  function poissonLocal(lambda, gols) {
    let p = Math.exp(-lambda);
    for (let i = 1; i <= gols; i++) p *= lambda / i;
    return p;
  }

  const placares = [];
  let soma = 0;

  for (let a = 0; a <= 15; a++) {
    for (let b = 0; b <= 15; b++) {
      const prob = poissonLocal(lambdaCasa, a) *
        poissonLocal(lambdaFora, b);

      placares.push({
        golsCasa: a,
        golsFora: b,
        placar: a + ' x ' + b,
        prob
      });

      soma += prob;
    }
  }

  let vCasa = 0;
  let empate = 0;
  let vFora = 0;
  let over15 = 0;
  let over25 = 0;
  let over35 = 0;

  for (const p of placares) {
    p.prob = soma ? p.prob / soma : 0;

    const total = p.golsCasa + p.golsFora;

    if (p.golsCasa > p.golsFora) vCasa += p.prob;
    else if (p.golsCasa === p.golsFora) empate += p.prob;
    else vFora += p.prob;

    if (total >= 2) over15 += p.prob;
    if (total >= 3) over25 += p.prob;
    if (total >= 4) over35 += p.prob;
  }

  const pct = n => Number((n * 100).toFixed(1));

  // Estimativa independente do primeiro tempo
  // Modelo considera 45% dos gols esperados na primeira etapa.
  const lambdaPrimeiroTempo = (lambdaCasa + lambdaFora) * 0.45;

  function probPeloMenos(lambda, minimo) {
    let acumulada = 0;
    for (let i = 0; i < minimo; i++) {
      acumulada += poissonLocal(lambda, i);
    }
    return Math.max(0, Math.min(1, 1 - acumulada));
  }

  const primeiroTempoMais05 = probPeloMenos(lambdaPrimeiroTempo, 1);
  const primeiroTempoMais15 = probPeloMenos(lambdaPrimeiroTempo, 2);

  placares.sort((a,b) => b.prob - a.prob);

  const amostraMinima = Math.min(casa.jogos, fora.jogos);

  const probAmbasMarcam =
    (1 - Math.exp(-lambdaCasa)) * (1 - Math.exp(-lambdaFora));

  const probMais05 =
    1 - Math.exp(-(lambdaCasa + lambdaFora));

  const confianca =
    amostraMinima >= 20 ? 'Alta' :
    amostraMinima >= 12 ? 'Moderada' :
    amostraMinima >= 6 ? 'Baixa' :
    'Muito baixa';

  return {
    casa: jogo.casa,
    fora: jogo.fora,
    campeonato: jogo.campeonato,

    golsEsperadosCasa: Number(lambdaCasa.toFixed(2)),
    golsEsperadosFora: Number(lambdaFora.toFixed(2)),

    vitoriaCasa: pct(vCasa),
    empate: pct(empate),
    vitoriaFora: pct(vFora),

    mais15: pct(over15),
    menos15: pct(1 - over15),
    mais25: pct(over25),
    menos25: pct(1 - over25),
    mais35: pct(over35),
    menos35: pct(1 - over35),

    ambasMarcam: pct(probAmbasMarcam),
    ambasNaoMarcam: pct(1 - probAmbasMarcam),
    mais05: pct(probMais05),
    menos05: pct(1 - probMais05),

    primeiroTempoMais05: pct(primeiroTempoMais05),
    primeiroTempoMenos05: pct(1 - primeiroTempoMais05),
    primeiroTempoMais15: pct(primeiroTempoMais15),
    primeiroTempoMenos15: pct(1 - primeiroTempoMais15),

    placares: placares.slice(0,5).map(p => ({
      placar: p.placar,
      probabilidade: pct(p.prob)
    })),

    estatisticas: {
      casa: {
        jogosRecentes: casa.jogos,
        jogosNoMando: casa.jogosNoMando,
        golsMarcadosMedia: casa.ataqueReal === null ? null : Number(casa.ataqueReal.toFixed(2)),
        golsSofridosMedia: casa.defesaReal === null ? null : Number(casa.defesaReal.toFixed(2))
      },
      fora: {
        jogosRecentes: fora.jogos,
        jogosNoMando: fora.jogosFora,
        golsMarcadosMedia: fora.ataqueReal === null ? null : Number(fora.ataqueReal.toFixed(2)),
        golsSofridosMedia: fora.defesaReal === null ? null : Number(fora.defesaReal.toFixed(2))
      }
    },

    jogosHistoricos: casa.jogos + fora.jogos,
    amostraMinima,
    jogosHistoricosLiga: liga.length,
    totalHistoricoDisponivel: historico.length,
    fonteBase: liga.length >= 8 ? 'Mesmo campeonato' : 'Base geral',
    confianca,
    aviso: 'Estimativa estatística baseada em resultados históricos, ataque, defesa, mando de campo e forma recente. Não garante resultados.'
  };
}

app.get('/api/jogos/:id/analise', (req,res) => {
  const jogo = readDB().find(j => String(j.id) === String(req.params.id));
  if (!jogo) return res.status(404).json({erro:'Partida não encontrada.'});
  if (jogo.status === 'Finalizado' || jogo.status === 'Cancelado') {
    return res.status(400).json({erro:'A análise pré-jogo não está disponível para partidas finalizadas ou canceladas.'});
  }
  res.json(calcularAnalise(jogo));
});

app.get('/api/jogos', (req, res) => {
  const dia = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Fortaleza',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
  res.json(readDB().filter(j => String(j.data || '').slice(0, 10) === dia));
});

app.get('/api/dashboard', (req, res) => {
  const dia = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Fortaleza',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
  const jogos = readDB().filter(j => String(j.data || '').slice(0, 10) === dia);
  res.json({
    total: jogos.length,
    agendados: jogos.filter(j => j.status === 'Agendado').length,
    aoVivo: jogos.filter(j => j.status === 'Ao vivo' || j.status === 'Intervalo').length,
    finalizados: jogos.filter(j => j.status === 'Finalizado').length,
    importados: jogos.filter(j => j.fonte === 'ESPN').length
  });
});

app.get('/api/status', (req, res) => {
  res.json({
    ultimaAtualizacao,
    erro: erroAtualizacao,
    atualizando,
    fonte: 'ESPN',
    intervaloMinutos: 1
  });
});


// ESTATISTICAS DETALHADAS DA PARTIDA AO VIVO

// DETALHES_COMPLEMENTARES_ANALISE_ESPN
app.get('/api/jogos/:id/detalhes-analise', async (req, res) => {
  try {
    const jogo = jogos.find(j => String(j.id) === String(req.params.id));

    if (!jogo) {
      return res.status(404).json({
        disponivel: false,
        mensagem: 'Partida não encontrada.',
        equipes: [],
        jogadores: [],
        gols: []
      });
    }

    if (!jogo.fonteId || String(jogo.fonte || '').toUpperCase() !== 'ESPN') {
      return res.json({
        disponivel: false,
        mensagem: 'Esta partida não possui consulta complementar disponível na ESPN.',
        equipes: [],
        jogadores: [],
        gols: []
      });
    }

    const url = 'https://site.api.espn.com/apis/site/v2/sports/soccer/all/summary?event='
      + encodeURIComponent(jogo.fonteId);

    const resposta = await fetch(url, {
      signal: AbortSignal.timeout(15000),
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });

    if (!resposta.ok) {
      throw new Error('ESPN respondeu com HTTP ' + resposta.status);
    }

    const dados = await resposta.json();
    const equipes = [];
    const jogadores = [];
    const gols = [];

    for (const grupo of (dados.boxscore?.teams || [])) {
      const nome = grupo.team?.displayName
        || grupo.team?.name
        || grupo.team?.shortDisplayName
        || 'Equipe';

      const estatisticas = (grupo.statistics || []).map(s => ({
        nome: s.label || s.name || s.abbreviation || 'Estatística',
        valor: s.displayValue ?? s.value ?? '—'
      }));

      equipes.push({ nome, estatisticas });
    }

    for (const grupo of (dados.boxscore?.players || [])) {
      const nomeEquipe = grupo.team?.displayName
        || grupo.team?.name
        || 'Equipe';

      for (const categoria of (grupo.statistics || [])) {
        for (const atleta of (categoria.athletes || [])) {
          const nome = atleta.athlete?.displayName
            || atleta.athlete?.fullName
            || atleta.name;

          if (!nome) continue;

          jogadores.push({
            nome,
            equipe: nomeEquipe,
            posicao: atleta.athlete?.position?.abbreviation
              || atleta.athlete?.position?.name
              || '',
            estatisticas: (categoria.names || []).map((rotulo, i) => ({
              nome: rotulo,
              valor: atleta.stats?.[i] ?? '—'
            }))
          });
        }
      }
    }

    const lances = dados.scoringPlays || dados.plays || [];

    for (const lance of lances) {
      const texto = [
        lance.text,
        lance.type?.text,
        lance.type?.name,
        lance.shortText
      ].filter(Boolean).join(' ').toLowerCase();

      const tipo = String(lance.type?.id || '').toLowerCase();
      const ehGol = texto.includes('goal')
        || texto.includes('gol')
        || tipo === 'goal';

      if (!ehGol) continue;

      const atletas = (lance.athletes || []).map(a =>
        a.athlete?.displayName || a.displayName || a.name
      ).filter(Boolean);

      gols.push({
        descricao: lance.text || lance.shortText || lance.type?.text || 'Gol',
        equipe: lance.team?.displayName || lance.team?.name || '',
        jogadores: atletas,
        periodo: lance.period?.number || lance.period?.displayValue || '',
        relogio: lance.clock?.displayValue || lance.clock || ''
      });
    }

    const disponivel = equipes.some(e => e.estatisticas.length)
      || jogadores.length > 0
      || gols.length > 0;

    return res.json({
      disponivel,
      atualizadoEm: new Date().toISOString(),
      equipes,
      jogadores,
      gols,
      mensagem: disponivel
        ? 'Dados complementares recebidos da ESPN.'
        : 'A ESPN não disponibilizou estatísticas detalhadas para esta partida.'
    });

  } catch (erro) {
    console.error('Erro nos detalhes complementares da análise:', erro.message);

    return res.json({
      disponivel: false,
      equipes: [],
      jogadores: [],
      gols: [],
      mensagem: 'Não foi possível obter os detalhes da ESPN neste momento.'
    });
  }
});

app.get('/api/jogos/:id/ao-vivo', async (req, res) => {
  const jogo = readDB().find(
    j => String(j.id) === String(req.params.id)
  );

  if (!jogo) {
    return res.status(404).json({ erro: 'Partida nao encontrada.' });
  }

  if (!['Ao vivo', 'Intervalo'].includes(jogo.status)) {
    return res.status(400).json({
      erro: 'Acompanhamento disponivel somente durante a partida.'
    });
  }

  if (jogo.fonte !== 'ESPN' || !jogo.fonteId) {
    return res.json({
      disponivel: false,
      mensagem: 'Fonte sem estatisticas detalhadas para esta partida.'
    });
  }

  try {
    const url = 'https://site.api.espn.com/apis/site/v2/sports/soccer/all/summary?event='
      + encodeURIComponent(jogo.fonteId);

    const resposta = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 SPORTS-ANALYTICS' },
      signal: AbortSignal.timeout(15000)
    });

    if (!resposta.ok) {
      throw new Error('ESPN respondeu HTTP ' + resposta.status);
    }

    const dados = await resposta.json();
    const equipes = (dados.boxscore?.teams || []).map(e => ({
      nome: e.team?.displayName || e.team?.name || 'Equipe',
      estatisticas: (Array.isArray(e.statistics) ? e.statistics : [])
        .map(st => ({
          nome: String(st.displayName || st.name || st.label || ''),
          valor: String(st.displayValue ?? st.value ?? '')
        }))
        .filter(st => st.nome && st.valor !== '')
    }));

    const disponivel = equipes.some(
      e => e.estatisticas.length > 0
    );

    res.json({
      disponivel,
      atualizadoEm: new Date().toISOString(),
      equipes,
      mensagem: disponivel
        ? 'Estatisticas recebidas da ESPN.'
        : 'A ESPN ainda nao disponibilizou estatisticas detalhadas.'
    });

  } catch (erro) {
    res.json({
      disponivel: false,
      mensagem: 'Nao foi possivel consultar as estatisticas: ' + erro.message
    });
  }
});

app.post('/api/atualizar', async (req, res) => {
  const resultado = await atualizarESPN();
  res.status(resultado.sucesso ? 200 : 502).json(resultado);
});

app.post('/api/jogos', (req, res) => {
  const { casa, fora, campeonato, data, hora, analise } = req.body || {};

  if (![casa, fora, campeonato, data, hora].every(
    v => typeof v === 'string' && v.trim()
  )) {
    return res.status(400).json({ erro: 'Preencha os campos obrigatórios.' });
  }

  const jogos = readDB();
  const jogo = {
    id: Date.now(),
    casa: casa.trim(),
    fora: fora.trim(),
    campeonato: campeonato.trim(),
    data,
    hora,
    status: 'Agendado',
    golsCasa: null,
    golsFora: null,
    analise: analise || '',
    probCasa: null,
    probEmpate: null,
    probFora: null
  };

  jogos.push(jogo);
  saveDB(jogos);
  res.status(201).json(jogo);
});

app.patch('/api/jogos/:id/resultado', (req, res) => {
  const { golsCasa, golsFora } = req.body || {};

  if (!Number.isInteger(golsCasa) || !Number.isInteger(golsFora) ||
      golsCasa < 0 || golsFora < 0) {
    return res.status(400).json({ erro: 'Informe resultados válidos.' });
  }

  const jogos = readDB();
  const jogo = jogos.find(j => String(j.id) === String(req.params.id));

  if (!jogo) return res.status(404).json({ erro: 'Jogo não encontrado.' });

  jogo.golsCasa = golsCasa;
  jogo.golsFora = golsFora;
  jogo.status = 'Finalizado';
  jogo.finalizadoEm = new Date().toISOString();
  saveDB(jogos);
  res.json(jogo);
});

app.delete('/api/jogos/:id', (req, res) => {
  const jogos = readDB();
  const novos = jogos.filter(j => String(j.id) !== String(req.params.id));

  if (novos.length === jogos.length) {
    return res.status(404).json({ erro: 'Jogo não encontrado.' });
  }

  saveDB(novos);
  res.json({ sucesso: true });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('================================');
  console.log('       SPORTS ANALYTICS');
  console.log('================================');
  console.log('Painel: http://localhost:' + PORT);
  console.log('Fonte automática: ESPN');
  console.log('Atualização automática: a cada 60 segundos');
  console.log('================================');

  let diaSincronizado = '';

  async function sincronizarNovoDia() {
    const agora = new Date();
    const dia = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Fortaleza',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(agora);

    if (diaSincronizado === dia) return;

    console.log('Virada do dia detectada:', dia);

    const resultado = await atualizarESPN();
    console.log('Resultado da atualização diária:', resultado);

    if (resultado.sucesso) {
      const jogos = readDB();
      const atuais = jogos.filter(j =>
        String(j.data || '').slice(0, 10) === dia
      );

      const removidos = jogos.length - atuais.length;
      saveDB(atuais);

      console.log('Jogos antigos removidos:', removidos);
      diaSincronizado = dia;
    }
  }

  function agendarMeiaNoite() {
    const agora = new Date();
    const partes = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Fortaleza',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(agora);

    const p = Object.fromEntries(partes.map(x => [x.type, x.value]));

    const horarioLocal = Date.UTC(
      Number(p.year), Number(p.month) - 1, Number(p.day),
      Number(p.hour), Number(p.minute), Number(p.second)
    );

    const deslocamento = horarioLocal - agora.getTime();

    const proximaMeiaNoite =
      Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day) + 1)
      - deslocamento;

    const espera = Math.max(1000, proximaMeiaNoite - Date.now());

    console.log('Próxima atualização diária em:', Math.round(espera / 60000), 'minutos');

    setTimeout(async () => {
      try {
        await sincronizarNovoDia();
      } catch (erro) {
        console.error('Erro na virada diária:', erro.message);
      } finally {
        agendarMeiaNoite();
      }
    }, espera);
  }

  agendarMeiaNoite();


  // SINCRONIZACAO ESPN INDEPENDENTE DA MEIA-NOITE
  console.log('Sincronização automática ESPN ativa: intervalo de 30 segundos');

  setTimeout(async () => {
    console.log('Primeira sincronização automática:', await atualizarESPN());
  }, 3000);

  setInterval(async () => {
    try {
      await sincronizarNovoDia();
    } catch (erro) {
      console.error('Erro na verificação diária:', erro.message);
    }
    const resultado = await atualizarESPN();
    console.log('Atualização automática ESPN:', resultado);
  }, 30000);
});
