import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

fs.mkdirSync(path.join(config.dataDir, "uploads"), { recursive: true });

export const db = new Database(path.join(config.dataDir, "ocorrencias.db"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS ocorrencias (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  protocolo TEXT NOT NULL UNIQUE,
  canal TEXT NOT NULL,
  pedido TEXT NOT NULL,
  tipo TEXT NOT NULL,
  descricao TEXT NOT NULL,
  nome TEXT NOT NULL,
  email TEXT NOT NULL,
  telefone TEXT,
  status TEXT NOT NULL DEFAULT 'nova',
  tiny_status TEXT NOT NULL DEFAULT 'desligado',
  tiny_json TEXT,
  ip_hash TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_oc_email ON ocorrencias(email);
CREATE INDEX IF NOT EXISTS idx_oc_status ON ocorrencias(status);

CREATE TABLE IF NOT EXISTS anexos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ocorrencia_id INTEGER NOT NULL REFERENCES ocorrencias(id) ON DELETE CASCADE,
  arquivo TEXT NOT NULL,
  original TEXT NOT NULL,
  mime TEXT NOT NULL,
  tamanho INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS eventos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ocorrencia_id INTEGER NOT NULL REFERENCES ocorrencias(id) ON DELETE CASCADE,
  texto TEXT NOT NULL,
  publico INTEGER NOT NULL DEFAULT 0,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// ---------- v1.2.0: painel interno ----------
db.exec(`
CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  senha_hash TEXT NOT NULL,
  papel TEXT NOT NULL CHECK (papel IN ('gerente','atendimento')),
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  ultimo_login TEXT
);

CREATE TABLE IF NOT EXISTS sessoes (
  token_hash TEXT PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  expira_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chaves_api (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  prefixo TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  ativa INTEGER NOT NULL DEFAULT 1,
  criado_por TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  ultimo_uso TEXT
);
`);

// Quem fez cada evento do histórico (nulo = o próprio cliente / sistema)
const colunasEventos = (db.prepare("PRAGMA table_info(eventos)").all() as { name: string }[]).map((c) => c.name);
if (!colunasEventos.includes("autor")) db.exec("ALTER TABLE eventos ADD COLUMN autor TEXT");

// ---------- v1.2.0: reclamações do Mercado Livre ----------
const colunasOc = (db.prepare("PRAGMA table_info(ocorrencias)").all() as { name: string }[]).map((c) => c.name);
if (!colunasOc.includes("origem")) db.exec("ALTER TABLE ocorrencias ADD COLUMN origem TEXT NOT NULL DEFAULT 'formulario'");
if (!colunasOc.includes("ml_claim_id")) db.exec("ALTER TABLE ocorrencias ADD COLUMN ml_claim_id TEXT");
if (!colunasOc.includes("ml_json")) db.exec("ALTER TABLE ocorrencias ADD COLUMN ml_json TEXT");
if (!colunasOc.includes("anonimizada")) db.exec("ALTER TABLE ocorrencias ADD COLUMN anonimizada INTEGER NOT NULL DEFAULT 0");
if (!colunasOc.includes("produto_json")) db.exec("ALTER TABLE ocorrencias ADD COLUMN produto_json TEXT");
if (!colunasOc.includes("prazo_em")) db.exec("ALTER TABLE ocorrencias ADD COLUMN prazo_em TEXT");
db.exec(`
CREATE UNIQUE INDEX IF NOT EXISTS idx_oc_claim ON ocorrencias(ml_claim_id) WHERE ml_claim_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_oc_origem ON ocorrencias(origem);

CREATE TABLE IF NOT EXISTS ml_conexao (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  user_id TEXT NOT NULL,
  nickname TEXT,
  access_enc TEXT NOT NULL,
  refresh_enc TEXT NOT NULL,
  expira_em TEXT NOT NULL,
  scope TEXT,
  conectado_em TEXT NOT NULL DEFAULT (datetime('now')),
  ultima_sync TEXT,
  ultimo_erro TEXT
);

CREATE TABLE IF NOT EXISTS ml_estados (
  state TEXT PRIMARY KEY,
  usuario_id INTEGER NOT NULL,
  expira_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ml_mensagens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ocorrencia_id INTEGER NOT NULL REFERENCES ocorrencias(id) ON DELETE CASCADE,
  chave TEXT NOT NULL UNIQUE,
  remetente TEXT NOT NULL,
  destinatario TEXT,
  texto TEXT NOT NULL,
  anexos INTEGER NOT NULL DEFAULT 0,
  autor TEXT,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mlmsg_oc ON ml_mensagens(ocorrencia_id);

CREATE TABLE IF NOT EXISTS ml_envios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id TEXT NOT NULL,
  texto_hash TEXT NOT NULL,
  autor TEXT NOT NULL,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

-- v1.3.0
CREATE TABLE IF NOT EXISTS redefinicoes (
  token_hash TEXT PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira_em TEXT NOT NULL,
  usado INTEGER NOT NULL DEFAULT 0,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS modelos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  titulo TEXT NOT NULL,
  texto TEXT NOT NULL,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS alertas_prazo (
  ocorrencia_id INTEGER NOT NULL REFERENCES ocorrencias(id) ON DELETE CASCADE,
  limiar INTEGER NOT NULL,
  prazo_em TEXT NOT NULL,
  enviado_em TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (ocorrencia_id, limiar, prazo_em)
);

CREATE TABLE IF NOT EXISTS rotinas_estado (
  chave TEXT PRIMARY KEY,
  valor TEXT NOT NULL
);
`);

// Modelos de resposta iniciais (só na primeira vez)
if ((db.prepare("SELECT COUNT(*) AS n FROM modelos").get() as { n: number }).n === 0) {
  const ins = db.prepare("INSERT INTO modelos (titulo, texto) VALUES (?, ?)");
  ins.run("Recebemos e estamos analisando", "Olá, {nome}! Recebemos a sua ocorrência {protocolo} e já estamos analisando o pedido {pedido}. Retornamos em breve com uma solução.");
  ins.run("Pedir fotos do produto", "Olá, {nome}! Para avançar com o pedido {pedido}, pode nos enviar fotos do produto e da embalagem, mostrando o problema? Agradecemos a ajuda.");
  ins.run("Novo envio / troca autorizada", "Olá, {nome}! Vamos resolver: enviaremos um novo produto referente ao pedido {pedido}. Assim que for despachado, enviaremos o rastreio. Obrigado pela paciência.");
  ins.run("Encerramento", "Olá, {nome}! Consideramos a ocorrência {protocolo} resolvida. Se ainda houver algo pendente, é só responder por aqui. Obrigado!");
}

// v1.4.0
const colunasUsr = (db.prepare("PRAGMA table_info(usuarios)").all() as { name: string }[]).map((c) => c.name);
if (!colunasUsr.includes("avisar_email")) db.exec("ALTER TABLE usuarios ADD COLUMN avisar_email INTEGER NOT NULL DEFAULT 0");
db.exec(`
CREATE TABLE IF NOT EXISTS registro (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL,
  usuario_id INTEGER,
  email TEXT,
  detalhe TEXT,
  ip TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_registro_tipo ON registro(tipo, criado_em);
-- Reclamações do ML que foram apagadas/anonimizadas a pedido do titular: não voltam na sincronização
CREATE TABLE IF NOT EXISTS ml_ignorados (claim_id TEXT PRIMARY KEY, criado_em TEXT NOT NULL DEFAULT (datetime('now')));
`);

// ---------- v1.6.0: mensagens do cliente, desfecho e pesquisa de satisfação ----------
const colunasOc16 = (db.prepare("PRAGMA table_info(ocorrencias)").all() as { name: string }[]).map((c) => c.name);
if (!colunasOc16.includes("desfecho")) db.exec("ALTER TABLE ocorrencias ADD COLUMN desfecho TEXT");
if (!colunasOc16.includes("custo_centavos")) db.exec("ALTER TABLE ocorrencias ADD COLUMN custo_centavos INTEGER");
if (!colunasOc16.includes("resolvida_em")) db.exec("ALTER TABLE ocorrencias ADD COLUMN resolvida_em TEXT");
const colunasEv16 = (db.prepare("PRAGMA table_info(eventos)").all() as { name: string }[]).map((c) => c.name);
// Mensagem escrita pelo próprio cliente na página de consulta
if (!colunasEv16.includes("do_cliente")) db.exec("ALTER TABLE eventos ADD COLUMN do_cliente INTEGER NOT NULL DEFAULT 0");
db.exec(`
CREATE TABLE IF NOT EXISTS pesquisas (
  ocorrencia_id INTEGER PRIMARY KEY REFERENCES ocorrencias(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  enviada_em TEXT NOT NULL DEFAULT (datetime('now')),
  nota INTEGER CHECK (nota BETWEEN 1 AND 5),
  comentario TEXT,
  respondida_em TEXT
);
`);

// ---------- v1.7.0: responsável pela ocorrência ----------
if (!(db.prepare("PRAGMA table_info(ocorrencias)").all() as { name: string }[]).some((c) => c.name === "responsavel_id"))
  db.exec("ALTER TABLE ocorrencias ADD COLUMN responsavel_id INTEGER");
db.exec("CREATE INDEX IF NOT EXISTS idx_oc_responsavel ON ocorrencias(responsavel_id)");

// ---------- v1.8.0: devoluções do Mercado Livre ----------
db.exec(`
CREATE TABLE IF NOT EXISTS devolucoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ocorrencia_id INTEGER NOT NULL UNIQUE REFERENCES ocorrencias(id) ON DELETE CASCADE,
  origem TEXT NOT NULL DEFAULT 'ml',
  claim_id TEXT,
  return_id TEXT,
  status TEXT NOT NULL DEFAULT 'aguardando_liberacao',
  ml_status TEXT,
  ml_subtype TEXT,
  ml_tipo TEXT,
  dinheiro TEXT,
  envio_id TEXT,
  envio_status TEXT,
  rastreio TEXT,
  previsao_em TEXT,
  aberta_em TEXT,
  enviada_em TEXT,
  recebida_em TEXT,
  fechada_em TEXT,
  reembolso_em TEXT,
  acoes_json TEXT,
  motivo_real TEXT,
  conferencia TEXT,
  conferencia_obs TEXT,
  conferida_por TEXT,
  conferida_em TEXT,
  frete_centavos INTEGER,
  frete_origem TEXT,
  perda_centavos INTEGER,
  outros_centavos INTEGER,
  reembolso_centavos INTEGER,
  reembolso_origem TEXT,
  recuperado_centavos INTEGER,
  contestacao_status TEXT,
  contestacao_motivo TEXT,
  contestacao_mensagem TEXT,
  contestacao_em TEXT,
  contestacao_por TEXT,
  ml_json TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dev_status ON devolucoes(status);
`);

// ---------- v1.9.0: conta da venda e faturamento do Mercado Livre ----------
db.exec(`
CREATE TABLE IF NOT EXISTS conta_venda (
  ocorrencia_id INTEGER PRIMARY KEY REFERENCES ocorrencias(id) ON DELETE CASCADE,
  preco_centavos INTEGER,
  tarifa_centavos INTEGER,
  frete_ida_centavos INTEGER,
  etiqueta_prevista_centavos INTEGER,
  reembolso_centavos INTEGER,
  liquido_centavos INTEGER,
  custo_produto_centavos INTEGER,
  pagamento_status TEXT,
  liberado INTEGER,
  liberacao_em TEXT,
  pendencia_ml TEXT NOT NULL DEFAULT 'nenhuma',
  pendencia_obs TEXT,
  pendencia_em TEXT,
  reputacao_afetada INTEGER,
  reputacao_origem TEXT,
  ml_atualizado_em TEXT
);
CREATE INDEX IF NOT EXISTS idx_conta_pendencia ON conta_venda(pendencia_ml);

CREATE TABLE IF NOT EXISTS ml_faturamento (
  detail_id TEXT PRIMARY KEY,
  periodo TEXT NOT NULL,
  pedido TEXT,
  envio_id TEXT,
  tipo TEXT NOT NULL,
  subtipo TEXT,
  descricao TEXT NOT NULL,
  valor_centavos INTEGER NOT NULL,
  bruto_centavos INTEGER,
  data TEXT,
  mercado TEXT,
  categoria TEXT NOT NULL,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_fat_pedido ON ml_faturamento(pedido);
CREATE INDEX IF NOT EXISTS idx_fat_data ON ml_faturamento(data);
`);

// ---------- v1.10.0: custo do produto pelo Tiny ----------
const colunasConta = (db.prepare("PRAGMA table_info(conta_venda)").all() as { name: string }[]).map((c) => c.name);
if (!colunasConta.includes("custo_origem")) {
  db.exec("ALTER TABLE conta_venda ADD COLUMN custo_origem TEXT");
  // O que a equipe já digitou continua valendo
  db.exec("UPDATE conta_venda SET custo_origem = 'manual' WHERE custo_produto_centavos IS NOT NULL");
}
if (!colunasConta.includes("custo_tiny_centavos")) db.exec("ALTER TABLE conta_venda ADD COLUMN custo_tiny_centavos INTEGER");
if (!colunasConta.includes("custo_tiny_json")) db.exec("ALTER TABLE conta_venda ADD COLUMN custo_tiny_json TEXT");
if (!colunasConta.includes("custo_tiny_em")) db.exec("ALTER TABLE conta_venda ADD COLUMN custo_tiny_em TEXT");
// v1.10.4: situação do pedido no ML (venda cancelada = tarifa de venda cancelada)
if (!colunasConta.includes("pedido_status")) db.exec("ALTER TABLE conta_venda ADD COLUMN pedido_status TEXT");
if (!colunasConta.includes("cancelado_em")) db.exec("ALTER TABLE conta_venda ADD COLUMN cancelado_em TEXT");
// v1.10.4: estornos de tarifa e envio lidos do pagamento (charges_details)
if (!colunasConta.includes("estorno_tarifa_pag_centavos")) db.exec("ALTER TABLE conta_venda ADD COLUMN estorno_tarifa_pag_centavos INTEGER");
if (!colunasConta.includes("estorno_envio_pag_centavos")) db.exec("ALTER TABLE conta_venda ADD COLUMN estorno_envio_pag_centavos INTEGER");
if (!colunasConta.includes("ml_erro")) db.exec("ALTER TABLE conta_venda ADD COLUMN ml_erro TEXT");
if (!colunasConta.includes("custo_tiny_erro")) db.exec("ALTER TABLE conta_venda ADD COLUMN custo_tiny_erro TEXT");
// v1.10.6: lançamento do faturamento já descontado do pagamento ("debited_from_operation") ou cobrado à parte
const colunasFat = (db.prepare("PRAGMA table_info(ml_faturamento)").all() as { name: string }[]).map((c) => c.name);
if (!colunasFat.includes("debitado")) db.exec("ALTER TABLE ml_faturamento ADD COLUMN debitado INTEGER");
if (!colunasConta.includes("envio_ida_id")) db.exec("ALTER TABLE conta_venda ADD COLUMN envio_ida_id TEXT");
db.exec("CREATE INDEX IF NOT EXISTS idx_fat_envio ON ml_faturamento(envio_id)");
// v1.26.0: conta pelo ML: o pagamento no Mercado Pago (cobranças e estornos) e o faturamento por venda
if (!colunasConta.includes("pagamento_mp_json")) db.exec("ALTER TABLE conta_venda ADD COLUMN pagamento_mp_json TEXT");
if (!colunasConta.includes("fat_venda_em")) db.exec("ALTER TABLE conta_venda ADD COLUMN fat_venda_em TEXT");
if (!colunasFat.includes("anula_id")) db.exec("ALTER TABLE ml_faturamento ADD COLUMN anula_id TEXT");
// v1.26.1: número do carrinho (pack) que a tela do ML mostra no lugar do número da venda
if (!colunasConta.includes("carrinho")) db.exec("ALTER TABLE conta_venda ADD COLUMN carrinho TEXT");
db.exec("CREATE INDEX IF NOT EXISTS idx_conta_carrinho ON conta_venda(carrinho)");

// v1.16.0: quando o cliente foi avisado por e-mail de que a ocorrência foi resolvida
const colunasOc116 = (db.prepare("PRAGMA table_info(ocorrencias)").all() as { name: string }[]).map((c) => c.name);
if (!colunasOc116.includes("aviso_resolvida_em")) db.exec("ALTER TABLE ocorrencias ADD COLUMN aviso_resolvida_em TEXT");

// v1.20.0: conferência da devolução por unidade do pedido no Tiny, e de onde veio o "produto perdido"
const colunasDev120 = (db.prepare("PRAGMA table_info(devolucoes)").all() as { name: string }[]).map((c) => c.name);
if (!colunasDev120.includes("itens_json")) db.exec("ALTER TABLE devolucoes ADD COLUMN itens_json TEXT");
if (!colunasDev120.includes("perda_origem")) {
  db.exec("ALTER TABLE devolucoes ADD COLUMN perda_origem TEXT");
  // O que a equipe já digitou continua valendo
  db.exec("UPDATE devolucoes SET perda_origem = 'manual' WHERE perda_centavos IS NOT NULL");
  // Relê no Tiny os pedidos com devolução ainda aberta, para trazer os componentes dos kits
  db.exec(`UPDATE conta_venda SET custo_tiny_em = NULL WHERE ocorrencia_id IN
    (SELECT ocorrencia_id FROM devolucoes WHERE status NOT IN ('encerrada','cancelada'))`);
}

// v1.21.3: o ML encerra a reclamação quando a devolução começa ou chega, e a Central marcava o caso como
// resolvido sozinha. Reabre os que foram resolvidos assim e cuja devolução ainda não foi conferida.
// Só pega o fechamento automático (resolvida_em no mesmo minuto do aviso do Sistema), então pode rodar sempre.
{
  const reabrir = db.prepare(`SELECT o.id FROM ocorrencias o
    JOIN devolucoes d ON d.ocorrencia_id = o.id
    WHERE o.origem = 'ml' AND o.status = 'resolvida' AND d.status != 'cancelada' AND d.conferencia IS NULL
      AND EXISTS (SELECT 1 FROM eventos e WHERE e.ocorrencia_id = o.id AND e.autor = 'Sistema'
        AND e.texto = 'Reclamação encerrada no Mercado Livre.'
        AND abs(julianday(e.criado_em) - julianday(o.resolvida_em)) < 1.0 / 1440)`).all() as { id: number }[];
  const reabre = db.prepare("UPDATE ocorrencias SET status = 'em_analise', resolvida_em = NULL, atualizado_em = datetime('now') WHERE id = ?");
  const nota = db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,'Sistema')");
  db.transaction(() => {
    for (const r of reabrir) {
      reabre.run(r.id);
      nota.run(r.id, "Reaberta: o Mercado Livre encerrou a reclamação, mas a devolução ainda não foi conferida.");
    }
  })();
  if (reabrir.length) console.log(`[db] ${reabrir.length} devolução(ões) reaberta(s) para conferência`);
}

// v1.22.0: "Para tratar" x "Acompanhando no ML". Casos do ML ficam só acompanhando até alguém mexer;
// tratar = 1 quando o pacote é bipado ou alguém traz o caso para tratar.
{
  const cols = (db.prepare("PRAGMA table_info(ocorrencias)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("tratar")) db.exec("ALTER TABLE ocorrencias ADD COLUMN tratar INTEGER NOT NULL DEFAULT 0");
}

// v1.22.4: custo do envio da devolução relido uma vez com a regra nova (a MCS é a destinatária do pacote)
{
  const cols = (db.prepare("PRAGMA table_info(devolucoes)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("frete_revisto")) db.exec("ALTER TABLE devolucoes ADD COLUMN frete_revisto INTEGER NOT NULL DEFAULT 0");
}

// v1.23.3: o custo do envio de volta informado pelo ML vira só previsão (o ML nem sempre cobra). Sai de frete_centavos,
// que fica só com o que a equipe digita; a conta usa a etiqueta cobrada no faturamento ou a digitada.
{
  const cols = (db.prepare("PRAGMA table_info(devolucoes)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("frete_ml_centavos")) {
    db.exec("ALTER TABLE devolucoes ADD COLUMN frete_ml_centavos INTEGER");
    db.exec("UPDATE devolucoes SET frete_ml_centavos = frete_centavos, frete_centavos = NULL, frete_origem = NULL WHERE frete_origem = 'ml'");
  }
}

// v1.24.0: código da etiqueta de volta que a equipe ligou à devolução no bipe (quando o ML não mostra esse envio),
// e vendas já consultadas na busca de entregas não realizadas
{
  const cols = (db.prepare("PRAGMA table_info(devolucoes)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("codigo_volta")) db.exec("ALTER TABLE devolucoes ADD COLUMN codigo_volta TEXT");
  db.exec("CREATE TABLE IF NOT EXISTS ml_pedidos_vistos (pedido TEXT PRIMARY KEY, visto_em TEXT NOT NULL DEFAULT (datetime('now')))");
}

// v1.29.0: devolução parcial. Quantas unidades o ML diz que voltam (e de quantas), se os itens foram pré-marcados
// por isso, e as unidades que já tiveram a entrada lançada no estoque do Tiny
{
  const cols = (db.prepare("PRAGMA table_info(devolucoes)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("qtd_ml")) db.exec("ALTER TABLE devolucoes ADD COLUMN qtd_ml INTEGER");
  if (!cols.includes("qtd_ml_total")) db.exec("ALTER TABLE devolucoes ADD COLUMN qtd_ml_total INTEGER");
  if (!cols.includes("pre_marcado")) db.exec("ALTER TABLE devolucoes ADD COLUMN pre_marcado TEXT");
  if (!cols.includes("estoque_json")) db.exec("ALTER TABLE devolucoes ADD COLUMN estoque_json TEXT");
}

// v1.30.0: nota fiscal de entrada da devolução criada no Tiny (id, número, unidades)
{
  const cols = (db.prepare("PRAGMA table_info(devolucoes)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("nf_entrada_json")) db.exec("ALTER TABLE devolucoes ADD COLUMN nf_entrada_json TEXT");
}

// v1.33.0: análise de qualidade do defeito de funcionamento (lote, risco, solução, fabricante, ação corretiva)
{
  const cols = (db.prepare("PRAGMA table_info(devolucoes)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("qualidade_json")) db.exec("ALTER TABLE devolucoes ADD COLUMN qualidade_json TEXT");
}

// v1.34.0: arquivos da tratativa com o fornecedor (conversas, laudos), exigidos pelo Inmetro. Separados das fotos do cliente.
db.exec(`CREATE TABLE IF NOT EXISTS qualidade_anexos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ocorrencia_id INTEGER NOT NULL REFERENCES ocorrencias(id) ON DELETE CASCADE,
  arquivo TEXT NOT NULL,
  original TEXT NOT NULL,
  mime TEXT NOT NULL,
  tamanho INTEGER NOT NULL,
  enviado_por TEXT,
  enviado_em TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_qualidade_anexos_oc ON qualidade_anexos(ocorrencia_id)");
{
  // "Remover" só esconde o arquivo: ele fica guardado pelo prazo de retenção da qualidade
  const cols = (db.prepare("PRAGMA table_info(qualidade_anexos)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("removido_em")) db.exec("ALTER TABLE qualidade_anexos ADD COLUMN removido_em TEXT");
  if (!cols.includes("removido_por")) db.exec("ALTER TABLE qualidade_anexos ADD COLUMN removido_por TEXT");
}
// v1.34.0: histórico da tratativa de qualidade (só cresce; a anonimização não mexe; exclusão bloqueada no prazo)
db.exec(`CREATE TABLE IF NOT EXISTS qualidade_historico (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ocorrencia_id INTEGER NOT NULL REFERENCES ocorrencias(id) ON DELETE CASCADE,
  protocolo TEXT NOT NULL,
  texto TEXT NOT NULL,
  autor TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_qualidade_historico_oc ON qualidade_historico(ocorrencia_id)");
