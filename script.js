'use strict';

/* ============================================================================
   1. CONFIGURAÇÃO
   Fonte das questões: API pública enem.dev (provas e gabaritos oficiais do INEP).
   Os microdados do INEP trazem apenas dados de participantes/itens, sem o texto
   das questões, por isso não servem como banco de questões.
   ============================================================================ */
const API = 'https://api.enem.dev/v1';
const LETRAS = ['A', 'B', 'C', 'D', 'E'];
const STORAGE_KEY = 'simuladorEnem.edicoesFeitas';
const ANOS_FALLBACK = Array.from({ length: 15 }, (_, i) => 2009 + i); // 2009–2023
const TEMPO_SEG = { tempo: 5 * 3600, rapido: 30 * 60 };
const QTD = { materia: 30, rapido: 10 };

const DISCIPLINAS = {
    'linguagens': 'Linguagens',
    'ciencias-humanas': 'Ciências Humanas',
    'ciencias-natureza': 'Ciências da Natureza',
    'matematica': 'Matemática'
};
const DIAS = {
    1: ['linguagens', 'ciencias-humanas'],
    2: ['ciencias-natureza', 'matematica']
};
const AREAS = {
    matematica: { rotulo: 'Matemática', filtro: q => q.disciplina === 'matematica' },
    portugues: { rotulo: 'Língua Portuguesa', filtro: q => q.disciplina === 'linguagens' && !q.idioma },
    humanas: { rotulo: 'Ciências Humanas', filtro: q => q.disciplina === 'ciencias-humanas' },
    natureza: { rotulo: 'Ciências da Natureza', filtro: q => q.disciplina === 'ciencias-natureza' }
};
const IDIOMAS = { ingles: 'Inglês', espanhol: 'Espanhol' };
const TITULOS_MODO = {
    livre: 'Tempo Livre', tempo: 'Com Tempo', materia: 'Modo Matéria', rapido: 'Modo Rápido'
};

/* ============================================================================
   2. ESTADO E ELEMENTOS
   ============================================================================ */
const $ = id => document.getElementById(id);
const els = Object.fromEntries([
    'modoAtivoLabel', 'timerDisplay', 'btnVoltarMenu', 'menuScreen', 'configScreen', 'examScreen',
    'resultScreen', 'totalEdicoesSpan', 'edicoesFeitasSpan', 'btnResetHistorico', 'configTitle',
    'configOptions', 'configErro', 'btnCancelarConfig', 'btnConfirmarInicio', 'qNumeroLabel',
    'qAreaBadge', 'qEdicaoBadge', 'qEnunciado', 'qOpcoes', 'btnAnterior', 'btnLimparResposta',
    'btnProxima', 'respondidasCount', 'totalQuestoesCount', 'gabaritoGrid', 'btnFinalizarProva',
    'resultSubtitulo', 'resAcertos', 'resErros', 'resAproveitamento', 'btnNovoSimulado',
    'reviewList', 'loadingOverlay', 'loadingTexto'
].map(id => [id, $(id)]));

const state = {
    anos: ANOS_FALLBACK,
    cache: new Map(),
    modo: null,
    questoes: [],
    respostas: {},
    indice: 0,
    ano: null,
    timerId: null,
    fimTimestamp: 0,
    encerradoPorTempo: false
};

/* ============================================================================
   3. UTILITÁRIOS
   ============================================================================ */
const escapar = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Converte o markdown básico das questões em HTML seguro (imagens só via https). */
function md(texto) {
    return escapar(texto)
        .replace(/!\[([^\]"]*)\]\((https:\/\/[^)\s"]+)\)/g, '<img src="$2" alt="$1" loading="lazy">')
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
        .split(/\n{2,}/).filter(p => p.trim())
        .map(p => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
}

function embaralhar(lista) {
    const a = [...lista];
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

const formatarTempo = seg => {
    const pad = n => String(n).padStart(2, '0');
    return `${pad(Math.floor(seg / 3600))}:${pad(Math.floor((seg % 3600) / 60))}:${pad(seg % 60)}`;
};

function mostrarCarregando(texto) {
    els.loadingTexto.textContent = texto || '';
    els.loadingOverlay.classList.toggle('hidden', !texto);
}

function mostrarTela(nome) {
    ['menu', 'config', 'exam', 'result'].forEach(t =>
        $(`${t}Screen`).classList.toggle('hidden', t !== nome));
    const emProva = nome === 'exam';
    els.btnVoltarMenu.classList.toggle('hidden', nome === 'menu');
    els.timerDisplay.classList.toggle('hidden', !(emProva && TEMPO_SEG[state.modo]));
    els.modoAtivoLabel.textContent = nome === 'menu' ? 'Menu Principal' : (TITULOS_MODO[state.modo] || '');
    if (nome === 'menu') pararTimer();
    window.scrollTo({ top: 0 });
}

/* ============================================================================
   4. HISTÓRICO DE EDIÇÕES (evita repetir)
   ============================================================================ */
function lerFeitas() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || []; } catch { return []; }
}
function salvarFeitas(lista) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(lista)); } catch { /* sem armazenamento */ }
}
function atualizarContadores() {
    els.totalEdicoesSpan.textContent = state.anos.length;
    els.edicoesFeitasSpan.textContent = lerFeitas().filter(a => state.anos.includes(a)).length;
}
function sortearEdicao(tentadas) {
    let feitas = lerFeitas();
    let pool = state.anos.filter(a => !feitas.includes(a) && !tentadas.has(a));
    if (!pool.length) { // todas já feitas: recomeça o ciclo
        salvarFeitas([]);
        pool = state.anos.filter(a => !tentadas.has(a));
    }
    return pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
}

/* ============================================================================
   5. ACESSO À API
   ============================================================================ */
async function carregarEdicoesDisponiveis() {
    try {
        const r = await fetch(`${API}/exams`);
        if (!r.ok) throw new Error();
        const dados = await r.json();
        const lista = Array.isArray(dados) ? dados : (dados.exams || []);
        const anos = lista.map(e => Number(e.year)).filter(Boolean).sort();
        if (anos.length) state.anos = anos;
    } catch { /* mantém a lista padrão */ }
    atualizarContadores();
}

async function buscarPagina(ano, idioma, offset) {
    const p = new URLSearchParams({ limit: 50, offset });
    if (idioma) p.set('language', idioma);
    let r = await fetch(`${API}/exams/${ano}/questions?${p}`);
    if (!r.ok && idioma) { // edição sem opção de idioma
        p.delete('language');
        r = await fetch(`${API}/exams/${ano}/questions?${p}`);
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
}

function normalizar(raw, ano) {
    const alternativas = (raw.alternatives || []).map(a => ({
        letra: a.letter, texto: a.text || '', arquivo: a.file || null, correta: !!a.isCorrect
    }));
    const gabarito = raw.correctAlternative || alternativas.find(a => a.correta)?.letra;
    return {
        ano, indice: raw.index, disciplina: raw.discipline, idioma: raw.language || null,
        contexto: raw.context || '', intro: raw.alternativesIntroduction || '',
        alternativas, gabarito
    };
}

/** Baixa todas as questões válidas (com gabarito) de uma edição, com cache. */
async function buscarQuestoes(ano, idioma) {
    const chave = `${ano}|${idioma || ''}`;
    if (state.cache.has(chave)) return state.cache.get(chave);

    const brutas = [];
    for (let offset = 0; ; offset += 50) {
        const pagina = await buscarPagina(ano, idioma, offset);
        const lote = pagina.questions || [];
        brutas.push(...lote);
        if (!(pagina.metadata?.hasMore ?? lote.length === 50)) break;
    }
    const questoes = brutas.map(q => normalizar(q, ano))
        .filter(q => LETRAS.includes(q.gabarito) && q.alternativas.length >= 2) // ignora anuladas
        .filter(q => !q.idioma || q.idioma === idioma)
        .sort((a, b) => a.indice - b.indice);
    state.cache.set(chave, questoes);
    return questoes;
}

/** Sorteia uma edição inédita e devolve as questões filtradas para o modo. */
async function carregarEdicao({ idioma, filtro, minimo }) {
    const tentadas = new Set();
    let falhas = 0;
    for (;;) {
        const ano = sortearEdicao(tentadas);
        if (ano === null || falhas >= 3) throw new Error('Não foi possível carregar questões. Verifique sua conexão e tente novamente.');
        tentadas.add(ano);
        mostrarCarregando(`Carregando ENEM ${ano}…`);
        try {
            const selecionadas = (await buscarQuestoes(ano, idioma)).filter(filtro);
            if (selecionadas.length >= minimo) {
                salvarFeitas([...new Set([...lerFeitas(), ano])]);
                return { ano, questoes: selecionadas };
            }
        } catch { falhas++; }
    }
}

/* ============================================================================
   6. CONFIGURAÇÃO DOS MODOS
   ============================================================================ */
function grupoRadio(nome, titulo, opcoes) {
    const itens = Object.entries(opcoes).map(([valor, rotulo], i) => `
        <label class="radio-option">
            <input type="radio" name="${nome}" value="${valor}" ${i === 0 ? 'checked' : ''}> ${rotulo}
        </label>`).join('');
    return `<div class="config-group" id="grupo-${nome}"><label>${titulo}</label><div class="radio-row">${itens}</div></div>`;
}
const valorRadio = nome => document.querySelector(`input[name="${nome}"]:checked`)?.value;
const rotulosAreas = () => Object.fromEntries(Object.entries(AREAS).map(([k, v]) => [k, v.rotulo]));

function abrirConfiguracao(modo) {
    state.modo = modo;
    els.configTitle.textContent = TITULOS_MODO[modo];
    els.configErro.classList.add('hidden');

    let html = '';
    if (modo === 'livre') {
        html = '<p class="config-nota">Todas as questões de uma edição aleatória, sem temporizador.</p>'
            + grupoRadio('idioma', 'Língua estrangeira', IDIOMAS);
    } else if (modo === 'tempo') {
        html = grupoRadio('dia', 'Dia de prova', {
            1: '1º Dia — Linguagens e Ciências Humanas', 2: '2º Dia — Ciências da Natureza e Matemática'
        }) + grupoRadio('idioma', 'Língua estrangeira (1º Dia)', IDIOMAS)
            + '<p class="config-nota">Duração: 5 horas, sem redação. Questões em branco quando o tempo acabar não contam como acerto.</p>';
    } else {
        html = grupoRadio('area', 'Conteúdo', rotulosAreas())
            + `<p class="config-nota">${modo === 'rapido' ? '10 questões em 30 minutos.' : 'Até 30 questões, sem tempo.'}</p>`;
    }
    els.configOptions.innerHTML = html;

    if (modo === 'tempo') {
        const alternarIdioma = () =>
            $('grupo-idioma').classList.toggle('hidden', valorRadio('dia') !== '1');
        document.querySelectorAll('input[name="dia"]').forEach(r => r.addEventListener('change', alternarIdioma));
        alternarIdioma();
    }
    mostrarTela('config');
}

/** Monta os parâmetros de busca/filtro a partir das escolhas do usuário. */
function montarPedido(modo) {
    if (modo === 'livre') {
        return { idioma: valorRadio('idioma'), filtro: () => true, minimo: 20, quantidade: Infinity };
    }
    if (modo === 'tempo') {
        const dia = Number(valorRadio('dia'));
        return {
            idioma: dia === 1 ? valorRadio('idioma') : null,
            filtro: q => DIAS[dia].includes(q.disciplina), minimo: 20, quantidade: Infinity
        };
    }
    const area = AREAS[valorRadio('area')];
    return { idioma: null, filtro: area.filtro, minimo: QTD[modo], quantidade: QTD[modo] };
}

/* ============================================================================
   7. INÍCIO DA PROVA E TEMPORIZADOR
   ============================================================================ */
async function iniciarProva() {
    const modo = state.modo;
    const pedido = montarPedido(modo);
    els.btnConfirmarInicio.disabled = true;
    els.configErro.classList.add('hidden');
    try {
        const { ano, questoes } = await carregarEdicao(pedido);
        state.ano = ano;
        state.questoes = pedido.quantidade === Infinity
            ? questoes
            : embaralhar(questoes).slice(0, pedido.quantidade).sort((a, b) => a.indice - b.indice);
        state.respostas = {};
        state.indice = 0;
        state.encerradoPorTempo = false;
        els.totalQuestoesCount.textContent = state.questoes.length;
        mostrarTela('exam');
        if (TEMPO_SEG[modo]) iniciarTimer(TEMPO_SEG[modo]);
        renderizar();
    } catch (e) {
        els.configErro.textContent = e.message;
        els.configErro.classList.remove('hidden');
    } finally {
        mostrarCarregando('');
        els.btnConfirmarInicio.disabled = false;
    }
}

function pararTimer() {
    clearInterval(state.timerId);
    state.timerId = null;
}
function iniciarTimer(segundos) {
    pararTimer();
    state.fimTimestamp = Date.now() + segundos * 1000;
    const tick = () => {
        const restante = Math.max(0, Math.ceil((state.fimTimestamp - Date.now()) / 1000));
        els.timerDisplay.textContent = formatarTempo(restante);
        els.timerDisplay.classList.toggle('alerta', restante <= segundos * 0.1);
        if (restante === 0) {
            state.encerradoPorTempo = true;
            encerrarDesafio();
        }
    };
    tick();
    state.timerId = setInterval(tick, 500);
}

/* ============================================================================
   8. RENDERIZAÇÃO DA PROVA
   ============================================================================ */
const rotuloAreaQuestao = q => q.idioma ? `Língua Estrangeira (${IDIOMAS[q.idioma]})`
    : q.disciplina === 'linguagens' ? 'Linguagens e Português' : DISCIPLINAS[q.disciplina] || '';

function htmlAlternativa(a) {
    const img = a.arquivo?.startsWith('https://') ? `<img src="${a.arquivo}" alt="" loading="lazy">` : '';
    return `<span class="opcao-letra">${a.letra}</span><span class="opcao-texto">${md(a.texto)}${img}</span>`;
}

function renderizar() {
    const q = state.questoes[state.indice];
    els.qNumeroLabel.textContent = `Questão ${state.indice + 1} de ${state.questoes.length}`;
    els.qAreaBadge.textContent = rotuloAreaQuestao(q);
    els.qEdicaoBadge.textContent = `ENEM ${q.ano}`;
    els.qEnunciado.innerHTML = md(q.contexto) + md(q.intro);

    els.qOpcoes.innerHTML = '';
    q.alternativas.forEach(a => {
        const div = document.createElement('div');
        div.className = 'opcao-item' + (state.respostas[state.indice] === a.letra ? ' selecionada' : '');
        div.innerHTML = htmlAlternativa(a);
        div.addEventListener('click', () => { state.respostas[state.indice] = a.letra; renderizar(); });
        els.qOpcoes.appendChild(div);
    });

    els.btnAnterior.disabled = state.indice === 0;
    els.btnProxima.disabled = state.indice === state.questoes.length - 1;
    renderizarGabarito();
}

function renderizarGabarito() {
    els.respondidasCount.textContent = Object.keys(state.respostas).length;
    els.gabaritoGrid.innerHTML = '';
    state.questoes.forEach((_, i) => {
        const btn = document.createElement('button');
        btn.className = 'gab-btn' + (i === state.indice ? ' atual' : '') + (state.respostas[i] ? ' respondida' : '');
        btn.textContent = i + 1;
        btn.title = state.respostas[i] ? `Marcada: ${state.respostas[i]}` : 'Em branco';
        btn.addEventListener('click', () => { state.indice = i; renderizar(); });
        els.gabaritoGrid.appendChild(btn);
    });
}

/* ============================================================================
   9. RESULTADO E CONFERÊNCIA COM O GABARITO OFICIAL
   ============================================================================ */
function encerrarDesafio() {
    pararTimer();
    let acertos = 0;
    els.reviewList.innerHTML = '';

    state.questoes.forEach((q, i) => {
        const marcada = state.respostas[i] || null; // em branco nunca conta como acerto
        const acertou = marcada === q.gabarito;
        if (acertou) acertos++;

        const alts = q.alternativas.map(a => {
            const cls = a.letra === q.gabarito ? ' correta' : (a.letra === marcada ? ' marcada-errada' : '');
            return `<div class="rev-alt${cls}">${htmlAlternativa(a)}</div>`;
        }).join('');

        const item = document.createElement('article');
        item.className = 'review-item' + (acertou ? '' : ' errada');
        item.innerHTML = `
            <div class="review-item-head">
                <span>Questão ${i + 1} · ${rotuloAreaQuestao(q)} · ENEM ${q.ano}</span>
                <span>${acertou ? '✅ Acerto' : (marcada ? '❌ Erro' : '➖ Em branco')}</span>
            </div>
            <p><strong>Sua resposta:</strong> ${marcada || 'Não respondida'} | <strong>Gabarito oficial:</strong> ${q.gabarito}</p>
            <details class="review-detalhes">
                <summary>Ver enunciado e alternativas</summary>
                <div class="q-enunciado">${md(q.contexto)}${md(q.intro)}</div>
                <div class="q-opcoes">${alts}</div>
            </details>`;
        els.reviewList.appendChild(item);
    });

    const total = state.questoes.length;
    els.resAcertos.textContent = acertos;
    els.resErros.textContent = total - acertos;
    els.resAproveitamento.textContent = `${total ? Math.round((acertos / total) * 100) : 0}%`;
    els.resultSubtitulo.textContent = state.encerradoPorTempo
        ? 'O tempo acabou! Questões não respondidas não foram contabilizadas como acertos.'
        : `Simulado concluído (edição base: ENEM ${state.ano}).`;
    mostrarTela('result');
}

/* ============================================================================
   10. EVENTOS E INICIALIZAÇÃO
   ============================================================================ */
document.querySelectorAll('.mode-card .btn').forEach(btn =>
    btn.addEventListener('click', () => abrirConfiguracao(btn.closest('.mode-card').dataset.mode)));

els.btnConfirmarInicio.addEventListener('click', iniciarProva);
els.btnCancelarConfig.addEventListener('click', () => mostrarTela('menu'));
els.btnNovoSimulado.addEventListener('click', () => mostrarTela('menu'));
els.btnVoltarMenu.addEventListener('click', () => {
    const emProva = !els.examScreen.classList.contains('hidden');
    if (!emProva || confirm('Sair da prova? Seu progresso será perdido.')) mostrarTela('menu');
});
els.btnResetHistorico.addEventListener('click', () => { salvarFeitas([]); atualizarContadores(); });
els.btnAnterior.addEventListener('click', () => { state.indice--; renderizar(); });
els.btnProxima.addEventListener('click', () => { state.indice++; renderizar(); });
els.btnLimparResposta.addEventListener('click', () => { delete state.respostas[state.indice]; renderizar(); });
els.btnFinalizarProva.addEventListener('click', () => {
    if (confirm('Deseja encerrar e conferir o gabarito?')) encerrarDesafio();
});

atualizarContadores();
carregarEdicoesDisponiveis();
