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
  const normalizar = nome => String(nome || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

  const ligaNormalizada = nome => {
    const n = normalizar(nome);
    const aliases = {
      spanishlaliga: 'laliga',
      laliga: 'laliga',
      englishpremierleague: 'premierleague',
      premierleague: 'premierleague'
    };
    return aliases[n] || n;
  };

  const valido = j =>
    j && j.status === 'Finalizado' &&
    j.golsCasa !== null && j.golsCasa !== '' &&
    j.golsFora !== null && j.golsFora !== '' &&
    Number.isFinite(Number(j.golsCasa)) &&
    Number.isFinite(Number(j.golsFora)) &&
    Number(j.golsCasa) >= 0 &&
    Number(j.golsFora) >= 0 &&
    j.casa && j.fora && j.data;

  const chave = j => {
    const id = String(j.fonteId || j.id || '')
      .replace(/^espn-/, '');
    if (id && id !== 'undefined' && id !== 'null')
      return 'ID:' + id;
    return 'JOGO:' + String(j.data).slice(0,10) +
      ':' + normalizar(j.casa) + ':' + normalizar(j.fora);
  };

  const dataLimite = String(jogo.data || new Date().toISOString())
    .slice(0,10);

  const mapa = new Map();

  for (const j of [...readHistorico(), ...readDB()]) {
    if (!valido(j)) continue;
    if (String(j.data).slice(0,10) > dataLimite) continue;
    const k = chave(j);
    if (!mapa.has(k)) mapa.set(k,j);
  }

  const historico = [...mapa.values()]
    .filter(j => chave(j) !== chave(jogo))
    .sort((a,b) => String(b.data).localeCompare(String(a.data)));

  const liga = historico.filter(j =>
    ligaNormalizada(j.campeonato) ===
    ligaNormalizada(jogo.campeonato)
  );

  const baseDados = liga.length >= 8 ? liga : historico;

  function mediaPonderada(lista, campo) {
    let soma = 0, pesos = 0;
    lista.forEach((j,i) => {
      const peso = Math.pow(0.94,i);
      soma += Number(j[campo]) * peso;
      pesos += peso;
    });
    return pesos ? soma/pesos : null;
  }

  const baseCasa = mediaPonderada(baseDados,'golsCasa') ?? 1.40;
  const baseFora = mediaPonderada(baseDados,'golsFora') ?? 1.10;

  function dadosTime(nome) {
    const n = normalizar(nome);
    const partidas = historico.filter(j =>
      normalizar(j.casa) === n || normalizar(j.fora) === n
    );

    const casa = partidas.filter(j => normalizar(j.casa) === n);
    const fora = partidas.filter(j => normalizar(j.fora) === n);

    const todosFeitos = partidas.map(j =>
      normalizar(j.casa) === n ? j.golsCasa : j.golsFora
    );
    const todosSofridos = partidas.map(j =>
      normalizar(j.casa) === n ? j.golsFora : j.golsCasa
    );

    const geralAtaque = mediaPonderada(
      todosFeitos.map((gols,i) => ({
        golsCasa:gols, golsFora:0, peso:i
      })).map(j => ({...j, gols:j.golsCasa})), 'gols'
    );

    function mediaArray(valores) {
      let soma=0,pesos=0;
      valores.forEach((v,i) => {
        const p=Math.pow(0.94,i);
        soma += Number(v)*p;
        pesos += p;
      });
      return pesos ? soma/pesos : null;
    }

    const ataqueGeral = mediaArray(todosFeitos);
    const defesaGeral = mediaArray(todosSofridos);

    const ataqueCasa = mediaPonderada(casa,'golsCasa');
    const defesaCasa = mediaPonderada(casa,'golsFora');
    const ataqueFora = mediaPonderada(fora,'golsFora');
    const defesaFora = mediaPonderada(fora,'golsCasa');

    function combinar(especifico, geral, quantidade, base) {
      const valor = especifico === null ? geral : especifico;
      if (valor === null) return base;
      const n = quantidade;
      return (valor*n + (geral ?? base)*5)/(n+5);
    }

    return {
      jogos:partidas.length,
      jogosNoMando:casa.length,
      jogosFora:fora.length,
      ataque:ataqueGeral ?? baseCasa,
      defesa:defesaGeral ?? baseFora,
      ataqueCasa:combinar(ataqueCasa,ataqueGeral,casa.length,baseCasa),
      defesaCasa:combinar(defesaCasa,defesaGeral,casa.length,baseFora),
      ataqueFora:combinar(ataqueFora,ataqueGeral,fora.length,baseFora),
      defesaFora:combinar(defesaFora,defesaGeral,fora.length,baseCasa),
      ataqueReal:ataqueGeral,
      defesaReal:defesaGeral
    };
  }

  const casa = dadosTime(jogo.casa);
  const fora = dadosTime(jogo.fora);

  const limitar = (n,min,max) => Math.max(min,Math.min(max,n));

  let lambdaCasa = baseCasa *
    Math.sqrt(
      (casa.ataqueCasa/Math.max(baseCasa,0.1)) *
      (fora.defesaFora/Math.max(baseCasa,0.1))
    );

  let lambdaFora = baseFora *
    Math.sqrt(
      (fora.ataqueFora/Math.max(baseFora,0.1)) *
      (casa.defesaCasa/Math.max(baseFora,0.1))
    );

  lambdaCasa = limitar(lambdaCasa,0.15,4.5);
  lambdaFora = limitar(lambdaFora,0.15,4.5);

  const poissonLocal = (lambda,gols) => {
    let p=Math.exp(-lambda);
    for(let i=1;i<=gols;i++) p*=lambda/i;
    return p;
  };

  const placares=[];
  let soma=0;

  for(let a=0;a<=12;a++) {
    for(let b=0;b<=12;b++) {
      const prob=poissonLocal(lambdaCasa,a)*poissonLocal(lambdaFora,b);
      placares.push({
        golsCasa:a,golsFora:b,
        placar:a+' x '+b,prob
      });
      soma+=prob;
    }
  }

  let vCasa=0,empate=0,vFora=0;
  let over15=0,over25=0,over35=0;

  for(const p of placares) {
    p.prob=soma ? p.prob/soma : 0;
    const total=p.golsCasa+p.golsFora;
    if(p.golsCasa>p.golsFora) vCasa+=p.prob;
    else if(p.golsCasa===p.golsFora) empate+=p.prob;
    else vFora+=p.prob;
    if(total>=2) over15+=p.prob;
    if(total>=3) over25+=p.prob;
    if(total>=4) over35+=p.prob;
  }

  const pct=n=>Number((n*100).toFixed(1));
  placares.sort((a,b)=>b.prob-a.prob);

  const amostra=casa.jogos+fora.jogos;
  const confianca=amostra>=60?'Alta':
    amostra>=30?'Moderada':
    amostra>=12?'Baixa':'Muito baixa';

  return {
    casa:jogo.casa,
    fora:jogo.fora,
    campeonato:jogo.campeonato,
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
      placar:p.placar,
      probabilidade:pct(p.prob)
    })),
    estatisticas:{
      casa:{
        jogosRecentes:casa.jogos,
        jogosNoMando:casa.jogosNoMando,
        golsMarcadosMedia:casa.ataqueReal===null?null:Number(casa.ataqueReal.toFixed(2)),
        golsSofridosMedia:casa.defesaReal===null?null:Number(casa.defesaReal.toFixed(2))
      },
      fora:{
        jogosRecentes:fora.jogos,
        jogosNoMando:fora.jogosFora,
        golsMarcadosMedia:fora.ataqueReal===null?null:Number(fora.ataqueReal.toFixed(2)),
        golsSofridosMedia:fora.defesaReal===null?null:Number(fora.defesaReal.toFixed(2))
      }
    },
    jogosHistoricos:amostra,
    jogosHistoricosLiga:liga.length,
    totalHistoricoDisponivel:historico.length,
    fonteBase:liga.length>=8?'Mesmo campeonato':'Base geral',
    confianca,
    aviso:'Estimativa estatística baseada em histórico ponderado, forma e mando de campo. Não garante resultados.'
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
  console.log('Atualização automática: a cada 60 segundos');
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

    console.log('Agendamento diário da ESPN configurado.');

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

  // SINCRONIZACAO ESPN INDEPENDENTE DA MEIA-NOITE
  console.log('Sincronização automática ESPN ativa: intervalo de 30 segundos');

  setTimeout(async () => {
    console.log('Primeira sincronização automática:', await atualizarESPN());
  }, 3000);

  setInterval(async () => {
    const resultado = await atualizarESPN();
    console.log('Atualização automática ESPN:', resultado);
  }, 30000);
});
