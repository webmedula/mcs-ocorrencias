import express from "express";
import rateLimit from "express-rate-limit";
import path from "node:path";
import { z } from "zod";
import { CANAIS, CONFERENCIAS, DESFECHOS, ESTADOS_UNIDADE, RISCOS_SEGURANCA, SOLUCOES_CONSUMIDOR, TRATATIVAS_FABRICANTE, STATUS, STATUS_DEVOLUCAO, TIPOS, config, type Conferencia, type Desfecho, type Status } from "./config.js";
import { dataLocal, gerarCsv, reais } from "./csv.js";
import { pastaProdutos } from "./produtos.js";
import { db } from "./db.js";
import {
  conferirSenha, criarSessao, encerrarSessao, exigirLogin, gastarTempo, gerarChave, hashSenha,
  identificar, nomeDoAtor, senhaForte, soGerente, soGerenteOuIA, soPessoas, type Ator,
} from "./auth.js";
import { avisarPessoaEmail, enviarRedefinicao, enviarResolvida, enviarResposta } from "./notify.js";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import QRCode from "qrcode";
import { registrar, checarFalhas, checarLoginNovo } from "./registro.js";
import { anonimizar, excluir, exportarDados } from "./lgpd.js";
import { fazerBackup, listarBackups, pastaBackups } from "./rotinas.js";
import { MlErro, atualizarContaAgora, procurarNoTinyAgora, atualizarOcorrenciaMl, importarEnvioDevolvido, envioBruto, ligarEtiquetasDeVolta, compararFontes, desconectar, enviarMensagem, financeiroBruto, sincronizar, statusConexao, urlAutorizacao } from "./ml.js";
import multer from "multer";
import { arquivosDoDossie, buscarProdutos, gerarZip, montarDossie } from "./dossie.js";
import {
  MOTIVOS_CONTESTACAO, atualizarDevolucao, contestarDevolucao, devolucaoDa, estadosDe, estoqueDe, listarDevolucoes, relatorioQualidade, anexosQualidade, qualidadeProtegidaAte, registrarHistoricoQualidade, unidadesDoPedido, unidadesParaEstoque,
} from "./devolucoes.js";
import { idProdutoPorSku, lancarEntradaEstoque } from "./tiny.js";
import { criarNotaDevolucao } from "./nf-devolucao.js";
import { atualizarCustoTiny } from "./custo.js";
import { periodoDe, reclamacoesDoPeriodo } from "./saude.js";
import { paraTratarSql } from "./devolucoes.js";
import { PENDENCIAS_ML, casosParaConferir, contaDa, diagnosticoEstornos, editarConta, sincronizarFaturamento, statusFaturamento, type PendenciaMl } from "./conta.js";

const uploadsDir = path.join(config.dataDir, "uploads");
export const admin = express.Router();
admin.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
admin.use(identificar);

const limiteLogin = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { erro: "Muitas tentativas de login. Aguarde alguns minutos." },
});

const statusKeys = Object.keys(STATUS) as [Status, ...Status[]];
const campoId = z.coerce.number().int().positive();

function oc(protocolo: string) {
  return db.prepare("SELECT * FROM ocorrencias WHERE protocolo = ?").get(protocolo.toUpperCase()) as any | undefined;
}
const invalido = (res: express.Response, e: z.ZodError) =>
  res.status(400).json({ erro: e.issues[0]?.message ?? "Dados inválidos." });

// ---------- Sessão ----------
admin.post("/login", limiteLogin, (req, res) => {
  const p = z.object({ email: z.string().trim().toLowerCase().max(160), senha: z.string().max(200) }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ erro: "Informe e-mail e senha." });
  const u = db.prepare("SELECT * FROM usuarios WHERE email = ?").get(p.data.email) as any | undefined;
  const ok = u ? conferirSenha(p.data.senha, u.senha_hash) : (gastarTempo(p.data.senha), false);
  if (!u || !ok || !u.ativo) {
    registrar("login_falha", { usuarioId: u?.id, email: p.data.email, detalhe: u && ok && !u.ativo ? "conta desativada" : null, req });
    if (u) checarFalhas(p.data.email);
    return res.status(401).json({ erro: "E-mail ou senha incorretos." });
  }
  checarLoginNovo(u, req);
  registrar("login_ok", { usuarioId: u.id, email: u.email, req });
  db.prepare("UPDATE usuarios SET ultimo_login = datetime('now') WHERE id = ?").run(u.id);
  criarSessao(res, u.id);
  res.json({ id: u.id, nome: u.nome, email: u.email, papel: u.papel });
});

admin.post("/logout", (req, res) => {
  encerrarSessao(req, res);
  res.json({ ok: true });
});

admin.get("/me", (req, res) => {
  const a = req.ator;
  if (!a) return res.status(401).json({ erro: "Não autenticado." });
  if (a.tipo !== "usuario") return res.json({ tipo: "ia", nome: a.nome });
  const av = db.prepare("SELECT avisar_email FROM usuarios WHERE id = ?").get(a.id) as { avisar_email: number } | undefined;
  res.json({ tipo: "usuario", id: a.id, nome: a.nome, email: a.email, papel: a.papel, avisarEmail: Boolean(av?.avisar_email) });
});

// ---------- Login do chat do Gerente IA (v1.32.0) ----------
// O assistente que aparece no menu lateral dos painéis (botão "Perguntar à IA") roda no Gerente IA.
// Para não criar outra senha, a pessoa entra com o MESMO e-mail e senha da Central: o Gerente manda
// os dados para cá com a chave dele (mcsia_), e a Central só responde se a senha confere e qual é o
// perfil. Não cria sessão nem cookie aqui; o registro de atividades guarda o acesso.
admin.post("/ia/conferir-login", limiteLogin, (req, res) => {
  if (req.ator?.tipo !== "ia") return res.status(403).json({ erro: "Só a chave do Gerente IA pode conferir login." });
  const p = z
    .object({ email: z.string().trim().toLowerCase().max(160), senha: z.string().max(200), ip: z.string().max(64).optional() })
    .safeParse(req.body);
  if (!p.success) return res.status(400).json({ erro: "Informe e-mail e senha." });
  const u = db.prepare("SELECT * FROM usuarios WHERE email = ?").get(p.data.email) as any | undefined;
  const ok = u ? conferirSenha(p.data.senha, u.senha_hash) : (gastarTempo(p.data.senha), false);
  const detalhe = `chat do Gerente IA${p.data.ip ? ` (IP ${p.data.ip})` : ""}`;
  if (!u || !ok || !u.ativo) {
    registrar("login_falha", { usuarioId: u?.id, email: p.data.email, detalhe: u && ok && !u.ativo ? `${detalhe}: conta desativada` : detalhe, req });
    if (u) checarFalhas(p.data.email);
    return res.status(401).json({ erro: "E-mail ou senha incorretos." });
  }
  registrar("login_ok", { usuarioId: u.id, email: u.email, detalhe, req });
  res.json({ id: u.id, nome: u.nome, email: u.email, papel: u.papel });
});

// Tudo abaixo exige estar logado (pessoa ou chave do Gerente IA)

// ---------- Recuperação de senha por e-mail (v1.3.0) ----------
const limiteEsqueci = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false,
  message: { erro: "Muitos pedidos. Aguarde alguns minutos e tente de novo." },
});
const sha = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
const RESPOSTA_ESQUECI = { ok: true, mensagem: "Se o e-mail estiver cadastrado, enviamos um link para criar uma nova senha. Ele vale por 1 hora." };

admin.post("/esqueci", limiteEsqueci, async (req, res) => {
  const p = z.object({ email: z.string().trim().toLowerCase().max(160) }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ erro: "Informe o e-mail." });
  const u = db.prepare("SELECT id, nome, email FROM usuarios WHERE email = ? AND ativo = 1").get(p.data.email) as
    | { id: number; nome: string; email: string } | undefined;
  // Mesma resposta exista a conta ou não (não revela quem tem acesso)
  if (u && dentroDoLimite(`esqueci:${u.id}`, 3)) {
    const token = crypto.randomBytes(32).toString("hex");
    db.prepare("DELETE FROM redefinicoes WHERE usuario_id = ?").run(u.id);
    db.prepare("INSERT INTO redefinicoes (token_hash, usuario_id, expira_em) VALUES (?,?, datetime('now','+60 minutes'))").run(sha(token), u.id);
    registrar("redefinicao_pedida", { usuarioId: u.id, email: u.email, req });
    try { await enviarRedefinicao(u, `${config.publicUrl}/painel#redefinir=${token}`); }
    catch (e: any) { console.error("[painel] falha ao enviar redefinição:", e?.message); }
  }
  res.json(RESPOSTA_ESQUECI);
});

const limiteRedefinir = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false,
  message: { erro: "Muitas tentativas. Aguarde alguns minutos e tente de novo." },
});
admin.post("/redefinir", limiteRedefinir, (req, res) => {
  const p = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/), nova: z.string() }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ erro: "Link inválido." });
  if (!senhaForte(p.data.nova)) return res.status(400).json({ erro: "A nova senha precisa ter pelo menos 10 caracteres." });
  const r = db
    .prepare("SELECT usuario_id FROM redefinicoes WHERE token_hash = ? AND usado = 0 AND expira_em > datetime('now')")
    .get(sha(p.data.token)) as { usuario_id: number } | undefined;
  if (!r) return res.status(400).json({ erro: "Este link venceu ou já foi usado. Peça um novo." });
  db.transaction(() => {
    db.prepare("UPDATE usuarios SET senha_hash = ? WHERE id = ?").run(hashSenha(p.data.nova), r.usuario_id);
    db.prepare("DELETE FROM redefinicoes WHERE usuario_id = ?").run(r.usuario_id);
    db.prepare("DELETE FROM sessoes WHERE usuario_id = ?").run(r.usuario_id);
  })();
  registrar("senha_redefinida", { usuarioId: r.usuario_id, detalhe: "por link de e-mail", req });
  res.json({ ok: true });
});

admin.use(exigirLogin);

// ---------- Ocorrências ----------
function produtosDe(json: string | null | undefined): any[] {
  try { const j = json ? JSON.parse(json) : []; return Array.isArray(j) ? j : []; } catch { return []; }
}

// Foto do produto (guardada no volume). Só quem está logado.
admin.get("/produto-img/:arquivo", (req, res) => {
  const a = req.params.arquivo;
  if (!/^[a-f0-9]{16}\.(jpg|png|webp)$/.test(a)) return res.status(404).json({ erro: "Imagem não encontrada." });
  const caminho = path.join(pastaProdutos, a);
  if (!fs.existsSync(caminho)) return res.status(404).json({ erro: "Imagem não encontrada." });
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.sendFile(caminho);
});

// Filtros da lista (também usados na exportação em CSV)
function filtroLista(query: express.Request["query"], ator: Ator) {
  const q = String(query.q ?? "").trim().slice(0, 80);
  const responsavel = String(query.responsavel ?? "");
  const canal = String(query.canal ?? "");
  const status = String(query.status ?? "");
  const origem = String(query.origem ?? "");
  const pendencia = String(query.pendencia ?? "");
  const desfecho = String(query.desfecho ?? "");
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (canal in CANAIS) { where.push("canal = ?"); args.push(canal); }
  if (status in STATUS) { where.push("status = ?"); args.push(status); }
  if (origem === "ml" || origem === "formulario") { where.push("origem = ?"); args.push(origem); }
  // v1.28.0: cartões do topo por desfecho ("nenhum" = ainda sem desfecho)
  if (desfecho === "nenhum") where.push("desfecho IS NULL");
  else if (Object.hasOwn(DESFECHOS, desfecho)) { where.push("desfecho = ?"); args.push(desfecho); }
  // Pendência com o Mercado Livre (v1.9.0): "aguardando", "creditou", "negou" ou "alguma" (qualquer uma registrada)
  if (pendencia in PENDENCIAS_ML && pendencia !== "nenhuma") { where.push("id IN (SELECT ocorrencia_id FROM conta_venda WHERE pendencia_ml = ?)"); args.push(pendencia); }
  else if (pendencia === "alguma") where.push("id IN (SELECT ocorrencia_id FROM conta_venda WHERE pendencia_ml != 'nenhuma')");
  // Responsável: "eu" (quem está logado), "nenhum" ou o id de alguém da equipe
  if (responsavel === "eu" && ator.tipo === "usuario") { where.push("responsavel_id = ?"); args.push(ator.id); }
  else if (responsavel === "nenhum") where.push("responsavel_id IS NULL");
  else if (/^\d{1,9}$/.test(responsavel)) { where.push("responsavel_id = ?"); args.push(Number(responsavel)); }
  // v1.22.0: sem busca, a lista mostra "Para tratar" (padrão) ou "Acompanhando no ML"; a busca acha tudo
  const vista = String(query.vista ?? "");
  if (!q && !ehEquipe(ator) && vista !== "todas") where.push(vista === "acompanhando" ? `NOT ${PARA_TRATAR}` : PARA_TRATAR);
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (m) => "\\" + m)}%`;
    // v1.11.0: também pelo rastreio da devolução; v1.17.0: e pelos códigos do ML que vêm na etiqueta do pacote
    // (envio da devolução, envio de ida, devolução e reclamação)
    where.push(`(protocolo LIKE ? ESCAPE '\\' OR pedido LIKE ? ESCAPE '\\' OR nome LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\'
      OR produto_json LIKE ? ESCAPE '\\' OR ml_claim_id = ? OR id IN (${BUSCA_CODIGOS_ML}))`);
    args.push(like, like, like, like, like, q, like, q, q, q, q); // v1.35.0: também pelo nome ou SKU do produto
  } else if (ehEquipe(ator)) {
    // v1.11.0: o perfil Atendimento vê a própria fila; as outras ocorrências só aparecem pela busca
    where.push("responsavel_id = ?"); args.push((ator as { id: number }).id);
  }
  return { cond: where.length ? "WHERE " + where.join(" AND ") : "", args };
}

export const PARA_TRATAR = paraTratarSql();

/** Perfil Atendimento (equipe): tela enxuta, com a própria fila e a busca. */
/** Ocorrências cujo pacote de devolução tem esse código: rastreio (LIKE), envio da devolução, devolução ou envio de ida (exatos). */
export const BUSCA_CODIGOS_ML = `SELECT ocorrencia_id FROM devolucoes WHERE rastreio LIKE ? ESCAPE '\\' OR envio_id = ? OR return_id = ?
  UNION SELECT ocorrencia_id FROM conta_venda WHERE envio_ida_id = ? OR carrinho = ?`;
export const ehEquipe = (ator: Ator) => ator.tipo === "usuario" && ator.papel === "atendimento";

// v1.17.0: o perfil Atendimento (funcionário das devoluções) não vê nem mexe em custos e valores da MCS
const MSG_SEM_CUSTOS = "Custos e valores são só para o gerente.";
const semCustosParaEquipe = (req: express.Request, res: express.Response, next: express.NextFunction): void => {
  if (req.ator && ehEquipe(req.ator)) { res.status(403).json({ erro: MSG_SEM_CUSTOS }); return; }
  next();
};
/** Tira os valores em reais do histórico interno (desfecho com custo, custos da devolução, conta da venda). */
const ocultarValores = (texto: string) => texto.replace(/R\$\s?-?[\d.]*\d(,\d{1,2})?/g, "R$ •••");
/** Devolução sem o quadro de custos, para o perfil Atendimento. */
export function devolucaoParaEquipe<T extends { custos?: unknown } | null>(d: T): T {
  if (!d) return d;
  const { custos: _c, unidades, ...resto } = d as any;
  return { ...resto, custos: null, unidades: Array.isArray(unidades) ? unidades.map(({ custo: _u, ...u }: any) => u) : unidades } as T;
}

admin.get("/ocorrencias", (req, res) => {
  const pagina = Math.max(1, Number(req.query.pagina) || 1);
  const porPagina = 25;
  const { cond, args } = filtroLista(req.query, req.ator!);
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM ocorrencias ${cond}`).get(...args) as { n: number }).n;
  const itens = db
    .prepare(
      `SELECT protocolo, canal, pedido, tipo, nome, email, status, tiny_status, origem, prazo_em, criado_em, atualizado_em, produto_json,
              responsavel_id, (SELECT u.nome FROM usuarios u WHERE u.id = o.responsavel_id) AS responsavel,
              (SELECT d.status FROM devolucoes d WHERE d.ocorrencia_id = o.id) AS devolucao,
              (SELECT c.pendencia_ml FROM conta_venda c WHERE c.ocorrencia_id = o.id) AS pendencia_ml,
              (SELECT COUNT(*) FROM anexos a WHERE a.ocorrencia_id = o.id) AS fotos
       FROM ocorrencias o ${cond} ORDER BY o.criado_em DESC, o.id DESC LIMIT ? OFFSET ?`,
    )
    .all(...args, porPagina, (pagina - 1) * porPagina)
    .map((r: any) => {
      const { produto_json, ...resto } = r;
      const p = produtosDe(produto_json)[0];
      return { ...resto, produto: p ? { foto: p.foto, titulo: p.titulo } : null };
    });
  const contagem: Record<string, number> = Object.fromEntries(statusKeys.map((k) => [k, 0]));
  const daFila = ehEquipe(req.ator!) ? "WHERE responsavel_id = ?" : "";
  const argsFila = ehEquipe(req.ator!) ? [(req.ator as { id: number }).id] : [];
  // v1.22.0: os contadores do topo contam só "Para tratar"; "Acompanhando no ML" tem número à parte
  const naVista = ehEquipe(req.ator!) ? daFila : `WHERE ${PARA_TRATAR}`;
  for (const r of db.prepare(`SELECT status, COUNT(*) AS n FROM ocorrencias ${naVista} GROUP BY status`).all(...argsFila) as { status: string; n: number }[])
    contagem[r.status] = r.n;
  // v1.28.0: os cartões do topo contam por desfecho, na mesma vista
  const porDesfecho: Record<string, number> = { nenhum: 0 };
  for (const r of db.prepare(`SELECT COALESCE(desfecho, 'nenhum') AS d, COUNT(*) AS n FROM ocorrencias ${naVista} GROUP BY d`).all(...argsFila) as { d: string; n: number }[])
    porDesfecho[r.d] = r.n;
  const acompanhando = ehEquipe(req.ator!) ? 0
    : (db.prepare(`SELECT COUNT(*) n FROM ocorrencias WHERE status != 'resolvida' AND NOT ${PARA_TRATAR}`).get() as { n: number }).n;
  const paraTratar = ehEquipe(req.ator!) ? 0
    : (db.prepare(`SELECT COUNT(*) n FROM ocorrencias WHERE status != 'resolvida' AND ${PARA_TRATAR}`).get() as { n: number }).n;
    // Quem pode ser responsável (pessoas ativas), para os filtros e o seletor do detalhe
  const equipe = db.prepare("SELECT id, nome FROM usuarios WHERE ativo = 1 ORDER BY nome").all();
  const pendencias = (db.prepare("SELECT COUNT(*) n FROM conta_venda WHERE pendencia_ml = 'aguardando'").get() as { n: number }).n;
  res.json({ itens, total, pagina, porPagina, contagem, porDesfecho, acompanhando, paraTratar, pendencias, canais: CANAIS, tipos: TIPOS, status: STATUS, desfechos: DESFECHOS, pendenciasMl: PENDENCIAS_ML, equipe });
});

// Exportação da lista em CSV, com os mesmos filtros (v1.6.0). Tem dados pessoais: só pessoas, e fica no registro.
const LIMITE_CSV = 20000;
admin.get("/ocorrencias.csv", soPessoas, semCustosParaEquipe, (req, res) => {
  const { cond, args } = filtroLista({ ...req.query, vista: "todas" }, req.ator!); // relatório: conta tudo
  const linhas = db
    .prepare(
      `SELECT o.id, o.protocolo, o.criado_em, o.origem, o.canal, o.pedido, o.tipo, o.status, o.nome, o.email, o.telefone,
              o.desfecho, o.custo_centavos, o.resolvida_em, o.prazo_em, o.tiny_status, o.atualizado_em,
              (SELECT u.nome FROM usuarios u WHERE u.id = o.responsavel_id) AS responsavel,
              (SELECT COUNT(*) FROM anexos a WHERE a.ocorrencia_id = o.id) AS fotos, p.nota,
              (SELECT d.status FROM devolucoes d WHERE d.ocorrencia_id = o.id) AS devolucao,
              (SELECT COALESCE(d.frete_centavos,0) + COALESCE(d.perda_centavos,0) + COALESCE(d.outros_centavos,0) - COALESCE(d.recuperado_centavos,0)
                 FROM devolucoes d WHERE d.ocorrencia_id = o.id) AS custo_devolucao, c.pendencia_ml, c.reputacao_afetada
       FROM ocorrencias o LEFT JOIN pesquisas p ON p.ocorrencia_id = o.id LEFT JOIN conta_venda c ON c.ocorrencia_id = o.id
       ${cond} ORDER BY o.criado_em DESC, o.id DESC LIMIT ?`,
    )
    .all(...args, LIMITE_CSV) as any[];
  const contas = new Map<number, any>();
  for (const o of linhas) if (o.pendencia_ml != null || o.origem === "ml") { const c = contaDa(o.id); if (c) contas.set(o.id, c); }
  const r2 = (v: number | null | undefined) => (v == null ? "" : v.toFixed(2).replace(".", ","));
  const csv = gerarCsv(
    ["Protocolo", "Aberta em", "Origem", "Canal", "Pedido", "Assunto", "Status", "Responsável", "Cliente", "E-mail", "Telefone", "Fotos",
      "Desfecho", "Custo (R$)", "Resolvida em", "Prazo ML", "Nota (1-5)", "Tiny", "Atualizada em",
      "Devolução", "Custo devolução (R$)", "Preço produto (R$)", "Tarifa venda (R$)", "Frete ida (R$)", "Etiqueta devolução (R$)", "Reembolso comprador (R$)",
      "Créditos ML (R$)", "Custo produto (R$)", "Total ML (R$)", "Resultado MCS (R$)", "Cancelamentos ML (R$)", "Pendência ML", "Reputação afetada"],
    linhas.map((o) => [
      o.protocolo, dataLocal(o.criado_em), o.origem === "ml" ? "Mercado Livre (reclamação)" : "Formulário", CANAIS[o.canal as keyof typeof CANAIS] ?? o.canal,
      o.pedido, TIPOS[o.tipo as keyof typeof TIPOS] ?? o.tipo, STATUS[o.status as Status] ?? o.status, o.responsavel, o.nome, o.email, o.telefone, o.fotos,
      o.desfecho ? DESFECHOS[o.desfecho as Desfecho] ?? o.desfecho : "", reais(o.custo_centavos), dataLocal(o.resolvida_em), dataLocal(o.prazo_em),
      o.nota ?? "", o.tiny_status, dataLocal(o.atualizado_em),
      o.devolucao ? STATUS_DEVOLUCAO[o.devolucao as keyof typeof STATUS_DEVOLUCAO] ?? o.devolucao : "", o.devolucao ? reais(o.custo_devolucao) : "",
      r2(contas.get(o.id)?.preco), r2(contas.get(o.id)?.tarifa), r2(contas.get(o.id)?.freteIda), r2(contas.get(o.id)?.etiqueta), r2(contas.get(o.id)?.reembolso),
      r2(contas.get(o.id)?.creditos), r2(contas.get(o.id)?.custoProduto), r2(contas.get(o.id)?.totalMl), r2(contas.get(o.id)?.resultado), r2(contas.get(o.id)?.cancelamentos ?? null),
      o.pendencia_ml ? PENDENCIAS_ML[o.pendencia_ml as PendenciaMl] ?? o.pendencia_ml : "", o.reputacao_afetada == null ? "" : o.reputacao_afetada ? "Sim" : "Não",
    ]),
  );
  registrar("lista_exportada", { usuarioId: (req.ator as { id: number }).id, detalhe: `${linhas.length} ocorrência(s)`, req });
  const hoje = new Date().toISOString().slice(0, 10);
  res.setHeader("Content-Disposition", `attachment; filename="ocorrencias-${hoje}.csv"`);
  res.type("text/csv; charset=utf-8").send(csv);
});

admin.get("/ocorrencias/:protocolo", (req, res) => {
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  const anexos = db.prepare("SELECT id, original, mime, tamanho FROM anexos WHERE ocorrencia_id = ? ORDER BY id").all(o.id);
  const eventos = db
    .prepare("SELECT id, texto, publico, autor, do_cliente, criado_em FROM eventos WHERE ocorrencia_id = ? ORDER BY id")
    .all(o.id);
  let tiny: unknown = null;
  try { tiny = o.tiny_json ? JSON.parse(o.tiny_json) : null; } catch { /* ignora */ }
  const { ip_hash: _ip, tiny_json: _t, ml_json: mlJson, produto_json: pj, ...resto } = o;
  const pesquisa = db.prepare("SELECT enviada_em, nota, comentario, respondida_em FROM pesquisas WHERE ocorrencia_id = ?").get(o.id) ?? null;
  const responsavel = o.responsavel_id ? db.prepare("SELECT id, nome FROM usuarios WHERE id = ?").get(o.responsavel_id) ?? null : null;
  let ml: unknown = null;
  if (o.origem === "ml") {
    let claim: any = null;
    try { claim = mlJson ? JSON.parse(mlJson) : null; } catch { /* ignora */ }
    const mensagens = db
      .prepare("SELECT remetente, destinatario, texto, anexos, autor, data FROM ml_mensagens WHERE ocorrencia_id = ? ORDER BY data, id")
      .all(o.id);
    ml = { claim, mensagens, destinatario: claim?.stage === "dispute" ? "mediator" : "complainant", encerrada: claim?.status === "closed" };
  }
  // v1.20.0: itens do pedido no Tiny (kits com os componentes), lidos pela rotina de custo
  let itensTiny: any[] = [];
  try {
    const ct = db.prepare("SELECT custo_tiny_json FROM conta_venda WHERE ocorrencia_id = ?").get(o.id) as { custo_tiny_json: string | null } | undefined;
    itensTiny = ct?.custo_tiny_json ? JSON.parse(ct.custo_tiny_json) : [];
  } catch { /* ignora */ }
  if (ehEquipe(req.ator!)) {
    itensTiny = itensTiny.map(({ unitario: _u, total: _t, origem: _o, componentes, ...i }: any) =>
      ({ ...i, ...(componentes ? { componentes: componentes.map(({ unitario: _cu, ...c }: any) => c) } : {}) }));
    const { custo_centavos: _custo, ...semCusto } = resto;
    (semCusto as any).paraTratar = paraTratar(o.id);
    const evs = (eventos as { texto: string; do_cliente: number }[]).map((e) => (e.do_cliente ? e : { ...e, texto: ocultarValores(e.texto) }));
    return res.json({ ...semCusto, custo_centavos: null, tiny, itensTiny, anexos, eventos: evs, ml, produtos: produtosDe(pj), pesquisa, responsavel,
      devolucao: devolucaoParaEquipe(devolucaoDa(o.id)), conta: null });
  }
  res.json({ ...resto, paraTratar: paraTratar(o.id), tiny, itensTiny, anexos, eventos, ml, produtos: produtosDe(pj), pesquisa, responsavel, devolucao: devolucaoDa(o.id), conta: o.origem === "ml" ? contaDa(o.id) : null });
});

const paraTratar = (id: number) => Boolean(db.prepare(`SELECT 1 FROM ocorrencias WHERE id = ? AND ${PARA_TRATAR}`).get(id));

// v1.22.0: traz um caso do ML para "Para tratar"
admin.post("/ocorrencias/:protocolo/tratar", (req, res) => {
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  if (!o.tratar) {
    db.transaction(() => {
      db.prepare("UPDATE ocorrencias SET tratar = 1, atualizado_em = datetime('now') WHERE id = ?").run(o.id);
      db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)").run(o.id, "Trazido para tratar.", nomeDoAtor(req.ator!));
    })();
  }
  res.json({ paraTratar: true });
});

admin.patch("/ocorrencias/:protocolo/status", (req, res) => {
  const p = z.object({ status: z.enum(statusKeys, { errorMap: () => ({ message: "Status inválido." }) }) }).safeParse(req.body);
  if (!p.success) return invalido(res, p.error);
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  if (o.status === p.data.status) return res.json({ status: o.status });
  db.transaction(() => {
    // resolvida_em marca quando foi resolvida (tempo de resolução e pesquisa de satisfação)
    db.prepare(
      `UPDATE ocorrencias SET status = ?, resolvida_em = CASE WHEN ? = 'resolvida' THEN datetime('now') ELSE NULL END,
         atualizado_em = datetime('now') WHERE id = ?`,
    ).run(p.data.status, p.data.status, o.id);
    db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,1,?)").run(
      o.id, `Status atualizado: ${STATUS[p.data.status]}.`, nomeDoAtor(req.ator!),
    );
  })();
  if (p.data.status === "resolvida") void avisarResolvida(o.id);
  res.json({ status: p.data.status });
});

/**
 * E-mail "seu atendimento foi resolvido" (v1.16.0), só para ocorrências do formulário.
 * Não reenvia quando o caso é reaberto e resolvido de novo sem novidade: só manda outra vez se, depois do
 * último aviso, o cliente escreveu ou a equipe respondeu publicamente.
 */
export async function avisarResolvida(id: number): Promise<boolean> {
  if (!config.avisoResolvida) return false;
  const o = db
    .prepare("SELECT id, protocolo, nome, email, origem, anonimizada, status, desfecho, aviso_resolvida_em FROM ocorrencias WHERE id = ?")
    .get(id) as any | undefined;
  if (!o || o.origem !== "formulario" || o.anonimizada || o.status !== "resolvida" || !o.email) return false;
  if (o.aviso_resolvida_em) {
    const novidade = db
      .prepare(
        `SELECT 1 FROM eventos WHERE ocorrencia_id = ? AND publico = 1 AND criado_em > ?
           AND (do_cliente = 1 OR (autor IS NOT NULL AND texto NOT LIKE 'Status atualizado:%')) LIMIT 1`,
      )
      .get(o.id, o.aviso_resolvida_em);
    if (!novidade) return false;
  }
  // Desfecho como "solução", menos o improcedente (soaria mal para o cliente)
  const solucao = o.desfecho && !["sem_acao", "em_analise", "chat_ml"].includes(o.desfecho) ? DESFECHOS[o.desfecho as Desfecho] ?? null : null;
  try {
    if (!(await enviarResolvida(o, solucao))) return false;
  } catch (e: any) {
    console.error(`[mail] FALHA ao avisar resolvida ${o.protocolo}:`, e?.message);
    return false;
  }
  db.prepare("UPDATE ocorrencias SET aviso_resolvida_em = datetime('now') WHERE id = ?").run(o.id);
  db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?, 'Cliente avisado por e-mail de que o atendimento foi resolvido.', 0, 'Sistema')").run(o.id);
  return true;
}

// Desfecho e custo da resolução (v1.6.0). Pessoas e Gerente IA.
const desfechoKeys = Object.keys(DESFECHOS) as [Desfecho, ...Desfecho[]];
admin.patch("/ocorrencias/:protocolo/desfecho", (req, res) => {
  const p = z
    .object({
      desfecho: z.enum(desfechoKeys, { errorMap: () => ({ message: "Desfecho inválido." }) }).nullable(),
      custo: z.number({ invalid_type_error: "Custo inválido." }).min(0, "O custo não pode ser negativo.").max(1_000_000, "Custo alto demais.").nullable().optional(),
    })
    .safeParse(req.body);
  if (!p.success) return invalido(res, p.error);
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  const equipe = ehEquipe(req.ator!);
  if (equipe && p.data.custo != null) return res.status(403).json({ erro: MSG_SEM_CUSTOS });
  // Sem desfecho não há custo a registrar; o Atendimento escolhe o desfecho e o custo lançado pelo gerente fica como está
  const centavos = !p.data.desfecho ? null : equipe ? o.custo_centavos : p.data.custo == null ? null : Math.round(p.data.custo * 100);
  const custoResp = equipe || centavos == null ? null : centavos / 100;
  if (o.desfecho === p.data.desfecho && o.custo_centavos === centavos) return res.json({ desfecho: o.desfecho, custo: custoResp });
  const descricao = p.data.desfecho
    ? `Desfecho registrado: ${DESFECHOS[p.data.desfecho]}${centavos != null ? ` · custo R$ ${reais(centavos)}` : ""}.`
    : "Desfecho removido.";
  db.transaction(() => {
    db.prepare("UPDATE ocorrencias SET desfecho = ?, custo_centavos = ?, atualizado_em = datetime('now') WHERE id = ?").run(p.data.desfecho, centavos, o.id);
    db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)").run(o.id, descricao, nomeDoAtor(req.ator!));
  })();
  res.json({ desfecho: p.data.desfecho, custo: custoResp });
});

// Responsável pela ocorrência (v1.7.0). Pessoas e Gerente IA; null tira o responsável.
admin.patch("/ocorrencias/:protocolo/responsavel", async (req, res) => {
  const p = z.object({ usuarioId: z.number({ invalid_type_error: "Responsável inválido." }).int().positive().nullable() }).safeParse(req.body);
  if (!p.success) return invalido(res, p.error);
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  const novo = p.data.usuarioId == null ? null
    : db.prepare("SELECT id, nome, email, avisar_email FROM usuarios WHERE id = ? AND ativo = 1").get(p.data.usuarioId) as
      { id: number; nome: string; email: string; avisar_email: number } | undefined;
  if (p.data.usuarioId != null && !novo) return res.status(400).json({ erro: "Essa pessoa não existe ou está desativada." });
  if ((o.responsavel_id ?? null) === (novo?.id ?? null)) return res.json({ responsavel: novo ? { id: novo.id, nome: novo.nome } : null });
  definirResponsavel(o.id, novo ?? null, req.ator!);
  // Avisa quem recebeu, se foi outra pessoa que atribuiu e ela liga os avisos por e-mail
  if (novo && novo.avisar_email && !(req.ator!.tipo === "usuario" && req.ator!.id === novo.id))
    void avisarPessoaEmail(novo, `Ocorrência ${o.protocolo} atribuída a você`,
      [`${nomeDoAtor(req.ator!)} colocou você como responsável.`, `Pedido ${o.pedido} · ${o.nome}`], o.protocolo);
  res.json({ responsavel: novo ? { id: novo.id, nome: novo.nome } : null });
});

function definirResponsavel(ocorrenciaId: number, novo: { id: number; nome: string } | null, ator: Ator): void {
  db.transaction(() => {
    db.prepare("UPDATE ocorrencias SET responsavel_id = ?, atualizado_em = datetime('now') WHERE id = ?").run(novo?.id ?? null, ocorrenciaId);
    db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)").run(
      ocorrenciaId, novo ? `Responsável: ${novo.nome}.` : "Responsável removido.", nomeDoAtor(ator));
  })();
}

/** Quem responde o cliente primeiro vira responsável, se ninguém tinha assumido. */
function assumirSeLivre(o: { id: number; responsavel_id: number | null }, ator: Ator): void {
  if (o.responsavel_id || ator.tipo !== "usuario") return;
  definirResponsavel(o.id, { id: ator.id, nome: ator.nome }, ator);
}

const texto = z.object({ texto: z.string().trim().min(2, "Escreva o texto.").max(3000) });

admin.post("/ocorrencias/:protocolo/notas", (req, res) => {
  const p = texto.safeParse(req.body);
  if (!p.success) return invalido(res, p.error);
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)").run(o.id, p.data.texto, nomeDoAtor(req.ator!));
  db.prepare("UPDATE ocorrencias SET atualizado_em = datetime('now') WHERE id = ?").run(o.id);
  res.status(201).json({ ok: true });
});

// Resposta ao cliente: só pessoas (o Gerente IA não responde clientes)
admin.post("/ocorrencias/:protocolo/resposta", soPessoas, async (req, res) => {
  const p = texto.safeParse(req.body);
  if (!p.success) return invalido(res, p.error);
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  if (o.anonimizada) return res.status(400).json({ erro: "Os dados desta ocorrência foram removidos." });
  if (o.origem === "ml") return res.status(400).json({ erro: "Reclamações do Mercado Livre são respondidas pela mensagem do próprio Mercado Livre." });
  db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,1,?)").run(o.id, p.data.texto, nomeDoAtor(req.ator!));
  db.prepare("UPDATE ocorrencias SET atualizado_em = datetime('now') WHERE id = ?").run(o.id);
  assumirSeLivre(o, req.ator!);
  let emailEnviado = false;
  try {
    emailEnviado = await enviarResposta({ protocolo: o.protocolo, nome: o.nome, email: o.email }, p.data.texto);
  } catch (e: any) {
    console.error(`[mail] FALHA ao enviar resposta de ${o.protocolo}:`, e?.message);
  }
  res.status(201).json({ ok: true, emailEnviado });
});

// Fotos: só pessoas logadas
admin.get("/anexos/:id", soPessoas, (req, res) => {
  const id = campoId.safeParse(req.params.id);
  if (!id.success) return res.status(404).end();
  const a = db.prepare("SELECT arquivo, mime FROM anexos WHERE id = ?").get(id.data) as { arquivo: string; mime: string } | undefined;
  if (!a) return res.status(404).end();
  res.setHeader("Cache-Control", "private, max-age=300");
  res.type(a.mime).sendFile(path.join(uploadsDir, path.basename(a.arquivo)));
});

// ---------- Mercado Livre ----------
// Limite de mensagens enviadas ao ML por hora (protege contra automação em laço)
const envios = new Map<string, number[]>();
function dentroDoLimite(chave: string, max: number): boolean {
  const agora = Date.now();
  const lista = (envios.get(chave) ?? []).filter((t) => agora - t < 3600_000);
  if (lista.length >= max) { envios.set(chave, lista); return false; }
  lista.push(agora);
  envios.set(chave, lista);
  return true;
}
const erroMl = (res: express.Response, e: unknown) => {
  if (e instanceof MlErro) return res.status(e.status >= 400 && e.status < 600 && e.status !== 401 ? e.status : 502).json({ erro: e.message });
  throw e;
};

// Pessoas e o Gerente IA podem responder o comprador dentro da reclamação do ML
admin.post("/ocorrencias/:protocolo/ml/mensagem", async (req, res) => {
  const p = texto.safeParse(req.body);
  if (!p.success) return invalido(res, p.error);
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  if (o.origem !== "ml") return res.status(400).json({ erro: "Esta ocorrência não veio do Mercado Livre." });
  if (o.anonimizada) return res.status(400).json({ erro: "Os dados desta ocorrência foram removidos." });
  const a = req.ator!;
  if (!dentroDoLimite(`${a.tipo}:${a.id}`, a.tipo === "ia" ? 20 : 120))
    return res.status(429).json({ erro: "Muitas mensagens na última hora. Aguarde um pouco." });
  try {
    const r = await enviarMensagem(o, p.data.texto, nomeDoAtor(a));
    db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)").run(
      o.id, `Mensagem enviada no Mercado Livre (${r.destinatario === "mediator" ? "ao mediador" : "ao comprador"}).`, nomeDoAtor(a),
    );
    if (o.status === "nova") db.prepare("UPDATE ocorrencias SET status = 'em_analise' WHERE id = ?").run(o.id);
    assumirSeLivre(o, a);
    res.status(201).json({ ok: true, destinatario: r.destinatario });
  } catch (e) {
    return erroMl(res, e);
  }
});

// ---------- Devoluções do Mercado Livre (v1.8.0) ----------
const erroDev = (res: express.Response, e: unknown) => {
  if (e instanceof MlErro) return res.status(e.status >= 400 && e.status < 600 && e.status !== 401 ? e.status : 502).json({ erro: e.message });
  throw e;
};

// Fila da equipe: todas as devoluções, as que pedem ação primeiro. O Gerente IA também lê.
// ---------- Leitor de código de barras (v1.18.0) ----------
/**
 * Códigos candidatos a partir do que o leitor digitou. O leitor USB "digita" o código e dá Enter.
 * Na etiqueta do Mercado Livre há um código de barras (número do envio) e um QR que traz um JSON
 * como {"id":"44123456789","t":"lm"}; com teclado em outro layout as aspas viram outros caracteres,
 * por isso também vale qualquer sequência de 8 ou mais dígitos.
 */
export function codigosDoBipe(bruto: string): string[] {
  const t = bruto.trim().slice(0, 300);
  const out = new Set<string>();
  const limpo = t.replace(/\s+/g, "");
  if (limpo) out.add(limpo.toUpperCase());
  for (const m of t.matchAll(/\d{8,}/g)) out.add(m[0]);
  return [...out].slice(0, 10);
}

/** Pacote bipado: traz para tratar e, se a devolução ainda não constava como recebida, marca "Recebida, a conferir". */
const ANTES_DE_CHEGAR = ["aguardando_liberacao", "liberada", "em_transito", "nao_entregue"];
function marcarBipado(id: number, devolucao: string, autor: string): boolean {
  const chegou = ANTES_DE_CHEGAR.includes(devolucao);
  db.transaction(() => {
    const ja = (db.prepare("SELECT tratar FROM ocorrencias WHERE id = ?").get(id) as { tratar: number }).tratar;
    if (!ja) db.prepare("UPDATE ocorrencias SET tratar = 1, atualizado_em = datetime('now') WHERE id = ?").run(id);
    if (chegou) db.prepare(
      `UPDATE devolucoes SET status = 'recebida', recebida_em = COALESCE(recebida_em, datetime('now')), atualizado_em = datetime('now'),
         ml_status = CASE WHEN ml_status = 'entrega_a_caminho' THEN 'entrega_nao_realizada' ELSE ml_status END
       WHERE ocorrencia_id = ?`).run(id);
    if (!ja || chegou)
      db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)")
        .run(id, chegou ? "Pacote bipado na MCS: devolução recebida, a conferir." : "Pacote bipado na MCS: trazido para tratar.", autor);
  })();
  return chegou;
}

admin.get("/bipar", async (req, res) => {
  const codigos = codigosDoBipe(String(req.query.codigo ?? ""));
  if (!codigos.length) return res.status(400).json({ erro: "Bipe a etiqueta do pacote." });
  const marcas = codigos.map(() => "?").join(",");
  // Busca exata (não por trecho): um bipe precisa achar o caso certo, não parecidos
  const buscar = (extra = 0) => db
    .prepare(
      `SELECT o.id, o.protocolo, o.nome, o.pedido, o.origem, o.status, d.status AS devolucao, d.conferencia, o.produto_json
       FROM ocorrencias o LEFT JOIN devolucoes d ON d.ocorrencia_id = o.id
       WHERE o.anonimizada = 0 AND (
         UPPER(o.protocolo) IN (${marcas}) OR o.pedido IN (${marcas}) OR o.ml_claim_id IN (${marcas})
         OR d.envio_id IN (${marcas}) OR d.return_id IN (${marcas}) OR UPPER(d.rastreio) IN (${marcas}) OR d.codigo_volta IN (${marcas})
         OR o.id IN (SELECT ocorrencia_id FROM conta_venda WHERE envio_ida_id IN (${marcas}) OR carrinho IN (${marcas})) OR o.id = ?)
       ORDER BY (d.id IS NULL), o.criado_em DESC LIMIT 10`,
    )
    .all(...Array(9).fill(codigos).flat(), extra) as any[];
  let achados = buscar();
  let aviso: string | null = null;
  let novo = false;
  // v1.23.0: nada na Central: pode ser um pacote que voltou sem reclamação (comprador não encontrado no endereço)
  // v1.23.1: também quando só acha casos sem devolução (ex.: pedido de cancelamento, que a Central não acompanha)
  if (!achados.some((r) => r.devolucao)) {
    try {
      const r = await importarEnvioDevolvido(codigos, nomeDoAtor(req.ator!));
      aviso = r.aviso;
      if (r.id) { novo = true; achados = buscar(r.id); }
    } catch (e: any) {
      aviso = `Não consegui consultar o Mercado Livre: ${String(e?.message ?? e).slice(0, 150)}`;
    }
  }
  // v1.24.4: ainda nada: tenta ler agora a etiqueta de volta das devoluções sem reclamação (nas mediações da venda)
  if (!achados.length) {
    try { if (await ligarEtiquetasDeVolta(5)) achados = buscar(); } catch { /* segue com a lista */ }
  }
  const itens = achados.map((r: any) => itemDoBipe(r, req));
  // v1.24.0: nada achado: mostra as devoluções sem reclamação que ainda não chegaram, para a equipe apontar qual é o pacote
  res.json({ codigos, itens, aviso, novo, candidatos: itens.length ? [] : candidatosDoBipe() });
});

function itemDoBipe(r: any, req: express.Request) {
    // v1.22.0: pacote de devolução bipado chegou à MCS: vai para "Para tratar", em "Recebida, a conferir"
    if (r.devolucao) {
      const chegou = marcarBipado(r.id, r.devolucao, nomeDoAtor(req.ator!));
      if (chegou) r.devolucao = "recebida";
    }
    const { produto_json, id: _id, ...resto } = r;
    const p = produtosDe(produto_json)[0];
    return { ...resto, produto: p ? { foto: p.foto, titulo: p.titulo } : null };
}

/** Devoluções que ainda não chegaram e não têm etiqueta de volta conhecida: entregas não realizadas primeiro. */
function candidatosDoBipe() {
  // v1.24.5: as mais prováveis primeiro: entrega não realizada que o ML já deu como devolvida ao vendedor, depois as que
  // estão voltando, depois as já recebidas sem etiqueta; dentro de cada grupo, a volta mais recente primeiro.
  return (db.prepare(
    `SELECT o.protocolo, o.nome, o.pedido, d.status AS devolucao, o.produto_json, d.origem, d.ml_subtype, d.envio_id,
            (SELECT envio_ida_id FROM conta_venda WHERE ocorrencia_id = o.id) AS envio_ida, (SELECT carrinho FROM conta_venda WHERE ocorrencia_id = o.id) AS carrinho,
            COALESCE(d.aberta_em, o.criado_em) AS voltou_em
     FROM ocorrencias o JOIN devolucoes d ON d.ocorrencia_id = o.id
     WHERE o.anonimizada = 0 AND d.codigo_volta IS NULL AND (d.status IN ('em_transito', 'nao_entregue', 'liberada')
       -- v1.24.3: pacote sem reclamação já aberto (pelo bipe da etiqueta de ida ou pela venda) e ainda sem a etiqueta de volta
       OR (d.origem = 'entrega' AND d.status = 'recebida' AND o.criado_em >= datetime('now', '-30 days')))
     ORDER BY CASE
         WHEN d.origem = 'entrega' AND d.status <> 'recebida' AND d.ml_subtype = 'returned' THEN 0
         WHEN d.origem = 'entrega' AND d.status <> 'recebida' AND d.ml_subtype LIKE '%return%' THEN 1
         WHEN d.origem = 'entrega' AND d.status <> 'recebida' THEN 2
         WHEN d.origem = 'entrega' THEN 3 ELSE 4 END,
       COALESCE(d.aberta_em, o.criado_em) DESC LIMIT 400`,
  ).all() as any[]).map(({ produto_json, ...r }) => {
    const p = produtosDe(produto_json)[0];
    return { ...r, produto: p ? { foto: p.foto, titulo: p.titulo } : null };
  });
}

// v1.24.0: liga a etiqueta bipada a uma devolução (escolhida na lista ou pelo número da venda) e marca como recebida.
// Próximos bipes da mesma etiqueta acham o caso direto.
admin.post("/bipar/vincular", async (req, res) => {
  const codigo = String(req.body?.codigo ?? "").replace(/\D/g, "").slice(0, 20);
  const protocolo = String(req.body?.protocolo ?? "").trim().toUpperCase().slice(0, 20);
  const pedido = String(req.body?.pedido ?? "").replace(/\D/g, "").slice(0, 20);
  if (!codigo) return res.status(400).json({ erro: "Bipe a etiqueta antes de vincular." });
  if (!protocolo && !pedido) return res.status(400).json({ erro: "Escolha o caso ou digite o número da venda ou o Ref. ID da etiqueta." });
  const achar = () => db.prepare(
    `SELECT o.id, o.protocolo, o.nome, o.pedido, o.origem, o.status, d.status AS devolucao, d.conferencia, o.produto_json, d.codigo_volta
     FROM ocorrencias o JOIN devolucoes d ON d.ocorrencia_id = o.id
     WHERE o.anonimizada = 0 AND (${protocolo ? "UPPER(o.protocolo) = ?"
       // v1.24.6: também pelo Ref. ID impresso na etiqueta de volta (é o envio de ida da venda)
       : "o.pedido = ? OR d.envio_id = ? OR o.id IN (SELECT ocorrencia_id FROM conta_venda WHERE envio_ida_id = ? OR carrinho = ?)"})
     ORDER BY o.criado_em DESC LIMIT 1`,
  ).get(...(protocolo ? [protocolo] : [pedido, pedido, pedido, pedido])) as any;
  let r = achar();
  let aviso: string | null = null;
  if (!r && pedido) {
    try {
      const imp = await importarEnvioDevolvido([pedido], nomeDoAtor(req.ator!));
      aviso = imp.aviso;
      if (imp.id) r = achar();
    } catch (e: any) { aviso = `Não consegui consultar o Mercado Livre: ${String(e?.message ?? e).slice(0, 150)}`; }
  }
  if (!r) return res.status(404).json({ erro: aviso ?? "Não achei devolução para esta venda ou Ref. ID." });
  if (!r.codigo_volta) {
    db.prepare("UPDATE devolucoes SET codigo_volta = ? WHERE ocorrencia_id = ?").run(codigo, r.id);
    db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)")
      .run(r.id, `Etiqueta ${codigo} ligada a esta devolução no bipe.`, nomeDoAtor(req.ator!));
  }
  const { codigo_volta: _c, ...linha } = r;
  res.json({ codigos: [codigo], itens: [itemDoBipe(linha, req)], aviso: null, novo: false, candidatos: [] });
});

// v1.25.0: compara as fontes de dinheiro do ML para as vendas informadas (?vendas=2000...,2000...), só gerente.
// Baixa um arquivo JSON para mandar na conversa.
admin.get("/ml/fontes", soGerente, async (req, res) => {
  const vendas = String(req.query.vendas ?? "").split(/[^0-9]+/).filter((v) => /^\d{10,20}$/.test(v));
  if (!vendas.length) return res.status(400).json({ erro: "Informe as vendas: /api/admin/ml/fontes?vendas=2000...,2000..." });
  try {
    const r = await compararFontes(vendas);
    res.setHeader("Content-Disposition", `attachment; filename="fontes-ml-${new Date().toISOString().slice(0, 10)}.json"`);
    res.type("application/json").send(JSON.stringify(r, null, 2));
  } catch (e) { erroDev(res, e); }
});

// v1.23.4: diagnóstico de um código bipado (o que o ML devolve), só gerente
admin.get("/ml/envio/:codigo", soGerente, async (req, res) => {
  try { res.json(await envioBruto(String(req.params.codigo).replace(/\D/g, "").slice(0, 16), String(req.query.procurar ?? "").slice(0, 20))); }
  catch (e) { erroDev(res, e); }
});

admin.get("/devolucoes", (req, res) => {
  const pagina = Math.max(1, Number(req.query.pagina) || 1);
  const equipe = ehEquipe(req.ator!);
  // v1.22.2: o Atendimento (funcionário das devoluções) vê todas as devoluções "Para tratar", não só a própria fila
  // v1.30.8: "Conferir conta" (só quem vê custos): desfecho=conferir lista os casos cuja conta pede conferência
  const conferir = equipe ? null : casosParaConferir();
  const lista = listarDevolucoes({ status: String(req.query.status ?? ""), desfecho: String(req.query.desfecho ?? ""), q: String(req.query.q ?? ""),
    vista: equipe ? "tratar" : String(req.query.vista ?? ""), pagina, porPagina: 25, filaDe: null,
    conferir: !equipe && req.query.desfecho === "conferir" ? conferir : null });
  // v1.17.0: sem a coluna de custo para o Atendimento
  if (equipe) lista.itens = lista.itens.map((i: any) => ({ ...i, custo: null }));
  res.json({
    ...lista,
    conferirConta: conferir ? conferir.length : null,
    conferencias: CONFERENCIAS,
  });
});

// v1.33.0: relatório de qualidade (defeitos de funcionamento) em CSV, para o Inmetro e o fabricante. Sem valores.
admin.get("/qualidade.csv", soPessoas, (req, res) => {
  const linhas = relatorioQualidade();
  const csv = gerarCsv(
    ["Protocolo", "Pedido", "Aberta em", "Recebida em", "Produto", "SKU", "Como voltou", "Motivo real", "Modelo / lote", "Risco à segurança",
      "Solução ao consumidor", "Observações e análise do defeito", "Tratativa com o fabricante", "Ação corretiva e verificação de eficácia",
      "Observações da conferência", "Conferido por", "Conferido em", "Análise atualizada por", "Análise atualizada em", "Arquivos da tratativa"],
    linhas.map((l) => [
      l.protocolo, l.pedido, dataLocal(l.abertaEm), dataLocal(l.recebidaEm), l.produto, l.sku, l.conferencia, l.motivoReal, l.lote, l.risco,
      l.solucao, l.analise, l.fabricante, l.acaoCorretiva, l.observacoes, l.conferidaPor, dataLocal(l.conferidaEm), l.atualizadaPor, dataLocal(l.atualizadaEm), l.anexos,
    ]),
  );
  registrar("lista_exportada", { usuarioId: (req.ator as { id: number }).id, detalhe: `relatório de qualidade: ${linhas.length} caso(s)`, req });
  const hoje = new Date().toISOString().slice(0, 10);
  res.setHeader("Content-Disposition", `attachment; filename="qualidade-${hoje}.csv"`);
  res.type("text/csv; charset=utf-8").send(csv);
});

// v1.35.0: dossiê do produto (todas as reclamações e devoluções de um item, com análise, fotos e arquivos). Sem dado do cliente.
admin.get("/produtos/busca", soPessoas, (req, res) => {
  res.json({ produtos: buscarProdutos(String(req.query.q ?? "").slice(0, 80)) });
});
admin.get("/dossie", soPessoas, (req, res) => {
  const d = montarDossie(String(req.query.chave ?? "").slice(0, 300));
  if (!d) return res.status(404).json({ erro: "Produto não encontrado." });
  res.json(d);
});
admin.get("/dossie.zip", soPessoas, (req, res) => {
  const d = montarDossie(String(req.query.chave ?? "").slice(0, 300));
  if (!d) return res.status(404).json({ erro: "Produto não encontrado." });
  const resumo = gerarCsv(
    ["Protocolo", "Pedido", "Aberta em", "Origem", "Canal", "Assunto", "Status", "Desfecho", "Relato", "Devolução", "Recebida em", "Como voltou", "Motivo real",
      "Observações da conferência", "Modelo / lote", "Risco à segurança", "Solução ao consumidor", "Análise do defeito", "Tratativa com o fabricante", "Ação corretiva", "Fotos", "Arquivos da tratativa"],
    d.casos.map((c: any) => [c.protocolo, c.pedido, dataLocal(c.abertaEm), c.origem, c.canal, c.assunto, c.status, c.desfecho, c.relato,
      c.devolucao?.status, dataLocal(c.devolucao?.recebidaEm), c.devolucao?.comoVoltou, c.devolucao?.motivoReal, c.devolucao?.observacoes,
      c.qualidade?.lote, c.qualidade?.risco, c.qualidade?.solucao, c.qualidade?.analise, c.qualidade?.fabricante, c.qualidade?.acaoCorretiva,
      c.fotos.length, c.arquivos.map((a: any) => a.original).join(" | ")]),
  );
  const hist = gerarCsv(["Protocolo", "Quando", "Quem", "O que mudou"],
    d.casos.flatMap((c: any) => c.historico.map((h: any) => [c.protocolo, dataLocal(h.em), h.autor, h.texto])));
  const zip = gerarZip([{ nome: "resumo-dos-casos.csv", dados: Buffer.from(resumo, "utf8") }, { nome: "historico-de-qualidade.csv", dados: Buffer.from(hist, "utf8") }, ...arquivosDoDossie(d)]);
  registrar("lista_exportada", { usuarioId: (req.ator as { id: number }).id, detalhe: `dossiê do produto ${d.produto.sku || d.produto.titulo}: ${d.total} caso(s)`, req });
  const nome = String(d.produto.sku || d.produto.titulo || "produto").normalize("NFD").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "produto";
  res.setHeader("Content-Disposition", `attachment; filename="dossie-${nome}-${new Date().toISOString().slice(0, 10)}.zip"`);
  res.type("application/zip").send(zip);
});

// v1.34.0: histórico completo das tratativas de qualidade (cada mudança, quem e quando), para auditoria do Inmetro
admin.get("/qualidade-historico.csv", soPessoas, (req, res) => {
  const linhas = db.prepare(
    `SELECT h.protocolo, o.pedido, o.produto_json, h.criado_em, h.autor, h.texto
     FROM qualidade_historico h LEFT JOIN ocorrencias o ON o.id = h.ocorrencia_id ORDER BY h.id`,
  ).all() as any[];
  const produto = (j: string | null) => { try { const p = JSON.parse(j ?? "[]")[0]; return p ? [p.titulo ?? "", p.sku ?? ""] : ["", ""]; } catch { return ["", ""]; } };
  const csv = gerarCsv(["Protocolo", "Pedido", "Produto", "SKU", "Quando", "Quem", "O que mudou"],
    linhas.map((l) => [l.protocolo, l.pedido, ...produto(l.produto_json), dataLocal(l.criado_em), l.autor, l.texto]));
  registrar("lista_exportada", { usuarioId: (req.ator as { id: number }).id, detalhe: `histórico de qualidade: ${linhas.length} registro(s)`, req });
  const hoje = new Date().toISOString().slice(0, 10);
  res.setHeader("Content-Disposition", `attachment; filename="qualidade-historico-${hoje}.csv"`);
  res.type("text/csv; charset=utf-8").send(csv);
});

// v1.34.0: casos de defeito de funcionamento conferidos nos últimos N dias, para o Gerente IA avisar quem fala com o fabricante.
// Sem dado pessoal do cliente (nem nome, nem contato).
admin.get("/qualidade/casos", soGerenteOuIA, (req, res) => {
  const dias = Math.min(90, Math.max(1, Number(req.query.dias) || 7));
  res.json({ dias, casos: relatorioQualidade({ desdeDias: dias }).map(({ observacoes: _o, ...c }) => c) });
});

// v1.34.0: arquivos da tratativa com o fornecedor (conversas, e-mails, laudos), exigidos pelo Inmetro. Só pessoas.
// O tipo vale pela extensão do nome (o navegador manda mimetypes diferentes), e o arquivo sempre baixa como anexo.
const TIPOS_TRATATIVA: Record<string, string> = {
  ".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
  ".txt": "text/plain", ".eml": "message/rfc822", ".msg": "application/vnd.ms-outlook",
  ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".zip": "application/zip", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".opus": "audio/ogg", ".m4a": "audio/mp4", ".mp4": "video/mp4",
};
const arquivosTratativa = multer({
  storage: multer.diskStorage({
    destination: uploadsDir,
    filename: (_req, file, cb) => cb(null, "q-" + crypto.randomBytes(16).toString("hex") + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 15 * 1024 * 1024, files: 10, fields: 5 },
  fileFilter: (_req, file, cb) => (path.extname(file.originalname).toLowerCase() in TIPOS_TRATATIVA ? cb(null, true) : cb(new Error("TIPO_INVALIDO"))),
}).array("arquivos", 10);

admin.post("/ocorrencias/:protocolo/qualidade/anexos", soPessoas, (req, res, next) => {
  arquivosTratativa(req, res, (err: unknown) => {
    if (!err) return next();
    const msg = err instanceof multer.MulterError ? "Cada arquivo pode ter até 15 MB, no máximo 10 por vez."
      : (err as Error)?.message === "TIPO_INVALIDO" ? "Tipo de arquivo não aceito. Use PDF, foto, print, TXT, e-mail, Word, Excel, ZIP, áudio ou vídeo MP4." : "Não foi possível ler os arquivos.";
    res.status(400).json({ erro: msg });
  });
}, (req, res) => {
  const arquivos = (req.files as Express.Multer.File[] | undefined) ?? [];
  const apagar = () => { for (const f of arquivos) fs.rmSync(f.path, { force: true }); };
  const o = oc(req.params.protocolo);
  if (!o) { apagar(); return res.status(404).json({ erro: "Ocorrência não encontrada." }); }
  if (!db.prepare("SELECT 1 FROM devolucoes WHERE ocorrencia_id = ?").get(o.id)) { apagar(); return res.status(404).json({ erro: "Esta ocorrência não tem devolução." }); }
  if (!arquivos.length) return res.status(400).json({ erro: "Escolha pelo menos um arquivo." });
  const autor = nomeDoAtor(req.ator!);
  db.transaction(() => {
    const ins = db.prepare("INSERT INTO qualidade_anexos (ocorrencia_id, arquivo, original, mime, tamanho, enviado_por) VALUES (?,?,?,?,?,?)");
    for (const f of arquivos) {
      const nome = Buffer.from(f.originalname, "latin1").toString("utf8").slice(0, 200);
      ins.run(o.id, path.basename(f.path), nome, TIPOS_TRATATIVA[path.extname(f.originalname).toLowerCase()], f.size, autor);
    }
    const texto = `Tratativa com o fornecedor: ${arquivos.length} arquivo(s) anexado(s) (${arquivos.map((f) => Buffer.from(f.originalname, "latin1").toString("utf8")).join(", ")}).`;
    db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)").run(o.id, texto, autor);
    registrarHistoricoQualidade(o.id, [texto], autor);
  })();
  res.status(201).json(anexosQualidade(o.id));
});

admin.get("/qualidade/anexos/:id", soPessoas, (req, res) => {
  const id = campoId.safeParse(req.params.id);
  if (!id.success) return res.status(404).end();
  const a = db.prepare("SELECT arquivo, original, mime FROM qualidade_anexos WHERE id = ?").get(id.data) as { arquivo: string; original: string; mime: string } | undefined;
  if (!a) return res.status(404).end();
  res.setHeader("Cache-Control", "private, no-store");
  res.attachment(a.original);
  res.type(a.mime).sendFile(path.join(uploadsDir, path.basename(a.arquivo)));
});

admin.delete("/qualidade/anexos/:id", soPessoas, (req, res) => {
  const id = campoId.safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ erro: "Arquivo não encontrado." });
  const a = db.prepare("SELECT ocorrencia_id, original FROM qualidade_anexos WHERE id = ? AND removido_em IS NULL").get(id.data) as { ocorrencia_id: number; original: string } | undefined;
  if (!a) return res.status(404).json({ erro: "Arquivo não encontrado." });
  // Só sai da lista: o arquivo continua guardado pelo prazo da qualidade (sai de vez só com a exclusão do caso)
  const autor = nomeDoAtor(req.ator!);
  db.transaction(() => {
    db.prepare("UPDATE qualidade_anexos SET removido_em = datetime('now'), removido_por = ? WHERE id = ?").run(autor, id.data);
    const texto = `Arquivo da tratativa tirado da lista: ${a.original} (continua guardado).`;
    db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)").run(a.ocorrencia_id, texto, autor);
    registrarHistoricoQualidade(a.ocorrencia_id, [texto], autor);
  })();
  res.json(anexosQualidade(a.ocorrencia_id));
});

admin.get("/ocorrencias/:protocolo/devolucao", (req, res) => {
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  const d = devolucaoDa(o.id);
  if (!d) return res.status(404).json({ erro: "Esta ocorrência não tem devolução." });
  res.json(ehEquipe(req.ator!) ? devolucaoParaEquipe(d) : d);
});

const valor = z.number({ invalid_type_error: "Valor inválido." }).min(0, "O valor não pode ser negativo.").max(1_000_000, "Valor alto demais.").nullable().optional();
const conferenciaKeys = Object.keys(CONFERENCIAS) as [Conferencia, ...Conferencia[]];
const chaves = <T extends Record<string, string>>(o: T) => Object.keys(o) as [keyof T & string, ...(keyof T & string)[]];

// Conferência do produto, motivo real e custos: só pessoas
admin.patch("/ocorrencias/:protocolo/devolucao", soPessoas, async (req, res) => {
  const p = z
    .object({
      conferencia: z.enum(conferenciaKeys, { errorMap: () => ({ message: "Conferência inválida." }) }).nullable().optional(),
      conferenciaObs: z.string().trim().max(1000).nullable().optional(),
      motivoReal: z.string().trim().max(200).nullable().optional(),
      qualidade: z.object({
        lote: z.string().trim().max(120).nullable().optional(),
        risco: z.enum(chaves(RISCOS_SEGURANCA), { errorMap: () => ({ message: "Risco à segurança inválido." }) }).nullable().optional(),
        solucao: z.enum(chaves(SOLUCOES_CONSUMIDOR), { errorMap: () => ({ message: "Solução ao consumidor inválida." }) }).nullable().optional(),
        analise: z.string().trim().max(3000).nullable().optional(),
        fabricante: z.enum(chaves(TRATATIVAS_FABRICANTE), { errorMap: () => ({ message: "Tratativa com o fabricante inválida." }) }).nullable().optional(),
        acaoCorretiva: z.string().trim().max(3000).nullable().optional(),
      }).strict().optional(),
      frete: valor, perda: valor, outros: valor, reembolso: valor, recuperado: valor,
      contestacaoResultado: z.enum(["ganha", "perdida"]).nullable().optional(),
      unidades: z.record(z.string().max(80), z.enum(Object.keys(ESTADOS_UNIDADE) as [keyof typeof ESTADOS_UNIDADE, ...(keyof typeof ESTADOS_UNIDADE)[]]).nullable())
        .refine((r) => Object.keys(r).length <= 40, "Unidades demais.").optional(),
    })
    .safeParse(req.body);
  if (!p.success) return invalido(res, p.error);
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  const equipe = ehEquipe(req.ator!);
  // Atendimento confere o produto e registra o motivo, mas não lança custos
  if (equipe && (["frete", "perda", "outros", "reembolso", "recuperado"] as const).some((k) => p.data[k] !== undefined))
    return res.status(403).json({ erro: MSG_SEM_CUSTOS });
  try {
    const d = atualizarDevolucao(o.id, p.data, nomeDoAtor(req.ator!));
    // v1.30.6: na conferência, lê de novo no ML o pagamento e o faturamento da venda, para a conta usar o valor
    // que está no ML nesse momento (sem previsão)
    if (p.data.conferencia !== undefined && o.origem === "ml" && o.pedido)
      await atualizarContaAgora(o).catch((e: any) => console.error(`[conta] na conferência de ${o.protocolo}: ${e?.message}`));
    res.json(equipe ? devolucaoParaEquipe(d) : d);
  } catch (e) {
    return erroDev(res, e);
  }
});

// Reconsulta o ML agora
admin.post("/ocorrencias/:protocolo/devolucao/atualizar", soPessoas, async (req, res) => {
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  if (o.origem !== "ml") return res.status(400).json({ erro: "Esta ocorrência não veio do Mercado Livre." });
  try {
    await atualizarOcorrenciaMl(o);
    res.json(ehEquipe(req.ator!) ? devolucaoParaEquipe(devolucaoDa(o.id)) : devolucaoDa(o.id));
  } catch (e) {
    return erroDev(res, e);
  }
});

admin.get("/ocorrencias/:protocolo/devolucao/motivos", (_req, res) => res.json(MOTIVOS_CONTESTACAO));

// Contestação (produto voltou com problema): motivo, mensagem e fotos de prova. Só pessoas.
const fotosProva = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 5, fields: 10 },
  fileFilter: (_req, file, cb) => (["image/jpeg", "image/png", "image/webp"].includes(file.mimetype) ? cb(null, true) : cb(new Error("TIPO_INVALIDO"))),
}).array("fotos", 5);

admin.post("/ocorrencias/:protocolo/devolucao/contestar", soPessoas, (req, res, next) => {
  fotosProva(req, res, (err: unknown) => {
    if (!err) return next();
    const msg = err instanceof multer.MulterError ? "As fotos podem ter até 5 MB cada, no máximo 5 fotos."
      : (err as Error)?.message === "TIPO_INVALIDO" ? "Envie apenas fotos JPG, PNG ou WebP." : "Não foi possível ler as fotos.";
    res.status(400).json({ erro: msg });
  });
}, async (req, res) => {
  const p = z.object({ motivo: z.string().max(10), mensagem: z.string().trim().min(5, "Explique o problema em poucas palavras.").max(1000) }).safeParse(req.body);
  if (!p.success) return invalido(res, p.error);
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  if (o.origem !== "ml") return res.status(400).json({ erro: "Esta ocorrência não veio do Mercado Livre." });
  const a = req.ator!;
  if (!dentroDoLimite(`contestar:${a.tipo}:${a.id}`, 30)) return res.status(429).json({ erro: "Muitas contestações na última hora. Aguarde um pouco." });
  const fotos = ((req.files as Express.Multer.File[] | undefined) ?? []).map((f) => ({ buffer: f.buffer, mimetype: f.mimetype, originalname: f.originalname }));
  try {
    await contestarDevolucao(o, p.data.motivo, p.data.mensagem, fotos, nomeDoAtor(a));
    registrar("devolucao_contestada", { usuarioId: (a as { id: number }).id, detalhe: o.protocolo, req });
    res.status(201).json(ehEquipe(req.ator!) ? devolucaoParaEquipe(devolucaoDa(o.id)) : devolucaoDa(o.id));
  } catch (e) {
    return erroDev(res, e);
  }
});

// Diagnóstico (v1.8.1): dados brutos de dinheiro do pedido no ML, para desenhar a "conta da venda". Só gerente; fica no registro.
admin.get("/ocorrencias/:protocolo/ml/financeiro-bruto", soGerenteOuIA, async (req, res) => {
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  if (o.origem !== "ml" && o.canal !== "mercado_livre") return res.status(400).json({ erro: "Esta ocorrência não é do Mercado Livre." });
  try {
    const r = await financeiroBruto(o);
    registrar("ml_financeiro_bruto", { usuarioId: (req.ator as { id: number }).id, detalhe: o.protocolo, req });
    res.setHeader("Content-Disposition", `attachment; filename="financeiro-ml-${o.protocolo}.json"`);
    res.type("application/json").send(JSON.stringify(r, null, 2));
  } catch (e) {
    return erroMl(res, e);
  }
});

// ---------- Conta da venda (v1.9.0) ----------
const pendenciaKeys = Object.keys(PENDENCIAS_ML) as [PendenciaMl, ...PendenciaMl[]];
admin.patch("/ocorrencias/:protocolo/conta", soPessoas, semCustosParaEquipe, (req, res) => {
  const p = z
    .object({
      custoProduto: valor,
      etiquetaPrevista: valor,
      pendencia: z.enum(pendenciaKeys, { errorMap: () => ({ message: "Pendência inválida." }) }).optional(),
      pendenciaObs: z.string().trim().max(500).nullable().optional(),
      reputacaoAfetada: z.boolean().nullable().optional(),
    })
    .safeParse(req.body);
  if (!p.success) return invalido(res, p.error);
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  if (o.origem !== "ml") return res.status(400).json({ erro: "A conta da venda só existe para ocorrências do Mercado Livre." });
  res.json(editarConta(o.id, p.data, nomeDoAtor(req.ator!)));
});

// Conta da venda: lê de novo o pedido no ML agora (v1.10.6)
admin.post("/ocorrencias/:protocolo/conta/atualizar", soPessoas, semCustosParaEquipe, async (req, res) => {
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  if (!o.pedido) return res.status(400).json({ erro: "Esta ocorrência não tem número de pedido do Mercado Livre." });
  try {
    await atualizarContaAgora(o);
    res.json(contaDa(o.id));
  } catch (e) {
    return erroMl(res, e);
  }
});

// v1.27.1: procura o pedido no Tiny de novo agora (botão na faixa "Pedido não encontrado no Tiny")
admin.post("/ocorrencias/:protocolo/tiny/buscar", soPessoas, async (req, res) => {
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  if (!o.pedido) return res.status(400).json({ erro: "Esta ocorrência não tem número de pedido." });
  try { res.json(await procurarNoTinyAgora(o)); }
  catch (e) { return erroMl(res, e); }
});

// v1.29.0: entrada no estoque do Tiny das unidades que voltaram em bom estado (botão na Conferência; cada unidade uma vez)
admin.post("/ocorrencias/:protocolo/devolucao/estoque", soPessoas, async (req, res) => {
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  const d = db.prepare("SELECT id, itens_json, conferencia, estoque_json FROM devolucoes WHERE ocorrencia_id = ?").get(o.id) as any | undefined;
  if (!d) return res.status(404).json({ erro: "Esta ocorrência não tem devolução." });
  if (!config.tinyToken) return res.status(409).json({ erro: "Integração com o Tiny desligada (falta TINY_TOKEN)." });
  const lancado = estoqueDe(d.estoque_json);
  const boas = unidadesParaEstoque(unidadesDoPedido(o.id), estadosDe(d.itens_json), d.conferencia, lancado);
  if (!boas.length) return res.status(400).json({ erro: "Nenhuma unidade em bom estado para lançar. Confira as unidades primeiro." });
  // Uma entrada por produto, com a quantidade de unidades boas dele
  const grupos = new Map<string, typeof boas>();
  for (const u of boas) { const k = u.idProduto || u.sku || u.titulo || "?"; grupos.set(k, [...(grupos.get(k) ?? []), u]); }
  const autor = nomeDoAtor(req.ator!);
  const feitos: string[] = [];
  const erros: string[] = [];
  for (const us of grupos.values()) {
    const u = us[0];
    const nome = u.sku || u.titulo || "item";
    try {
      const id = u.idProduto || (u.sku ? await idProdutoPorSku(u.sku) : null);
      if (!id) { erros.push(`${nome}: produto não achado no Tiny pelo código`); continue; }
      const r = await lancarEntradaEstoque(id, us.length, `Devolução ML ${o.protocolo} (pedido ${o.pedido})`);
      const em = new Date().toISOString();
      for (const x of us) lancado[x.chave] = { em, id, por: autor };
      db.prepare("UPDATE devolucoes SET estoque_json = ? WHERE id = ?").run(JSON.stringify(lancado), d.id);
      feitos.push(`${us.length} un. ${nome}${r.saldo != null ? ` (saldo ${r.saldo})` : ""}`);
    } catch (e: any) {
      erros.push(`${nome}: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }
  if (feitos.length) db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)")
    .run(o.id, `Entrada no estoque do Tiny: ${feitos.join("; ")}.`, autor);
  if (!feitos.length) return res.status(502).json({ erro: `Não foi possível lançar no Tiny. ${erros.join("; ")}` });
  res.json({ feitos, erros });
});

// v1.30.0: nota fiscal de entrada da devolução no Tiny (só cria; a equipe revisa e emite no Tiny)
admin.post("/ocorrencias/:protocolo/devolucao/nota-entrada", soPessoas, async (req, res) => {
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  try { res.json(await criarNotaDevolucao(o.id, nomeDoAtor(req.ator!))); }
  catch (e: any) {
    if (e instanceof MlErro) return res.status(e.status).json({ erro: e.message });
    return res.status(502).json({ erro: `Não foi possível criar a nota no Tiny: ${String(e?.message ?? e).slice(0, 300)}` });
  }
});

// Custo do produto pelo Tiny (v1.10.0): busca de novo agora (botão na conta da venda)
admin.post("/ocorrencias/:protocolo/custo-tiny", soPessoas, semCustosParaEquipe, async (req, res) => {
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  if (o.origem !== "ml") return res.status(400).json({ erro: "A conta da venda só existe para ocorrências do Mercado Livre." });
  if (!config.tinyToken) return res.status(409).json({ erro: "Integração com o Tiny desligada (falta TINY_TOKEN)." });
  await atualizarCustoTiny(o.id);
  res.json(contaDa(o.id));
});

// v1.21.4: em quantas vendas com reembolso o ML estornou o frete de ida (lido no Mercado Pago). Só gerente.
admin.get("/ml/estornos", soGerente, async (req, res) => {
  try {
    const r = await diagnosticoEstornos(Math.min(200, Math.max(1, Number(req.query.max) || 60)));
    registrar("ml_diagnostico_estornos", { usuarioId: (req.ator as { id: number }).id, detalhe: `${r.resumo.vendas} vendas`, req });
    res.type("application/json").send(JSON.stringify(r, null, 2));
  } catch (e) {
    return erroMl(res, e);
  }
});

admin.get("/ml/faturamento", soGerenteOuIA, (_req, res) => res.json(statusFaturamento()));
// Roda em segundo plano (respeita 5 chamadas/min do ML, pode levar vários minutos); a tela acompanha pelo status
admin.post("/ml/faturamento/sincronizar", soGerente, (_req, res) => {
  void sincronizarFaturamento().then((r) => console.log(`[faturamento] manual: ${r.lancamentos} lançamento(s) em ${r.paginas} página(s)${r.erro ? ` · erro: ${r.erro}` : ""}`));
  res.status(202).json({ iniciado: true, ...statusFaturamento() });
});

admin.get("/ml/status", soGerenteOuIA, (_req, res) => res.json(statusConexao()));

admin.post("/ml/conectar", soGerente, (req, res) => {
  try {
    res.json({ url: urlAutorizacao((req.ator as { id: number }).id) });
  } catch (e) {
    return erroMl(res, e);
  }
});

admin.post("/ml/sincronizar", soGerente, async (_req, res) => {
  const r = await sincronizar();
  res.json({ ...r, ...statusConexao() });
});

admin.delete("/ml", soGerente, (_req, res) => {
  desconectar();
  res.json({ ok: true });
});

// ---------- Minha conta ----------
admin.post("/eu/senha", soPessoas, (req, res) => {
  const p = z.object({ atual: z.string().max(200), nova: z.string() }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ erro: "Dados inválidos." });
  if (!senhaForte(p.data.nova)) return res.status(400).json({ erro: "A nova senha precisa ter pelo menos 10 caracteres." });
  const a = req.ator as { id: number };
  const u = db.prepare("SELECT senha_hash FROM usuarios WHERE id = ?").get(a.id) as { senha_hash: string };
  if (!conferirSenha(p.data.atual, u.senha_hash)) return res.status(400).json({ erro: "A senha atual está incorreta." });
  db.prepare("UPDATE usuarios SET senha_hash = ? WHERE id = ?").run(hashSenha(p.data.nova), a.id);
  db.prepare("DELETE FROM sessoes WHERE usuario_id = ?").run(a.id);
  criarSessao(res, a.id);
  registrar("senha_alterada", { usuarioId: a.id, detalhe: "pela própria pessoa", req });
  res.json({ ok: true });
});

admin.post("/eu/avisos", soPessoas, (req, res) => {
  const p = z.object({ email: z.boolean() }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ erro: "Dados inválidos." });
  db.prepare("UPDATE usuarios SET avisar_email = ? WHERE id = ?").run(p.data.email ? 1 : 0, (req.ator as { id: number }).id);
  res.json({ ok: true, avisarEmail: p.data.email });
});

// ---------- Equipe (só gerente) ----------
admin.get("/usuarios", soGerenteOuIA, (_req, res) => {
  res.json(db.prepare("SELECT id, nome, email, papel, ativo, criado_em, ultimo_login FROM usuarios ORDER BY ativo DESC, nome").all());
});

admin.post("/usuarios", soGerente, (req, res) => {
  const p = z
    .object({
      nome: z.string().trim().min(2, "Informe o nome.").max(120),
      email: z.string().trim().toLowerCase().email("E-mail inválido.").max(160),
      senha: z.string(),
      papel: z.enum(["gerente", "atendimento"], { errorMap: () => ({ message: "Perfil inválido." }) }),
    })
    .safeParse(req.body);
  if (!p.success) return invalido(res, p.error);
  if (!senhaForte(p.data.senha)) return res.status(400).json({ erro: "A senha precisa ter pelo menos 10 caracteres." });
  try {
    const r = db
      .prepare("INSERT INTO usuarios (nome, email, senha_hash, papel) VALUES (?,?,?,?)")
      .run(p.data.nome, p.data.email, hashSenha(p.data.senha), p.data.papel);
    registrar("usuario_criado", { usuarioId: (req.ator as { id: number }).id, email: p.data.email, detalhe: `perfil ${p.data.papel}`, req });
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  } catch (e: any) {
    if (e?.code === "SQLITE_CONSTRAINT_UNIQUE") return res.status(409).json({ erro: "Já existe um usuário com esse e-mail." });
    throw e;
  }
});

admin.patch("/usuarios/:id", soGerente, (req, res) => {
  const id = campoId.safeParse(req.params.id);
  const p = z
    .object({
      nome: z.string().trim().min(2).max(120).optional(),
      papel: z.enum(["gerente", "atendimento"]).optional(),
      ativo: z.boolean().optional(),
      senha: z.string().optional(),
    })
    .safeParse(req.body);
  if (!id.success || !p.success) return res.status(400).json({ erro: "Dados inválidos." });
  const alvo = db.prepare("SELECT * FROM usuarios WHERE id = ?").get(id.data) as any | undefined;
  if (!alvo) return res.status(404).json({ erro: "Usuário não encontrado." });
  const eu = req.ator as { id: number };
  const novoPapel = p.data.papel ?? alvo.papel;
  const novoAtivo = p.data.ativo ?? Boolean(alvo.ativo);
  if (alvo.id === eu.id && (!novoAtivo || novoPapel !== "gerente"))
    return res.status(400).json({ erro: "Você não pode desativar nem rebaixar a sua própria conta." });
  if (p.data.senha !== undefined && !senhaForte(p.data.senha))
    return res.status(400).json({ erro: "A senha precisa ter pelo menos 10 caracteres." });
  db.transaction(() => {
    db.prepare("UPDATE usuarios SET nome = ?, papel = ?, ativo = ? WHERE id = ?").run(
      p.data.nome ?? alvo.nome, novoPapel, novoAtivo ? 1 : 0, alvo.id,
    );
    if (p.data.senha !== undefined) db.prepare("UPDATE usuarios SET senha_hash = ? WHERE id = ?").run(hashSenha(p.data.senha), alvo.id);
    if (p.data.senha !== undefined || !novoAtivo) db.prepare("DELETE FROM sessoes WHERE usuario_id = ?").run(alvo.id);
  })();
  registrar("usuario_alterado", { usuarioId: eu.id, email: alvo.email, detalhe: [p.data.senha !== undefined ? "senha trocada" : "", p.data.ativo !== undefined ? (novoAtivo ? "reativado" : "desativado") : "", p.data.papel ? `perfil ${novoPapel}` : ""].filter(Boolean).join(", ") || "dados", req });
  res.json({ ok: true });
});

// ---------- Chaves do Gerente IA (só gerente) ----------
admin.get("/chaves", soGerente, (_req, res) => {
  res.json(db.prepare("SELECT id, nome, prefixo, ativa, criado_por, criado_em, ultimo_uso FROM chaves_api ORDER BY ativa DESC, id DESC").all());
});

admin.post("/chaves", soGerente, (req, res) => {
  const p = z.object({ nome: z.string().trim().min(2, "Dê um nome à chave.").max(60) }).safeParse(req.body);
  if (!p.success) return invalido(res, p.error);
  const { token, prefixo, hash } = gerarChave();
  const r = db
    .prepare("INSERT INTO chaves_api (nome, prefixo, token_hash, criado_por) VALUES (?,?,?,?)")
    .run(p.data.nome, prefixo, hash, nomeDoAtor(req.ator!));
  // O token só aparece agora; depois só o prefixo fica visível.
  registrar("chave_criada", { usuarioId: (req.ator as { id: number }).id, detalhe: p.data.nome, req });
  res.status(201).json({ id: Number(r.lastInsertRowid), token });
});

admin.delete("/chaves/:id", soGerente, (req, res) => {
  const id = campoId.safeParse(req.params.id);
  if (!id.success) return res.status(400).json({ erro: "Chave inválida." });
  db.prepare("UPDATE chaves_api SET ativa = 0 WHERE id = ?").run(id.data);
  registrar("chave_revogada", { usuarioId: (req.ator as { id: number }).id, detalhe: `chave ${id.data}`, req });
  res.json({ ok: true });
});

// Erros desta área sempre em JSON

// ---------- Modelos de resposta (v1.3.0) ----------
const modeloSchema = z.object({ titulo: z.string().trim().min(2).max(80), texto: z.string().trim().min(2).max(2000) });

function preencher(texto: string, o?: { nome?: string; protocolo?: string; pedido?: string }): string {
  if (!o) return texto;
  return texto.replace(/\{nome\}/g, o.nome ?? "").replace(/\{protocolo\}/g, o.protocolo ?? "").replace(/\{pedido\}/g, o.pedido ?? "");
}

// Pessoas e Gerente IA leem. Com ?protocolo=, já vem com {nome}, {protocolo} e {pedido} preenchidos.
admin.get("/modelos", (req, res) => {
  const o = req.query.protocolo ? oc(String(req.query.protocolo)) : undefined;
  const itens = db.prepare("SELECT id, titulo, texto FROM modelos ORDER BY id").all() as { id: number; titulo: string; texto: string }[];
  res.json(itens.map((m) => ({ ...m, texto_pronto: preencher(m.texto, o) })));
});
admin.post("/modelos", soGerente, (req, res) => {
  const p = modeloSchema.safeParse(req.body);
  if (!p.success) return invalido(res, p.error);
  const r = db.prepare("INSERT INTO modelos (titulo, texto) VALUES (?,?)").run(p.data.titulo, p.data.texto);
  res.status(201).json({ id: r.lastInsertRowid });
});
admin.patch("/modelos/:id", soGerente, (req, res) => {
  const id = campoId.safeParse(req.params.id);
  const p = modeloSchema.safeParse(req.body);
  if (!id.success || !p.success) return res.status(400).json({ erro: "Dados inválidos." });
  const r = db.prepare("UPDATE modelos SET titulo = ?, texto = ? WHERE id = ?").run(p.data.titulo, p.data.texto, id.data);
  if (!r.changes) return res.status(404).json({ erro: "Modelo não encontrado." });
  res.json({ ok: true });
});
admin.delete("/modelos/:id", soGerente, (req, res) => {
  const id = campoId.safeParse(req.params.id);
  if (!id.success) return res.status(400).json({ erro: "Dados inválidos." });
  db.prepare("DELETE FROM modelos WHERE id = ?").run(id.data);
  res.json({ ok: true });
});

// ---------- Saúde do produto (v1.14.0): reclamações do período, sem dado pessoal, para o relatório do Gerente IA ----------
admin.get("/saude-produtos", soGerenteOuIA, (req, res) => {
  const p = periodoDe(req.query as Record<string, unknown>);
  if (!p) return res.status(400).json({ erro: "Período inválido. Use ?desde=AAAA-MM-DD&ate=AAAA-MM-DD." });
  res.json(reclamacoesDoPeriodo(p));
});

// ---------- Números (v1.3.0) ----------
admin.get("/estatisticas", (req, res) => {
  if (ehEquipe(req.ator!)) return res.status(403).json({ erro: "Os números são só para o gerente." });
  const dias = [7, 30, 90, 365].includes(Number(req.query.dias)) ? Number(req.query.dias) : 30;
  const desde = `-${dias} days`;
  const rows = (sql: string, ...a: unknown[]) => db.prepare(sql).all(...a) as any[];
  const um = (sql: string, ...a: unknown[]) => db.prepare(sql).get(...a) as any;
  const total = um("SELECT COUNT(*) n FROM ocorrencias WHERE criado_em >= datetime('now', ?)", desde).n;
  const primeira = um(
    `SELECT AVG((julianday(p.t) - julianday(o.criado_em)) * 24) h, COUNT(*) n FROM ocorrencias o
     JOIN (SELECT ocorrencia_id, MIN(criado_em) t FROM eventos WHERE autor IS NOT NULL GROUP BY ocorrencia_id) p ON p.ocorrencia_id = o.id
     WHERE o.criado_em >= datetime('now', ?)`, desde);
  const resolucao = um(
    `SELECT AVG((julianday(COALESCE(resolvida_em, atualizado_em)) - julianday(criado_em)) * 24) h, COUNT(*) n FROM ocorrencias
     WHERE status = 'resolvida' AND criado_em >= datetime('now', ?)`, desde);
  // Desfecho e custo: pela data em que foi resolvida (as antigas, sem essa data, pela última atualização)
  const resolvidaNoPeriodo = "status = 'resolvida' AND COALESCE(resolvida_em, atualizado_em) >= datetime('now', ?)";
  const custo = um(`SELECT COALESCE(SUM(custo_centavos), 0) c, COUNT(custo_centavos) n FROM ocorrencias WHERE ${resolvidaNoPeriodo}`, desde);
  const satisfacao = um(
    `SELECT AVG(nota) media, COUNT(*) n, SUM(nota >= 4) boas FROM pesquisas WHERE nota IS NOT NULL AND respondida_em >= datetime('now', ?)`, desde);
  const enviadas = um("SELECT COUNT(*) n FROM pesquisas WHERE enviada_em >= datetime('now', ?)", desde).n;
  const arred = (x: number | null) => (x == null ? null : Math.round(x * 10) / 10);
  res.json({
    dias, total,
    abertas: um("SELECT COUNT(*) n FROM ocorrencias WHERE status != 'resolvida'").n,
    resolvidas: um("SELECT COUNT(*) n FROM ocorrencias WHERE status = 'resolvida' AND criado_em >= datetime('now', ?)", desde).n,
    horasPrimeiraResposta: arred(primeira.h), horasResolucao: arred(resolucao.h),
    custoTotal: custo.c / 100, comCusto: custo.n,
    porDesfecho: rows(
      `SELECT COALESCE(desfecho, 'sem_registro') k, COUNT(*) n, COALESCE(SUM(custo_centavos), 0) / 100.0 custo FROM ocorrencias
       WHERE ${resolvidaNoPeriodo} GROUP BY k ORDER BY n DESC`, desde),
    satisfacao: { media: arred(satisfacao.media), respostas: satisfacao.n, boas: satisfacao.boas ?? 0, enviadas },
    porNota: rows("SELECT nota k, COUNT(*) n FROM pesquisas WHERE nota IS NOT NULL AND respondida_em >= datetime('now', ?) GROUP BY nota", desde),
    porStatus: rows("SELECT status k, COUNT(*) n FROM ocorrencias WHERE criado_em >= datetime('now', ?) GROUP BY status", desde),
    porCanal: rows("SELECT canal k, COUNT(*) n FROM ocorrencias WHERE criado_em >= datetime('now', ?) GROUP BY canal ORDER BY n DESC", desde),
    porTipo: rows("SELECT tipo k, COUNT(*) n FROM ocorrencias WHERE criado_em >= datetime('now', ?) GROUP BY tipo ORDER BY n DESC", desde),
    porOrigem: rows("SELECT origem k, COUNT(*) n FROM ocorrencias WHERE criado_em >= datetime('now', ?) GROUP BY origem", desde),
    porSemana: rows("SELECT strftime('%Y-%m-%d', criado_em, '-6 days', 'weekday 1') k, COUNT(*) n FROM ocorrencias WHERE criado_em >= datetime('now','-56 days') GROUP BY k ORDER BY k"),
    // Conta da venda (v1.9.0): quanto as reclamações do ML custaram, por mês, produto e motivo
    contaMl: {
      casos: um(`SELECT COUNT(*) n FROM conta_venda c JOIN ocorrencias o ON o.id = c.ocorrencia_id WHERE o.criado_em >= datetime('now', ?)`, desde).n,
      ...contaTotais(desde),
      porMes: contaAgrupada("-365 days", (o) => String(o.criado_em).slice(0, 7)).sort((x, y) => x.k.localeCompare(y.k)),
      porProduto: contaAgrupada(desde, (o) => tituloProduto(o.produto_json)).sort((x, y) => y.custo - x.custo).slice(0, 10),
      porMotivo: contaAgrupada(desde, (o) => o.tipo).sort((x, y) => y.custo - x.custo),
      pendencias: rows("SELECT pendencia_ml k, COUNT(*) n FROM conta_venda GROUP BY k"),
      reputacao: um("SELECT SUM(reputacao_afetada = 1) n FROM conta_venda c JOIN ocorrencias o ON o.id = c.ocorrencia_id WHERE o.criado_em >= datetime('now', ?)", desde).n ?? 0,
    },
    canais: CANAIS, tipos: TIPOS, desfechos: DESFECHOS,
  });
});

// Totais da conta da venda no período (v1.10.1): somados a partir de contaDa, para seguir a mesma regra do quadro
// (venda desfeita não conta o preço; custo do produto só quando ele não volta ou volta com problema).
function tituloProduto(pj: string | null): string {
  try { const t = pj ? JSON.parse(pj)?.[0]?.titulo : null; return typeof t === "string" && t ? t : "Sem produto"; } catch { return "Sem produto"; }
}
/** Custo das reclamações (− resultado da conta) agrupado por uma chave da ocorrência. */
function contaAgrupada(desde: string, chave: (o: { criado_em: string; produto_json: string | null; tipo: string }) => string) {
  const linhas = db.prepare(
    "SELECT o.id, o.criado_em, o.produto_json, o.tipo FROM conta_venda c JOIN ocorrencias o ON o.id = c.ocorrencia_id WHERE o.criado_em >= datetime('now', ?)",
  ).all(desde) as { id: number; criado_em: string; produto_json: string | null; tipo: string }[];
  const grupos = new Map<string, { k: string; n: number; custo: number }>();
  for (const o of linhas) {
    const k = chave(o);
    const g = grupos.get(k) ?? { k, n: 0, custo: 0 };
    g.n++;
    const r = contaDa(o.id)?.resultado;
    if (typeof r === "number") g.custo = Math.round((g.custo - r) * 100) / 100;
    grupos.set(k, g);
  }
  return [...grupos.values()];
}
function contaTotais(desde: string) {
  const ids = db.prepare("SELECT c.ocorrencia_id id FROM conta_venda c JOIN ocorrencias o ON o.id = c.ocorrencia_id WHERE o.criado_em >= datetime('now', ?)").all(desde) as { id: number }[];
  let custo = 0, vendas = 0, reembolsos = 0, envios = 0, creditos = 0;
  for (const { id } of ids) {
    const c = contaDa(id);
    if (!c) continue;
    if (c.resultado != null) custo -= c.resultado;
    vendas += c.preco ?? 0; reembolsos += c.reembolso ?? 0; envios += c.envios ?? 0; creditos += c.creditos ?? 0;
  }
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return { custo: r2(custo), vendas: r2(vendas), reembolsos: r2(reembolsos), envios: r2(envios), creditos: r2(creditos) };
}

// ---------- QR code por canal (v1.3.0) ----------
admin.get("/qr", async (req, res) => {
  const canal = String(req.query.canal ?? "");
  if (canal && !(canal in CANAIS)) return res.status(400).json({ erro: "Canal inválido." });
  const url = canal ? `${config.publicUrl}/?canal=${canal}` : `${config.publicUrl}/`;
  const png = req.query.formato === "png";
  const opcoes = { margin: 2, errorCorrectionLevel: "M" as const };
  res.setHeader("Content-Disposition", `inline; filename="qr-${canal || "geral"}.${png ? "png" : "svg"}"`);
  if (png) { res.type("png").send(await QRCode.toBuffer(url, { ...opcoes, width: 800 })); return; }
  res.type("image/svg+xml").send(await QRCode.toString(url, { ...opcoes, type: "svg" }));
});

// ---------- Backup (só gerente) ----------
admin.get("/backups", soGerenteOuIA, (_req, res) => res.json(listarBackups()));
admin.post("/backups", soGerente, async (_req, res) => {
  try { res.status(201).json({ nome: await fazerBackup() }); }
  catch (e: any) { res.status(500).json({ erro: "Não foi possível criar o backup: " + (e?.message ?? "erro") }); }
});
admin.get("/backups/fotos.tar.gz", soGerente, (_req, res) => {
  res.setHeader("Content-Type", "application/gzip");
  res.setHeader("Content-Disposition", 'attachment; filename="fotos-ocorrencias.tar.gz"');
  const tar = spawn("tar", ["-czf", "-", "-C", config.dataDir, "uploads"]);
  tar.stdout.pipe(res);
  tar.on("error", () => res.destroy());
  res.on("close", () => tar.kill());
});
admin.get("/backups/:nome", soGerente, (req, res) => {
  const nome = req.params.nome;
  if (!/^ocorrencias-\d{4}-\d{2}-\d{2}\.db$/.test(nome) || !fs.existsSync(path.join(pastaBackups, nome)))
    return res.status(404).json({ erro: "Backup não encontrado." });
  res.download(path.join(pastaBackups, nome), nome);
});


// ---------- Dados pessoais / LGPD (v1.4.0) ----------
const confirmacao = z.object({ confirmar: z.string() });
// Confirmação simples: a palavra da ação (ou, como antes, o protocolo).
const confirmou = (texto: string, palavra: string, protocolo: string) => {
  const t = texto.trim().toUpperCase();
  return t === palavra || t === protocolo;
};

admin.get("/ocorrencias/:protocolo/exportar", soPessoas, (req, res) => {
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  registrar("dados_exportados", { usuarioId: (req.ator as { id: number }).id, detalhe: o.protocolo, req });
  res.setHeader("Content-Disposition", `attachment; filename="dados-${o.protocolo}.json"`);
  res.type("application/json").send(JSON.stringify(exportarDados(o), null, 2));
});

admin.post("/ocorrencias/:protocolo/anonimizar", soGerente, (req, res) => {
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  const p = confirmacao.safeParse(req.body);
  if (!p.success || !confirmou(p.data.confirmar, "ANONIMIZAR", o.protocolo)) return res.status(400).json({ erro: "Digite ANONIMIZAR para confirmar." });
  anonimizar(o.id);
  registrar("ocorrencia_anonimizada", { usuarioId: (req.ator as { id: number }).id, detalhe: o.protocolo, req });
  res.json({ ok: true });
});

admin.post("/ocorrencias/:protocolo/excluir", soGerente, (req, res) => {
  const o = oc(req.params.protocolo);
  if (!o) return res.status(404).json({ erro: "Ocorrência não encontrada." });
  const p = confirmacao.safeParse(req.body);
  if (!p.success || !confirmou(p.data.confirmar, "EXCLUIR", o.protocolo)) return res.status(400).json({ erro: "Digite EXCLUIR para confirmar." });
  // v1.34.0: caso com análise de qualidade fica guardado pelo prazo do Inmetro (a anonimização continua liberada)
  const guardarAte = qualidadeProtegidaAte(o.id);
  if (guardarAte) return res.status(409).json({ erro: `Este caso tem análise de qualidade e precisa ficar guardado até ${dataLocal(guardarAte).slice(0, 10)} (registro para o Inmetro). Se for pedido do cliente (LGPD), use "Anonimizar": os dados pessoais saem e a análise fica.` });
  excluir(o.id);
  registrar("ocorrencia_excluida", { usuarioId: (req.ator as { id: number }).id, detalhe: o.protocolo, req });
  res.json({ ok: true });
});

// ---------- Registro de atividades (só gerente) ----------
admin.get("/registro", soGerenteOuIA, (req, res) => {
  const so = String(req.query.so ?? "");
  const where = so === "acessos" ? "WHERE r.tipo LIKE 'login%' OR r.tipo LIKE 'alerta%'" : "";
  res.json(
    db.prepare(
      `SELECT r.id, r.tipo, COALESCE(u.nome, r.email) AS quem, r.email, r.detalhe, r.ip, r.criado_em
       FROM registro r LEFT JOIN usuarios u ON u.id = r.usuario_id ${where} ORDER BY r.id DESC LIMIT 100`,
    ).all(),
  );
});

admin.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error("[admin]", err);
  res.status(500).json({ erro: "Erro interno." });
});
