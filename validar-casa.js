
const $ = id => document.getElementById(id);
let lista = [];

function esc(s){
 return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

async function carregar(){
 try{
  const [rj,rs,rt] = await Promise.all([
   fetch('/api/jogos'),fetch('/api/dashboard'),fetch('/api/status')
  ]);
  if(!rj.ok||!rs.ok||!rt.ok)throw new Error('Falha ao consultar servidor');
  lista=await rj.json();
  const stats=await rs.json();
  const status=await rt.json();
  $('total').textContent=stats.total;
  $('agendados').textContent=stats.agendados;
  $('aoVivo').textContent=stats.aoVivo;
  $('finalizados').textContent=stats.finalizados;
  $('status').textContent=status.erro
   ? 'Falha na fonte: '+status.erro
   : 'Fonte: ESPN · Atualização automática a cada 5 minutos · Última consulta: '+(status.ultimaAtualizacao?new Date(status.ultimaAtualizacao).toLocaleTimeString('pt-BR'):'aguardando primeira consulta');
  renderizar();
 }catch(e){
  $('jogos').innerHTML='<div class="empty">Não foi possível carregar. Verifique se o servidor está ligado.</div>';
 }
}


function renderizar(){
 const busca = $('busca');
 const termo = (busca ? busca.value : '').toLowerCase();

 const agora = Date.now();
 const filtrados = lista.filter(j => {
  const fim = j.finalizadoEm ? new Date(j.finalizadoEm).getTime() : 0;
  const aindaVisivel = j.status !== 'Finalizado' ||
    !fim || (agora - fim) < 120000;

  return aindaVisivel &&
   (String(j.casa||'')+' '+String(j.fora||'')+' '+String(j.campeonato||''))
   .toLowerCase().includes(termo);
 });

 filtrados.sort((a,b)=>
  (a.data||'').localeCompare(b.data||'') ||
  (a.hora||'').localeCompare(b.hora||'')
 );

 const paineisPreservados = {};
 document.querySelectorAll('.painel-ao-vivo').forEach(p => {
   if (!p.hidden) paineisPreservados[p.id] = p.innerHTML;
 });

 $('jogos').innerHTML = filtrados.length
 ? filtrados.map(j => {
   const placar = j.golsCasa !== null &&
     j.golsCasa !== undefined &&
     j.golsFora !== null &&
     j.golsFora !== undefined;

   const emIntervalo = j.status === 'Intervalo';
   const situacao = (j.status === 'Ao vivo' || emIntervalo) ? 'live' : '';
   const segundos = Number.isFinite(Number(j.segundosJogados))
     ? Number(j.segundosJogados) : 0;
   const atualizado = j.relogioAtualizadoEm
     ? new Date(j.relogioAtualizadoEm).getTime() : Date.now();
   const periodo = Number(j.periodo || 0);

   return `
    <div class="match ${situacao}">
     <div class="league">${esc(j.campeonato)}</div>

     ${situacao ? `
       <div class="live-header">
         <span class="live-label"><span class="live-dot"></span> AO VIVO</span>
         <span class="live-period">${emIntervalo ? 'INTERVALO' : periodo === 1 ? '1º TEMPO' : periodo === 2 ? '2º TEMPO' : 'EM ANDAMENTO'}</span>
       </div>
       <div class="live-time">
         <small>TEMPO DE JOGO</small>
         <strong class="live-clock"
           data-segundos="${segundos}"
           data-atualizado="${atualizado}" data-rodando="${j.status === 'Ao vivo' ? '1' : '0'}">${emIntervalo ? 'INTERVALO' : '00:00'}</strong>
         <small>CRONÔMETRO EM TEMPO REAL</small>
       </div>
     ` : ''}

     <div class="teams">
      <span>${esc(j.casa)}</span>
      <span class="score">${placar
       ? esc(j.golsCasa)+' : '+esc(j.golsFora)
       : 'VS'}</span>
      <span>${esc(j.fora)}</span>
     </div>

     <div class="info">
      ${esc(j.data)} · ${esc(j.hora)}
      · <span class="tag ${situacao}">${esc(j.status)}</span>
      ${j.fonte === 'ESPN' ? ' · ESPN' : ''}
     </div>

     ${j.analise ? `<p class="info">${esc(j.analise)}</p>` : ''}

     <div class="actions">
      ${j.status !== 'Finalizado' && j.status !== 'Cancelado'
       ? `<button class="secondary"
          onclick="resultado('${encodeURIComponent(j.id)}')">
          Informar resultado
         </button>` : ''}

      <button class="secondary"
       onclick="analisar('${encodeURIComponent(j.id)}')">
       📊 Analisar partida
      </button>

      <button class="danger"
       onclick="excluir('${encodeURIComponent(j.id)}')">
       Excluir
      </button>
     </div>

     ${situacao ? `
       <button class="botao-ao-vivo"
         onclick="alternarAoVivo('${encodeURIComponent(j.id)}')">
         ⚽ Acompanhar partida ao vivo
       </button>
       <div id="ao-vivo-${encodeURIComponent(j.id)}"
         class="painel-ao-vivo" hidden>
         <div class="carregando-ao-vivo">Carregando estatísticas...</div>
       </div>
     ` : ''}

     <div id="analise-${encodeURIComponent(j.id)}"
      class="analise-jogo" hidden></div>
    </div>
   `;
 }).join('')
 : '<div class="empty">Nenhuma partida encontrada.</div>';

 Object.entries(paineisPreservados).forEach(([id, conteudo]) => {
   const painel = document.getElementById(id);
   if (painel) {
     painel.innerHTML = conteudo;
     painel.hidden = false;
   }
 });
}

async function atualizar(){
 const b=$('atualizar');
 b.disabled=true;b.textContent='Buscando partidas...';
 try{
  const r=await fetch('/api/atualizar',{method:'POST'});
  const d=await r.json();
  if(!r.ok||!d.sucesso)throw new Error(d.mensagem||'Falha na atualização');
  await carregar();
  alert('Busca concluída!\\nPartidas encontradas: '+d.encontrados+'\\nNovas: '+d.adicionados+'\\nAtualizadas: '+d.atualizados);
 }catch(e){alert('Não foi possível atualizar: '+e.message);}
 finally{b.disabled=false;b.textContent='↻ Buscar partidas agora';}
}

$('form').addEventListener('submit',async e=>{
 e.preventDefault();
 const dados=Object.fromEntries(new FormData(e.target));
 const r=await fetch('/api/jogos',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(dados)});
 const resposta=await r.json();
 if(!r.ok)return alert(resposta.erro||'Erro ao cadastrar');
 e.target.reset();await carregar();alert('Partida cadastrada!');
});

async function resultado(id){
 const a=prompt('Gols do time da casa:');
 if(a===null)return;
 const b=prompt('Gols do visitante:');
 if(b===null)return;
 if(a.trim()===''||b.trim()==='')return alert('Informe os dois placares.');
 const golsCasa=Number(a),golsFora=Number(b);
 if(!Number.isInteger(golsCasa)||!Number.isInteger(golsFora)||golsCasa<0||golsFora<0)return alert('Resultado inválido');
 const r=await fetch('/api/jogos/'+id+'/resultado',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({golsCasa,golsFora})});
 if(r.ok)carregar();else alert('Erro ao salvar resultado');
}

async function excluir(id){
 if(!confirm('Deseja excluir esta partida?'))return;
 const r=await fetch('/api/jogos/'+id,{method:'DELETE'});
 if(r.ok)carregar();else alert('Erro ao excluir');
}

carregar();
// Painel sincronizado automaticamente.
setInterval(carregar, 30000);

// Cronômetro visual atualizado a cada segundo.
function atualizarCronometros() {
  document.querySelectorAll('.live-clock').forEach(el => {
    if (el.dataset.rodando !== '1') {
      el.textContent = 'INTERVALO';
      return;
    }

    const base = Number(el.dataset.segundos || 0);
    const atualizado = Number(el.dataset.atualizado || Date.now());
    const decorrido = Math.max(0, Math.floor((Date.now() - atualizado) / 1000));
    const total = base + decorrido;
    const min = Math.floor(total / 60);
    const seg = total % 60;

    el.textContent =
      String(min).padStart(2, '0') + ':' +
      String(seg).padStart(2, '0');
  });
}
setInterval(atualizarCronometros, 1000);
atualizarCronometros();

async function analisar(id) {
  const painel = document.getElementById('analise-' + id);
  if (!painel) return;
  painel.hidden = false;
  painel.innerHTML = '<p>Calculando análise estatística...</p>';

  try {
    const r = await fetch('/api/jogos/' + id + '/analise');
    const d = await r.json();
    if (!r.ok) throw new Error(d.erro || 'Falha na análise');

    const linha = (nome, valor) => {
      const numero = Number(valor);
      const largura = Number.isFinite(numero)
        ? Math.max(0, Math.min(100, numero))
        : 0;

      return `
        <div class="analise-linha analise-grafico">
          <div class="analise-grafico-topo">
            <span>${nome}</span>
            <strong>${valor}%</strong>
          </div>
          <div class="barra-fundo">
            <div class="barra-valor" style="width:${largura}%"></div>
          </div>
        </div>`;
    };

    painel.innerHTML = `
      <h3>📊 Análise estatística</h3>
      <p><strong>${esc(d.casa)}</strong> x <strong>${esc(d.fora)}</strong></p>

      <h4>Probabilidade de resultado</h4>
      <div class="analise-secao">
        ${linha('Vitória da casa',d.vitoriaCasa)}
        ${linha('Empate',d.empate)}
        ${linha('Vitória visitante',d.vitoriaFora)}
      </div>

      <h4>Mercado de gols</h4>
      <div class="analise-secao">
        ${linha('Mais de 1.5 gols',d.mais15)}
        ${linha('Menos de 1.5 gols',d.menos15)}
        ${linha('Mais de 2.5 gols',d.mais25)}
        ${linha('Menos de 2.5 gols',d.menos25)}
        ${linha('Mais de 3.5 gols',d.mais35)}
        ${linha('Menos de 3.5 gols',d.menos35)}
        ${linha('Mais de 0.5 gol',d.mais05)}
        ${linha('Menos de 0.5 gol',d.menos05)}
        ${linha('Ambas as equipes marcam',d.ambasMarcam)}
        ${linha('Ambas NÃO marcam',d.ambasNaoMarcam)}
      </div>

      <h4>Gols esperados</h4>
      <div class="analise-gols">
        <div><span>${esc(d.casa)}</span><strong>${d.golsEsperadosCasa}</strong></div>
        <div><span>${esc(d.fora)}</span><strong>${d.golsEsperadosFora}</strong></div>
      </div>

      <h4>Placar exato estimado</h4>
      <div class="analise-secao">
        ${d.placares.map(p=>linha(p.placar,p.probabilidade)).join('')}
      </div>

      <div class="analise-aviso">
        <strong>Confiabilidade: ${esc(d.confianca)}</strong><br>
        ${d.jogosHistoricos} participações históricas.<br>
        ${esc(d.aviso)}
      </div>

      <div class="actions">
        <button class="secondary"
          onclick="document.getElementById('analise-${id}').hidden=true">
          Fechar análise
        </button>
      </div>
    `;

  } catch(e) {
    painel.innerHTML = '<p>' + esc(e.message) + '</p>';
  }
}


// ACOMPANHAMENTO EXPANSIVEL DAS PARTIDAS
const temporizadoresAoVivo = {};


function alternarAoVivo(id) {
  const painel = document.getElementById('ao-vivo-' + id);
  if (!painel) return;

  if (!painel.hidden) {
    painel.hidden = true;
    clearInterval(temporizadoresAoVivo[id]);
    delete temporizadoresAoVivo[id];
    return;
  }

  painel.hidden = false;
  consultarEstatisticasAoVivo(id);

  clearInterval(temporizadoresAoVivo[id]);
  temporizadoresAoVivo[id] = setInterval(() => {
    const atual = document.getElementById('ao-vivo-' + id);
    if (atual && !atual.hidden) consultarEstatisticasAoVivo(id);
  }, 30000);
}



function traduzirEstatistica(nome) {
  const original = String(nome || '').trim();
  const n = original
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

  const mapa = {
    foulscommitted: 'Faltas cometidas',
    totalfouls: 'Faltas',
    yellowcards: 'Cartões amarelos',
    redcards: 'Cartões vermelhos',
    offsides: 'Impedimentos',
    woncorners: 'Escanteios',
    corners: 'Escanteios',
    saves: 'Defesas do goleiro',
    possessionpct: 'Posse de bola',
    possession: 'Posse de bola',
    totalshots: 'Finalizações',
    shotsontarget: 'Finalizações no alvo',
    shotpct: 'Precisão das finalizações',
    penaltykickgoals: 'Gols de pênalti',
    penaltykickshots: 'Cobranças de pênalti',
    penaltykickmisses: 'Pênaltis perdidos',
    penaltysaves: 'Pênaltis defendidos',
    accuratepasses: 'Passes certos',
    totalpasses: 'Passes',
    passpct: 'Precisão dos passes',
    accuratecrosses: 'Cruzamentos certos',
    totalcrosses: 'Cruzamentos',
    crosspct: 'Precisão dos cruzamentos',
    totallongballs: 'Bolas longas',
    accuratelongballs: 'Bolas longas certas',
    longballpct: 'Precisão das bolas longas',
    blockedshots: 'Chutes bloqueados',
    effectivetackles: 'Desarmes certos',
    totaltackles: 'Desarmes',
    tacklepct: 'Precisão dos desarmes',
    interceptions: 'Interceptações',
    effectiveclearance: 'Cortes',
    totalclearance: 'Cortes',
    clearances: 'Cortes',
    goals: 'Gols',
    assists: 'Assistências',
    attacks: 'Ataques',
    dangerousattacks: 'Ataques perigosos',
    touches: 'Toques na bola',
    bigchances: 'Grandes chances',
    hitwoodwork: 'Bolas na trave',
    duelswon: 'Disputas de bola vencidas',
    aerialswon: 'Disputas pelo alto vencidas',
    dribbles: 'Dribles',
    recoveries: 'Recuperações de bola',
    tackles: 'Desarmes',
    crosses: 'Cruzamentos',
    longballs: 'Bolas longas',
    throughballs: 'Enfiadas de bola',
    passes: 'Passes'
  };

  if (mapa[n]) return mapa[n];

  return original
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, letra => letra.toUpperCase());
}

function renderizarCampo(dados) {
  const equipes = dados?.equipes || [];
  const casa = equipes[0];
  const fora = equipes[1];

  const jogadores = equipes.flatMap((equipe, indice) =>
    (equipe?.jogadores || []).map(j => ({
      ...j,
      equipe: indice
    }))
  );

  const comPosicao = jogadores.filter(j => {
    const x = Number(j.x ?? j.posicaoX ?? j.coordenadas?.x);
    const y = Number(j.y ?? j.posicaoY ?? j.coordenadas?.y);
    return Number.isFinite(x) && Number.isFinite(y) &&
           x >= 0 && x <= 100 && y >= 0 && y <= 100;
  });

  const pontos = comPosicao.map(j => {
    const x = Number(j.x ?? j.posicaoX ?? j.coordenadas.x);
    const y = Number(j.y ?? j.posicaoY ?? j.coordenadas.y);
    const nome = esc(j.nome || j.name || j.numero || 'Jogador');
    return `<span class="jogador-campo equipe-${j.equipe}"
      style="left:${x}%;top:${y}%"
      title="${nome}">${esc(j.numero || j.number || '•')}</span>`;
  }).join('');

  return `
    <div class="campo-tatico campo-visual">
      <div class="campo-linha-meio"></div>
      <div class="campo-circulo-meio"></div>
      <div class="campo-area esquerda"></div>
      <div class="campo-area direita"></div>
      <div class="campo-gol esquerda"></div>
      <div class="campo-gol direita"></div>
      ${pontos}
      <div class="campo-legenda">
        <span>${esc(casa?.nome || 'Mandante')}</span>
        <span>${esc(fora?.nome || 'Visitante')}</span>
      </div>
      ${comPosicao.length
        ? `<div class="campo-status">Posições recebidas: ${comPosicao.length} jogadores</div>`
        : `<div class="campo-mensagem">
            ⚽ CAMPO TÁTICO<br>
            A ESPN não forneceu coordenadas de jogadores nesta partida.
            <br>O campo está pronto para receber posições reais.
          </div>`}
    </div>`;
}

async function consultarEstatisticasAoVivo(id) {
  const painel = document.getElementById('ao-vivo-' + id);
  if (!painel || painel.hidden) return;

  try {
    const resposta = await fetch('/api/jogos/' + id + '/ao-vivo');
    const dados = await resposta.json();

    const painelAtual = document.getElementById('ao-vivo-' + id);
    if (!painelAtual || painelAtual.hidden) return;

    if (!resposta.ok) throw new Error(dados.erro || 'Erro na consulta');

    if (!dados.disponivel) {
      painel.innerHTML = `
        <div class="cabecalho-estatisticas">📊 ESTATÍSTICAS DA PARTIDA</div>
        ${renderizarCampo(dados)}
        <div class="estatistica-aviso">
          ${esc(dados.mensagem || 'Estatisticas ainda indisponiveis.')}
          <br>Nova consulta automática em 30 segundos.
        </div>
      `;
      return;
    }

    const equipes = dados.equipes || [];
    const casa = equipes[0];
    const fora = equipes[1];

    const mapaCasa = new Map(
      (casa?.estatisticas || []).map(x => [traduzirEstatistica(x.nome), x.valor])
    );
    const mapaFora = new Map(
      (fora?.estatisticas || []).map(x => [traduzirEstatistica(x.nome), x.valor])
    );

    const nomes = [...new Set([
      ...mapaCasa.keys(),
      ...mapaFora.keys()
    ])];

    const linhas = nomes.map(nome => `
      <div class="estatistica-linha">
        <strong>${esc(mapaCasa.get(nome) ?? '—')}</strong>
        <span>${esc(traduzirEstatistica(nome))}</span>
        <strong>${esc(mapaFora.get(nome) ?? '—')}</strong>
      </div>
    `).join('');

    painel.innerHTML = `
      <div class="cabecalho-estatisticas">
        📊 ESTATÍSTICAS EM TEMPO REAL
      </div>

      ${renderizarCampo(dados)}

      <div class="estatistica-aviso">
        <strong>${esc(casa?.nome || 'Casa')}</strong>
        <span style="float:right"><strong>${esc(fora?.nome || 'Visitante')}</strong></span>
      </div>

      ${linhas || '<div class="estatistica-aviso">Nenhuma estatística detalhada recebida.</div>'}

      <div class="estatistica-horario">
        Fonte: ESPN · Consulta: ${dados.atualizadoEm
          ? new Date(dados.atualizadoEm).toLocaleTimeString('pt-BR')
          : 'agora'}.
        Atualização automática a cada 30 segundos.
      </div>
    `;

  } catch (erro) {
    painel.innerHTML = `
      <div class="estatistica-aviso">
        ${esc(erro.message)}. Tentaremos novamente automaticamente.
      </div>
    `;
  }
}


if (!window.casaLimpezaFinalizados) {
  window.casaLimpezaFinalizados = setInterval(() => {
    if (typeof renderizar === 'function') renderizar();
  }, 5000);
}
