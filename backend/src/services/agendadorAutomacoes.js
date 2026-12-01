// Agendador das rotinas bancárias no GitHub (repositório automacoes-odoo).
//
// Por quê: o agendamento (cron) do próprio GitHub é "melhor esforço" e, na prática, roda só 2 a 3 vezes por dia,
// em vez de a cada 10 minutos ou de hora em hora. Este agendador, que roda dentro do servidor, aperta o botão
// das rotinas (workflow_dispatch) nos horários combinados. Quem fala com os bancos continua sendo o GitHub.
//
// O que dispara (só em dias úteis, 08h às 18h de Brasília):
//   - "Pix Itaú (Odoo)": a cada AGENDADOR_ITAU_MIN minutos (padrão 15), modo "enviar" (envia os Pix lançados,
//     acompanha o banco, lança no Yampa); às 18h30 o modo "resumo" (e-mail com os Pix pagos e os comprovantes);
//   - "Santander — boletos": a cada AGENDADOR_SANTANDER_MIN minutos (padrão 60), como reserva do disparo na hora
//     feito pelas automações do Odoo (rota /api/odoo/webhooks/santander).
//
// Variáveis de ambiente:
//   GITHUB_DISPATCH_TOKEN   token com permissão de Actions (escrita) no repositório automacoes-odoo (obrigatória)
//   AGENDADOR_ATIVO         "false" desliga tudo (padrão: ligado quando há GITHUB_DISPATCH_TOKEN)
//   AGENDADOR_ITAU          "false" desliga só o Itaú
//   AGENDADOR_SANTANDER     "false" desliga só o Santander
//   AGENDADOR_ITAU_MIN, AGENDADOR_SANTANDER_MIN   intervalos em minutos (mínimo 5)
//
// Cada disparo consome cerca de 1 minuto de execução do GitHub Actions; por isso os intervalos são configuráveis.

const axios = require('axios');

const REPO = 'app-os-inovatech/automacoes-odoo';
const HORA_INICIO = 8;
const HORA_FIM = 18; // até 17h59
const FUSO = 'America/Sao_Paulo';

const estado = { iniciadoEm: null, disparos: {}, ultimosErros: [] };

function agoraBrasilia(d = new Date()) {
  const partes = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: FUSO, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d).map((p) => [p.type, p.value]));
  const dia = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 0 }[partes.weekday];
  return { diaSemana: dia, hora: Number(partes.hour) % 24, minuto: Number(partes.minute) };
}

const diaUtil = (a) => a.diaSemana >= 1 && a.diaSemana <= 5;
const emExpediente = (a) => diaUtil(a) && a.hora >= HORA_INICIO && a.hora < HORA_FIM;

function minutos(nome, padrao) {
  const n = Number(process.env[nome]);
  return Number.isFinite(n) && n >= 5 ? n : padrao;
}

async function disparar(arquivo, inputs) {
  const url = `https://api.github.com/repos/${REPO}/actions/workflows/${arquivo}/dispatches`;
  await axios.post(url, { ref: 'main', ...(inputs ? { inputs } : {}) }, {
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_DISPATCH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    timeout: 15000,
  });
}

async function executar(nome, arquivo, inputs) {
  estado.disparos[nome] = { em: new Date().toISOString(), ok: null };
  try {
    await disparar(arquivo, inputs);
    estado.disparos[nome].ok = true;
    console.log(`Agendador: ${nome} disparado no GitHub`);
  } catch (e) {
    const motivo = e.response ? `GitHub ${e.response.status}${e.response.status === 401 || e.response.status === 403 || e.response.status === 404 ? ' (confira o GITHUB_DISPATCH_TOKEN)' : ''}` : e.message;
    estado.disparos[nome].ok = false;
    estado.ultimosErros = [{ em: new Date().toISOString(), nome, motivo }, ...estado.ultimosErros].slice(0, 5);
    console.error(`Agendador: ${nome} falhou: ${motivo}`);
  }
}

function iniciar() {
  if (process.env.AGENDADOR_ATIVO === 'false') return console.log('Agendador de automações: desligado (AGENDADOR_ATIVO=false)');
  if (!process.env.GITHUB_DISPATCH_TOKEN) return console.log('Agendador de automações: GITHUB_DISPATCH_TOKEN ausente; não iniciado');
  const itauMin = minutos('AGENDADOR_ITAU_MIN', 15);
  const santanderMin = minutos('AGENDADOR_SANTANDER_MIN', 60);
  const itauLigado = process.env.AGENDADOR_ITAU !== 'false';
  const santanderLigado = process.env.AGENDADOR_SANTANDER !== 'false';
  estado.iniciadoEm = new Date().toISOString();
  console.log(`Agendador de automações: ligado (Itaú ${itauLigado ? `a cada ${itauMin} min` : 'desligado'}, Santander ${santanderLigado ? `a cada ${santanderMin} min` : 'desligado'}; dias úteis, ${HORA_INICIO}h às ${HORA_FIM}h)`);

  const inicio = Date.now(); // espera um intervalo inteiro após cada reinício do servidor, para não disparar em rajada
  let ultimoItau = inicio;
  let ultimoSantander = inicio;
  let resumoDoDia = null;

  const t = setInterval(() => {
    const a = agoraBrasilia();
    const agora = Date.now();
    if (emExpediente(a)) {
      if (itauLigado && agora - ultimoItau >= itauMin * 60000) {
        ultimoItau = agora;
        executar('Pix Itaú', 'itau-pix.yml', { modo: 'enviar', empresa: 'INOVAGUIL', confirmar: 'PAGAR' });
      }
      if (santanderLigado && agora - ultimoSantander >= santanderMin * 60000) {
        ultimoSantander = agora;
        executar('Santander', 'santander-boletos.yml');
      }
    }
    // resumo dos Pix pagos, uma vez por dia útil, às 18h30
    const chave = `${new Date(agora - 3 * 3600000).toISOString().slice(0, 10)}`;
    if (itauLigado && diaUtil(a) && a.hora === 18 && a.minuto >= 30 && a.minuto < 45 && resumoDoDia !== chave) {
      resumoDoDia = chave;
      executar('Resumo Pix Itaú', 'itau-pix.yml', { modo: 'resumo', empresa: 'INOVAGUIL', dias: '1' });
    }
  }, 60000);
  t.unref();
}

module.exports = { iniciar, estado, agoraBrasilia, emExpediente };
