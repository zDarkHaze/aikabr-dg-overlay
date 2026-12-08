'use strict';

const elements = Object.fromEntries(
  ['timer', 'leopold', 'taxed', 'tax', 'status', 'activate', 'close', 'ping', 'lap-clock',
    'session-count', 'session-rate', 'history-toggle', 'history', 'history-empty',
    'history-table', 'history-rows', 'history-pagination', 'history-newer',
    'history-older', 'history-page'].map(id => [id, document.getElementById(id)]),
);
const ROOT = document.querySelector('.panel');
const api = window.dungeonOverlay;
const numbers = new Intl.NumberFormat('pt-BR');
const rates = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const HOUR_MS = 3600000;
const LAPS_PER_PAGE = 5;
const gold = value => numbers.format(value) + ' G';
let state = null;
let showHistory = false;
let historyPage = 0;

function formatClock(elapsed, forceHours = false) {
  const seconds = Math.floor(Math.max(elapsed, 0) / 1000);
  const pad = value => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  return (hours || forceHours ? pad(hours) + ':' : '') + pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60);
}

function updateClock() {
  const now = Date.now();
  const session = state?.bank;
  const hasStart = Number.isFinite(session?.startedAt);
  const sessionElapsed = hasStart ? Math.max(0, (session.endedAt ?? now) - session.startedAt) : 0;
  const count = session?.endedRuns ?? 0;
  elements.timer.textContent = formatClock(sessionElapsed, true);
  elements['session-count'].textContent = numbers.format(count) + (count === 1 ? ' DG' : ' DGs');
  elements['session-rate'].textContent = (sessionElapsed > 0 ? rates.format(count * HOUR_MS / sessionElapsed) : '—') + ' DG/h';
  const lapElapsed = state?.phase === 'running' ? now - state.startedAt : state?.elapsedMs;
  elements['lap-clock'].hidden = state?.startedAt == null;
  if (!elements['lap-clock'].hidden) elements['lap-clock'].textContent = 'DG ' + formatClock(lapElapsed ?? 0);
  const activeLap = document.getElementById('active-lap-time');
  if (activeLap && state.phase === 'running') activeLap.textContent = formatClock(now - state.startedAt);
  const ping = state?.ping;
  elements.ping.textContent = ping && now - ping.time < state.pingExpiryMs ? ping.ms + ' ms' : '—';
}

function describe(status, phase, partial, sessionEnded) {
  const connection = {
    idle: 'Captura desativada',
    authorizing: 'Autorize no aviso do Windows',
    denied: 'Permissão recusada',
    'helper-error': 'Falha ao abrir o coletor',
    'network-error': 'Captura indisponível na rede',
    ambiguous: 'Mais de uma conexão do AIKABR',
    waiting: 'Aguardando o AIKABR',
    'game-closed': sessionEnded ? 'Sessão encerrada' : 'Aguardando o AIKABR',
    listening: 'Aguardando tráfego do AIKABR',
  };
  if (status !== 'connected') return connection[status] ?? 'Captura indisponível';
  if (phase === 'waiting') return 'Aguardando entrada na DG';
  if (phase === 'exit-observed') return 'Saída observada · entrada fora da captura';
  if (phase === 'interrupted') return 'Conexão interrompida · total parcial';
  return (phase === 'running' ? 'DG em andamento' : 'DG encerrada') + (partial ? ' · total parcial' : '');
}

function renderHistory() {
  const history = state?.bank?.laps ?? [];
  const laps = history.map((lap, index) => ({ ...lap, number: index + 1 }));
  if (state?.phase === 'running') {
    laps.push({ ...state, number: laps.length + 1, outcome: 'active' });
  }
  const totalPages = Math.max(1, Math.ceil(laps.length / LAPS_PER_PAGE));
  historyPage = Math.max(0, Math.min(historyPage, totalPages - 1));
  const offset = historyPage * LAPS_PER_PAGE;
  const fragment = document.createDocumentFragment();
  for (const lap of laps.reverse().slice(offset, offset + LAPS_PER_PAGE)) {
    const row = document.createElement('tr');
    const title = row.insertCell();
    title.textContent = 'DG ' + numbers.format(lap.number);
    if (lap.outcome !== 'ended' || lap.partial) {
      const label = document.createElement('small');
      label.textContent = lap.outcome === 'interrupted' ? 'Interrompida'
        : lap.outcome === 'active' ? 'Em andamento' : 'Parcial';
      title.append(label);
    }
    const time = row.insertCell();
    time.textContent = formatClock((lap.endedAt ?? Date.now()) - lap.startedAt);
    if (lap.outcome === 'active') time.id = 'active-lap-time';
    row.insertCell().textContent = gold(lap.leopoldGold);
    row.insertCell().textContent = gold(lap.taxedGold);
    fragment.append(row);
  }
  elements['history-rows'].replaceChildren(fragment);
  elements['history-empty'].hidden = laps.length > 0;
  elements['history-table'].hidden = laps.length === 0;
  elements['history-pagination'].hidden = totalPages <= 1;
  elements['history-page'].textContent = (historyPage + 1) + ' / ' + totalPages;
  elements['history-newer'].disabled = historyPage === 0;
  elements['history-older'].disabled = historyPage === totalPages - 1;
}

function render(next) {
  if (!next) return;
  state = next;
  ROOT.dataset.running = String(next.phase === 'running');
  const values = next.bank;
  elements.status.textContent = describe(next.status, next.phase, values?.partial, next.bank?.endedAt != null);
  if (next.status === 'connected' && next.phase === 'waiting' && values?.startedAt != null) {
    elements.status.textContent = 'Aguardando nova DG' + (values.partial ? ' · parcial' : '');
  }
  elements.tax.textContent = next.tax + '%';
  elements.activate.hidden = !['idle', 'denied', 'helper-error'].includes(next.status);
  elements.activate.textContent = next.status === 'idle' ? 'Ativar captura' : 'Tentar de novo';
  const showValues = values && (values.startedAt != null || values.units > 0);
  const estimate = value => showValues ? gold(value) : '—';
  elements.leopold.textContent = estimate(values?.leopoldGold);
  elements.taxed.textContent = estimate(values?.taxedGold);
  if (showHistory) renderHistory();
  updateClock();
}

elements.activate.addEventListener('click', () => api.capture());
elements.close.addEventListener('click', () => api.close());
elements['history-toggle'].addEventListener('click', () => {
  showHistory = !showHistory;
  elements.history.hidden = !showHistory;
  elements['history-toggle'].setAttribute('aria-expanded', String(showHistory));
  elements['history-toggle'].textContent = showHistory ? 'Recolher' : 'Histórico';
  if (showHistory) renderHistory();
  api.history(showHistory);
});
elements['history-newer'].addEventListener('click', () => { historyPage--; renderHistory(); });
elements['history-older'].addEventListener('click', () => { historyPage++; renderHistory(); });
api.onChange(render);
api.current().then(render);
setInterval(updateClock, 200);
