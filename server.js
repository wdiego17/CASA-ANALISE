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

      const tipo = evento.status?.type;
      const descricao = tipo?.description || '';
      const estado = tipo?.state || '';

      let status = 'Agendado';
      if (estado === 'in') status = 'Ao vivo';
      else if (estado === 'post' || /full time|final/i.test(descricao)) status = 'Finalizado';
      else if (/cancel/i.test(descricao)) status = 'Cancelado';

      const nomeLiga =
        competicao.notes?.[0]?.headline ||
        evento.season?.name ||
        evento.league?.name ||
        'Futebol internacional';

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
        jogos[indice] = { ...jogos[indice], ...jogo };
        atualizados++;
      } else {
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
  for (let i = 1; i <= gols; i++) p *= lambda / i;
  return p;
}

function calcularAnalise(jogo) {
  const jogos = readDB();
  const finalizados = jogos.filter(j =>
    j.status === 'Finalizado' &&
    Number.isFinite(Number(j.golsCasa)) &&
    Number.isFinite(Number(j.golsFora))
  );

  const media = (arr, campo) =>
    arr.length ? arr.reduce((a, j) => a + Number(j[campo]), 0) / arr.length : null;

  const mediaCasa = media(finalizados, 'golsCasa');
  const mediaFora = media(finalizados, 'golsFora');

  const baseCasa = mediaCasa === null ? 1.40 : mediaCasa;
  const baseFora = mediaFora === null ? 1.10 : mediaFora;

  function dadosTime(nome, campoFeito, campoSofrido) {
    const partidas = finalizados.filter(j =>
      j.casa === nome || j.fora === nome
    );
    let feitos = [], sofridos = [];

    for (const j of partidas) {
      const casa = j.casa === nome;
      feitos.push(Number(casa ? j.golsCasa : j.golsFora));
      sofridos.push(Number(casa ? j.golsFora : j.golsCasa));
    }

    return {
      jogos: partidas.length,
      ataque: feitos.length ? feitos.reduce((a,b)=>a+b,0)/feitos.length : null,
      defesa: sofridos.length ? sofridos.reduce((a,b)=>a+b,0)/sofridos.length : null
    };
  }

  const casa = dadosTime(jogo.casa);
  const fora = dadosTime(jogo.fora);

  const suavizar = (valor, base, n) =>
    valor === null ? base : (valor * n + base * 4) / (n + 4);

  let lambdaCasa = baseCasa;
  let lambdaFora = baseFora;

  if (casa.ataque !== null && fora.defesa !== null) {
    lambdaCasa = (suavizar(casa.ataque, baseCasa, casa.jogos) +
                  suavizar(fora.defesa, baseCasa, fora.jogos)) / 2;
  }
  if (fora.ataque !== null && casa.defesa !== null) {
    lambdaFora = (suavizar(fora.ataque, baseFora, fora.jogos) +
                  suavizar(casa.defesa, baseFora, casa.jogos)) / 2;
  }

  lambdaCasa = Math.max(0.15, Math.min(4, lambdaCasa));
  lambdaFora = Math.max(0.15, Math.min(4, lambdaFora));

  let vCasa=0, empate=0, vFora=0, over15=0, over25=0, over35=0;
  const placares = [];

  for (let a=0; a<=8; a++) {
    for (let b=0; b<=8; b++) {
      const p = poisson(lambdaCasa,a) * poisson(lambdaFora,b);
      if (a>b) vCasa+=p;
      else if (a===b) empate+=p;
      else vFora+=p;
      if (a+b>=2) over15+=p;
      if (a+b>=3) over25+=p;
      if (a+b>=4) over35+=p;
      placares.push({placar:`${a} x ${b}`, prob:p});
    }
  }

  const pct = n => Number((n*100).toFixed(1));
  placares.sort((a,b)=>b.prob-a.prob);

  const amostra = casa.jogos + fora.jogos;
  const confianca = amostra >= 10 ? 'Moderada' :
                    amostra >= 4 ? 'Baixa' : 'Muito baixa';

  return {
    casa:jogo.casa,
    fora:jogo.fora,
    golsEsperadosCasa:Number(lambdaCasa.toFixed(2)),
    golsEsperadosFora:Number(lambdaFora.toFixed(2)),
    vitoriaCasa:pct(vCasa),
    empate:pct(empate),
    vitoriaFora:pct(vFora),
    mais15:pct(over15),
    menos15:pct(1-over15),
    mais25:pct(over25),
    menos25:pct(1-over25),
    mais35:pct(over35),
    menos35:pct(1-over35),
    placares:placares.slice(0,5).map(p=>({
      placar:p.placar, probabilidade:pct(p.prob)
    })),
    jogosHistoricos:amostra,
    confianca,
    aviso: amostra < 4
      ? 'Poucos resultados históricos disponíveis. Estimativa baseada principalmente em médias gerais.'
      : 'Estimativa estatística, não garantia de resultado.'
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
  res.json(readDB());
});

app.get('/api/dashboard', (req, res) => {
  const jogos = readDB();
  res.json({
    total: jogos.length,
    agendados: jogos.filter(j => j.status === 'Agendado').length,
    aoVivo: jogos.filter(j => j.status === 'Ao vivo').length,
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
    intervaloMinutos: 1440
  });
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
  console.log('Atualização automática: diariamente à meia-noite (Brasília)');
  console.log('================================');

  function agendarMeiaNoite() {
    const agora = new Date();
    const partes = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Sao_Paulo',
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
      +p.year, +p.month - 1, +p.day,
      +p.hour, +p.minute, +p.second
    );
    const deslocamento = horarioLocal - agora.getTime();
    const proximaMeiaNoite =
      Date.UTC(+p.year, +p.month - 1, +p.day + 1) - deslocamento;

    const espera = Math.max(1000, proximaMeiaNoite - Date.now());

    console.log('Próxima sincronização: meia-noite de Brasília');

    setTimeout(async () => {
      try {
        const resultado = await atualizarESPN();
        console.log('Sincronização da meia-noite:', resultado);
      } catch (erro) {
        console.error('Erro na sincronização diária:', erro.message);
      } finally {
        agendarMeiaNoite();
      }
    }, espera);
  }

  agendarMeiaNoite();
});
