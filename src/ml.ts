import crypto from "node:crypto";
import { TIPOS, config, type Tipo } from "./config.js";
import { MlErro, conexao, daSql, guardarTokens, ml, mlConfigurado, pedirToken, sqlData, vendedorMl } from "./ml-api.js";

export { MlErro, ml, mlConfigurado, vendedorMl };
import { db } from "./db.js";
import { esc, enviarTelegram, avisarEquipeEmail } from "./notify.js";
import { gerarProtocolo } from "./protocol.js";
import { buscarPedidoMl, buscarPedidoMlDetalhado } from "./tiny.js";
import { guardarFoto, type Produto } from "./produtos.js";
import { sincronizarDevolucao, precisaVerDevolucao, refazerFretesDevolucao } from "./devolucoes.js";
import { atualizarContaVenda, atualizarFaturamentoDaVenda, contaDa, contasPendentes, faturamentosPendentes, lancamentosDoPedido, registrarErroConta, statusFaturamento } from "./conta.js";
import { atualizarCustoTiny } from "./custo.js";

export function statusConexao() {
  const c = conexao();
  return {
    configurado: mlConfigurado(),
    conectado: Boolean(c),
    nickname: c?.nickname ?? null,
    userId: c?.user_id ?? null,
    conectadoEm: c?.conectado_em ?? null,
    ultimaSync: c?.ultima_sync ?? null,
    ultimoErro: c?.ultimo_erro ?? null,
    redirectUri: config.mlRedirectUri,
    intervaloMin: config.mlPollMinutes,
  };
}

export function desconectar(): void {
  db.prepare("DELETE FROM ml_conexao WHERE id = 1").run();
}

// ---------- OAuth ----------
export function urlAutorizacao(usuarioId: number): string {
  if (!mlConfigurado()) throw new MlErro(400, "Defina ML_CLIENT_ID e ML_CLIENT_SECRET no servidor.");
  db.prepare("DELETE FROM ml_estados WHERE expira_em < datetime('now')").run();
  const state = crypto.randomBytes(24).toString("hex");
  db.prepare("INSERT INTO ml_estados (state, usuario_id, expira_em) VALUES (?,?, datetime('now','+10 minutes'))").run(state, usuarioId);
  const u = new URL("/authorization", config.mlAuthBase);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", config.mlClientId);
  u.searchParams.set("redirect_uri", config.mlRedirectUri);
  u.searchParams.set("state", state);
  return u.toString();
}

/** Termina o fluxo OAuth: valida o state (uso único), troca o código por tokens e guarda. */
export async function concluirAutorizacao(code: string, state: string): Promise<string> {
  const e = db.prepare("SELECT state FROM ml_estados WHERE state = ? AND expira_em > datetime('now')").get(state);
  if (!e) throw new MlErro(400, "Link de autorização inválido ou vencido. Tente conectar de novo.");
  db.prepare("DELETE FROM ml_estados WHERE state = ?").run(state);
  const t = await pedirToken({ grant_type: "authorization_code", code, redirect_uri: config.mlRedirectUri });
  let nick: string | null = null;
  try {
    const r = await fetch(new URL("/users/me", config.mlApiBase), {
      headers: { authorization: `Bearer ${t.access_token}`, accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    nick = ((await r.json()) as any)?.nickname ?? null;
  } catch { /* o apelido é só informativo */ }
  guardarTokens(t, nick);
  return nick ?? String(t.user_id);
}

// ---------- Produto do pedido (foto, título, SKU) ----------
export type ProdutoMl = Produto;

function hostConfiavel(u: URL): boolean {
  if (u.protocol !== "https:" && u.origin !== new URL(config.mlApiBase).origin) return false;
  return /(^|\.)mlstatic\.com$/i.test(u.hostname) || u.origin === new URL(config.mlApiBase).origin;
}
const fotoMl = (url: string | undefined) => guardarFoto(url?.replace(/^http:\/\/(?=[^/]*mlstatic\.com)/i, "https://"), hostConfiavel);

/** Itens do pedido com foto do anúncio (ou da variação comprada). Nunca lança. */
export async function produtosDoPedido(pedido: any): Promise<ProdutoMl[]> {
  const out: ProdutoMl[] = [];
  for (const oi of (pedido?.order_items ?? []).slice(0, 5)) {
    const it = oi?.item ?? {};
    let anuncio: any = null;
    if (it.id) {
      try { anuncio = await ml(`/items/${encodeURIComponent(String(it.id))}`); }
      catch (e: any) { console.error(`[ml] anúncio ${it.id}: ${e?.message}`); }
    }
    const fotos: any[] = Array.isArray(anuncio?.pictures) ? anuncio.pictures : [];
    let url: string | undefined;
    const vid = it.variation_id != null ? String(it.variation_id) : null;
    const variacao = vid ? (anuncio?.variations ?? []).find((v: any) => String(v.id) === vid) : null;
    const picId = variacao?.picture_ids?.[0];
    if (picId) url = fotos.find((f) => f.id === picId)?.secure_url ?? fotos.find((f) => f.id === picId)?.url;
    url = url ?? fotos[0]?.secure_url ?? fotos[0]?.url ?? anuncio?.secure_thumbnail ?? anuncio?.thumbnail;
    const attrs = (it.variation_attributes ?? variacao?.attribute_combinations ?? [])
      .map((a: any) => a?.value_name ?? a?.value).filter(Boolean).join(" / ");
    out.push({
      item_id: it.id ? String(it.id) : null,
      titulo: it.title ?? anuncio?.title ?? null,
      sku: it.seller_sku ?? it.seller_custom_field ?? variacao?.seller_custom_field ?? anuncio?.seller_custom_field ?? null,
      qtd: typeof oi.quantity === "number" ? oi.quantity : null,
      preco: typeof oi.unit_price === "number" ? oi.unit_price : null,
      permalink: anuncio?.permalink ?? null,
      foto: await fotoMl(url),
      variacao: attrs || null,
    });
  }
  return out;
}

// ---------- Mapeamento ----------
// v1.21.5: o assunto segue o motivo que o ML dá (nome e detalhe do motivo), não só o prefixo do código.
// Antes todo PDD (produto diferente ou com defeito) virava "defeito", inclusive arrependimento do comprador.
export const tipoDoMotivo = (reasonId: string, tipoClaim: string, texto = ""): Tipo => {
  const t = texto.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (t) {
    if (/repent|regret|arrepend|nao quer mais|no (lo )?quiere|ya no|boas condic|buenas condic|desist|changed.?mind/.test(t)) return "arrependimento";
    if (/not.?received|undeliver|not.?deliver|didnt.?receive|nao (foi )?receb|nao chegou|no (lo )?recib|no llego/.test(t)) return "nao_recebido";
    if (/delay|late.?deliver|atras|demor/.test(t)) return "atraso";
    if (/defect|broken|damage|not.?working|defeit|quebr|danific|avari|roto|dan[oa]|no funciona|nao funciona|falla/.test(t)) return "defeito";
    if (/wrong|errad|equivoc|trocad/.test(t)) return "errado";
    if (/different|not.?as.?described|diferente|distint|incomplet|missing|falt|counterfeit|falsific|used.?item|usado/.test(t)) return "diferente_anuncio";
  }
  if (tipoClaim === "return") return "troca_devolucao";
  const p = (reasonId || "").slice(0, 3).toUpperCase();
  if (p === "PNR") return "nao_recebido";
  if (p === "PDD") return "defeito";
  if (p === "CS" || reasonId?.toUpperCase().startsWith("CS")) return "troca_devolucao";
  return "outro";
};

const listaDe = (r: any): any[] => (Array.isArray(r) ? r : r?.data ?? r?.results ?? []);

function prazoDe(claim: any, vendedor: string): string | null {
  const eu = (claim.players ?? []).find((p: any) => p.role === "respondent" && String(p.user_id) === vendedor);
  const datas = (eu?.available_actions ?? [])
    .map((a: any) => a.due_date)
    .filter(Boolean)
    .map((d: string) => new Date(d))
    .filter((d: Date) => !Number.isNaN(d.getTime()))
    .sort((a: Date, b: Date) => a.getTime() - b.getTime());
  return datas.length ? sqlData(datas[0]) : null;
}

type InfoMotivo = { motivo?: string | null; motivo_detalhe?: string | null; motivo_lido?: boolean };
const resumoClaim = (claim: any, vendedor: string, info: InfoMotivo = {}) => ({
  id: String(claim.id),
  type: claim.type ?? null,
  stage: claim.stage ?? null,
  status: claim.status ?? null,
  reason_id: claim.reason_id ?? null,
  motivo: info.motivo ?? null,
  motivo_detalhe: info.motivo_detalhe ?? null,
  motivo_lido: info.motivo_lido ?? false,
  resource: claim.resource ?? null,
  resource_id: claim.resource_id != null ? String(claim.resource_id) : null,
  date_created: claim.date_created ?? null,
  last_updated: claim.last_updated ?? null,
  resolution: claim.resolution ?? null,
  acoes: ((claim.players ?? []).find((p: any) => p.role === "respondent" && String(p.user_id) === vendedor)?.available_actions ?? [])
    .map((a: any) => ({ action: a.action, due_date: a.due_date ?? null, mandatory: Boolean(a.mandatory) })),
});

// ---------- Sincronização ----------
const hashTxt = (t: string) => crypto.createHash("sha1").update(t.trim()).digest("hex");

interface ResultadoSync { novas: number; atualizadas: number; mensagens: number }
let sincronizando: Promise<ResultadoSync> | null = null;

export function sincronizar(): Promise<ResultadoSync> {
  sincronizando ??= sincronizarAgora().finally(() => { sincronizando = null; });
  return sincronizando;
}

async function sincronizarAgora(): Promise<ResultadoSync> {
  const res: ResultadoSync = { novas: 0, atualizadas: 0, mensagens: 0 };
  const c = conexao();
  if (!c) return res;
  try {
    const abertas = new Map<string, any>();
    for (let offset = 0; offset < 300; offset += 50) {
      const q = new URLSearchParams({
        "players.role": "respondent", "players.user_id": c.user_id, status: "opened",
        sort: "last_updated:desc", limit: "50", offset: String(offset),
      });
      const lista = listaDe(await ml(`/post-purchase/v1/claims/search?${q}`));
      for (const cl of lista) abertas.set(String(cl.id), cl);
      if (lista.length < 50) break;
    }
    // Acompanhadas que ainda não estão resolvidas e sumiram da busca de abertas: foram encerradas no ML
    const acompanhadas = db
      .prepare("SELECT ml_claim_id FROM ocorrencias WHERE origem = 'ml' AND status != 'resolvida' AND ml_claim_id IS NOT NULL")
      .all() as { ml_claim_id: string }[];
    for (const a of acompanhadas) if (!abertas.has(a.ml_claim_id)) abertas.set(a.ml_claim_id, null);

    for (const [id, base] of abertas) {
      try {
        const claim = base ?? (await ml(`/post-purchase/v1/claims/${encodeURIComponent(id)}`));
        const r = await processarClaim(claim, c.user_id);
        res.novas += r.nova ? 1 : 0;
        res.atualizadas += r.atualizada ? 1 : 0;
        res.mensagens += r.mensagens;
      } catch (e: any) {
        console.error(`[ml] falha ao processar reclamação ${id}: ${e?.message}`);
        if (e instanceof MlErro && e.status === 401) throw e;
      }
    }
    // v1.21.2: casos antigos (inclusive resolvidos) com o número do envio no lugar do pedido
    try { await repararPedidosDeEnvio(c.user_id); } catch (e: any) { console.error(`[ml] reparo de pedidos: ${e?.message}`); }
    try { await reclassificarMotivos(); } catch (e: any) { console.error(`[ml] motivos: ${e?.message}`); }
    try { await buscarEntregasNaoRealizadas(c.user_id); } catch (e: any) { console.error(`[ml] entregas não realizadas: ${e?.message}`); if (e instanceof MlErro && e.status === 401) throw e; }
    try { await ligarEtiquetasDeVolta(); } catch (e: any) { console.error(`[ml] etiquetas de volta: ${e?.message}`); if (e instanceof MlErro && e.status === 401) throw e; }
    try { await refazerFretesDevolucao(c.user_id); } catch (e: any) { console.error(`[ml] fretes de devolução: ${e?.message}`); }
    db.prepare("UPDATE ml_conexao SET ultima_sync = datetime('now'), ultimo_erro = NULL WHERE id = 1").run();
  } catch (e: any) {
    const msg = e instanceof MlErro ? e.message : `Falha ao sincronizar: ${e?.message}`;
    console.error(`[ml] ${msg}`);
    db.prepare("UPDATE ml_conexao SET ultimo_erro = ? WHERE id = 1").run(msg.slice(0, 300));
  }
  return res;
}

/** v1.21.1: reclamações de "produto não recebido" apontam para o envio (shipment), não para o pedido. Acha o pedido pelo envio. */
export async function pedidoDoEnvio(envioId: string): Promise<string | null> {
  try {
    const s = await ml(`/shipments/${encodeURIComponent(envioId)}`);
    const oid = s?.order_id ?? s?.external_reference ?? null;
    if (oid != null && /^\d+$/.test(String(oid))) return String(oid);
  } catch (e: any) {
    console.error(`[ml] não consegui ler o envio ${envioId}: ${e?.message}`);
  }
  try {
    const itens = await ml(`/shipments/${encodeURIComponent(envioId)}/items`);
    const lista: any[] = Array.isArray(itens) ? itens : Array.isArray(itens?.items) ? itens.items : [];
    const oid = lista.map((i) => i?.order_id).find((x) => x != null);
    if (oid != null) return String(oid);
  } catch { /* sem itens */ }
  return null;
}

/** Busca no Tiny pelo pedido e, se não achar, pelo carrinho (pack) e pelo envio do ML (v1.26.3). */
const buscarNoTiny = (pedido: string, pack: string | null, bruto?: any) =>
  buscarPedidoMl(pedido, pack, bruto?.shipping?.id != null ? String(bruto.shipping.id) : null);

async function dadosDoPedido(claim: any): Promise<{ pedido: string; pack: string | null; nome: string; titulo: string | null; produtos: ProdutoMl[]; bruto: any | null }> {
  let rid = claim.resource_id != null ? String(claim.resource_id) : String(claim.id);
  let nome = "Comprador do Mercado Livre";
  let titulo: string | null = null;
  let produtos: ProdutoMl[] = [];
  let bruto: any | null = null;
  let pack: string | null = null;
  let ehPedido = claim.resource === "order" || claim.resource === undefined;
  if (claim.resource === "shipment" && claim.resource_id != null) {
    const oid = await pedidoDoEnvio(String(claim.resource_id));
    if (oid) { rid = oid; ehPedido = true; }
  }
  if (ehPedido) {
    try {
      const o = await ml(`/orders/${encodeURIComponent(rid)}`);
      bruto = o;
      nome = o?.buyer?.nickname || (o?.buyer?.id ? `Comprador ${o.buyer.id}` : nome);
      pack = o?.pack_id != null ? String(o.pack_id) : null;
      titulo = o?.order_items?.[0]?.item?.title ?? null;
      produtos = await produtosDoPedido(o);
    } catch (e: any) {
      console.error(`[ml] não consegui ler o pedido ${rid}: ${e?.message}`);
    }
  }
  return { pedido: rid, pack, nome, titulo, produtos, bruto };
}

/** v1.21.1: casos importados com o número do envio no lugar do pedido. Troca pelo pedido e refaz Tiny, produto, conta e custo. */
/** v1.21.2: repara também os casos já resolvidos (que a sincronização não revisita), poucos por rodada.
 *  Pega os que guardaram resource = shipment e, nos importados antes de guardar isso, o número com cara de envio (11 dígitos). */
const reparoFalhou = new Set<number>();
export async function repararPedidosDeEnvio(vendedor: string, max = 10): Promise<number> {
  const casos = (db.prepare(
    `SELECT * FROM ocorrencias WHERE origem = 'ml' AND anonimizada = 0 AND (
       (json_extract(ml_json, '$.resource') = 'shipment' AND pedido = CAST(json_extract(ml_json, '$.resource_id') AS TEXT))
       OR (pedido GLOB '[0-9]*' AND length(pedido) BETWEEN 10 AND 12 AND pedido NOT LIKE '2000%'))
     ORDER BY id DESC LIMIT 50`,
  ).all() as any[]).filter((o) => !reparoFalhou.has(o.id)).slice(0, max);
  let n = 0;
  for (const o of casos) {
    const antes = o.pedido;
    try { await corrigirPedidoDoEnvio(o, { resource: "shipment", resource_id: o.pedido }, vendedor); }
    catch (e: any) { console.error(`[ml] reparo do pedido do caso ${o.protocolo}: ${e?.message}`); }
    if (o.pedido !== antes) n++; else reparoFalhou.add(o.id);
  }
  return n;
}

async function corrigirPedidoDoEnvio(existente: any, claim: any, vendedor: string): Promise<void> {
  const envio = String(claim.resource_id);
  const { pedido, pack, nome, produtos, bruto } = await dadosDoPedido(claim);
  if (pedido === envio) return; // o ML ainda não deu o pedido: tenta na próxima sincronização
  const tiny = await buscarNoTiny(pedido, pack, bruto);
  db.transaction(() => {
    db.prepare(
      `UPDATE ocorrencias SET pedido = ?, nome = CASE WHEN nome = 'Comprador do Mercado Livre' THEN ? ELSE nome END,
         tiny_status = ?, tiny_json = ?, produto_json = COALESCE(produto_json, ?), atualizado_em = datetime('now') WHERE id = ?`,
    ).run(pedido, nome, tiny.status, tiny.status === "encontrado" ? JSON.stringify(tiny.pedido) : null,
      produtos.length ? JSON.stringify(produtos) : null, existente.id);
    db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)")
      .run(existente.id, `Pedido corrigido: ${envio} era o número do envio no Mercado Livre; o pedido é ${pedido}.`, "Sistema");
  })();
  existente.pedido = pedido;
  if (bruto) await atualizarContaVenda(existente.id, bruto, vendedor);
  db.prepare("UPDATE conta_venda SET custo_tiny_em = NULL WHERE ocorrencia_id = ?").run(existente.id);
  await atualizarCustoTiny(existente.id);
}

// Motivos do ML mudam pouco: guarda por código durante o processo
const motivosLidos = new Map<string, InfoMotivo>();
async function motivoDe(reasonId: string | null): Promise<InfoMotivo> {
  if (!reasonId) return { motivo: null, motivo_detalhe: null, motivo_lido: true };
  const ja = motivosLidos.get(reasonId);
  if (ja) return ja;
  try {
    const r = await ml(`/post-purchase/v1/claims/reasons/${encodeURIComponent(reasonId)}`);
    const nome = typeof r?.name === "string" ? r.name : null;
    const detalhe = [r?.detail, r?.description, r?.title].find((x) => typeof x === "string" && x && x !== nome) ?? null;
    const info = { motivo: nome ?? detalhe, motivo_detalhe: detalhe, motivo_lido: true };
    motivosLidos.set(reasonId, info);
    return info;
  } catch { return { motivo: null, motivo_detalhe: null, motivo_lido: false }; }
}
const textoMotivo = (i: InfoMotivo) => [i.motivo, i.motivo_detalhe].filter(Boolean).join(" ");

// Pedidos de cancelamento da compra (v1.9.2): não são problema com o produto e não precisam de atendimento
export const TIPOS_CANCELAMENTO = new Set(["cancel_purchase", "cancel_sale"]);
export const ehCancelamento = (claim: any) => TIPOS_CANCELAMENTO.has(String(claim?.type ?? ""));

async function processarClaim(claim: any, vendedor: string): Promise<{ nova: boolean; atualizada: boolean; mensagens: number }> {
  const id = String(claim.id);
  const existente = db.prepare("SELECT * FROM ocorrencias WHERE ml_claim_id = ?").get(id) as any | undefined;
  const prazo = prazoDe(claim, vendedor);
  // Apagada/anonimizada a pedido do titular: não importa de novo nem atualiza
  if (db.prepare("SELECT 1 FROM ml_ignorados WHERE claim_id = ?").get(id)) return { nova: false, atualizada: false, mensagens: 0 };
  if (ehCancelamento(claim)) {
    // Importada antes da v1.9.2 e ainda aberta: sai da fila (resolvida, sem prazo); nada é apagado
    if (existente && existente.status !== "resolvida") {
      db.transaction(() => {
        db.prepare("UPDATE ocorrencias SET status = 'resolvida', resolvida_em = datetime('now'), prazo_em = NULL, atualizado_em = datetime('now') WHERE id = ?").run(existente.id);
        db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)")
          .run(existente.id, "Pedido de cancelamento da compra no Mercado Livre: a Central não acompanha cancelamentos.", "Sistema");
      })();
      return { nova: false, atualizada: true, mensagens: 0 };
    }
    return { nova: false, atualizada: false, mensagens: 0 };
  }

  if (!existente) {
    if (claim.status === "closed") return { nova: false, atualizada: false, mensagens: 0 }; // não importa histórico já encerrado
    const infoMotivo = await motivoDe(claim.reason_id ?? null);
    const motivo = infoMotivo.motivo_detalhe ?? infoMotivo.motivo ?? null;
    const { pedido, pack, nome, titulo, produtos, bruto } = await dadosDoPedido(claim);
    const tiny = await buscarNoTiny(pedido, pack, bruto);
    const msgs = await baixarMensagens(id);
    const primeira = msgs.find((m) => m.sender_role === "complainant")?.message;
    const descricao = [
      "Reclamação aberta no Mercado Livre.",
      `Motivo: ${motivo ?? "(não informado)"}${claim.reason_id ? ` [${claim.reason_id}]` : ""}`,
      titulo ? `Produto: ${titulo}` : "",
      primeira ? `\nPrimeira mensagem do comprador:\n${primeira}` : "",
    ].filter(Boolean).join("\n").slice(0, 3000);
    let protocolo = "";
    let ocId = 0;
    db.transaction(() => {
      for (let t = 0; ; t++) {
        protocolo = gerarProtocolo();
        try {
          const r = db.prepare(
            `INSERT INTO ocorrencias (protocolo, canal, pedido, tipo, descricao, nome, email, telefone, tiny_status, tiny_json,
                                      origem, ml_claim_id, ml_json, prazo_em, produto_json)
             VALUES (?, 'mercado_livre', ?, ?, ?, ?, '', NULL, ?, ?, 'ml', ?, ?, ?, ?)`,
          ).run(
            protocolo, pedido, tipoDoMotivo(claim.reason_id ?? "", claim.type ?? "", textoMotivo(infoMotivo)), descricao, nome,
            tiny.status, tiny.status === "encontrado" ? JSON.stringify(tiny.pedido) : null,
            id, JSON.stringify(resumoClaim(claim, vendedor, infoMotivo)), prazo, produtos.length ? JSON.stringify(produtos) : null,
          );
          ocId = Number(r.lastInsertRowid);
          break;
        } catch (e: any) {
          if (e?.code === "SQLITE_CONSTRAINT_UNIQUE" && t < 5 && !String(e.message).includes("ml_claim_id")) continue;
          throw e;
        }
      }
      db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)")
        .run(ocId, "Reclamação importada do Mercado Livre.", "Sistema");
    })();
    const n = gravarMensagens(ocId, msgs);
    await sincronizarDevolucao(ocId, claim, vendedor);
    if (bruto) await atualizarContaVenda(ocId, bruto, vendedor);
    await atualizarCustoTiny(ocId);
    await enviarTelegram(
      [
        "🟠 <b>Nova reclamação no Mercado Livre</b> " + `<code>${esc(protocolo)}</code>`,
        `Pedido: <code>${esc(pedido)}</code> · Comprador: ${esc(nome)}`,
        `Motivo: ${esc(motivo ?? claim.reason_id ?? "—")}`,
        prazo ? `⏰ Prazo para responder: ${esc(daSql(prazo).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }))}` : "",
        `<a href="${esc(config.publicUrl)}/painel#${encodeURIComponent(protocolo)}">Abrir no painel</a>`,
      ].filter(Boolean).join("\n"),
    );
    void avisarEquipeEmail("Nova reclamação no Mercado Livre", [`Protocolo ${protocolo} · pedido ${pedido}`, `Comprador: ${nome}`, `Motivo: ${motivo ?? claim.reason_id ?? "—"}`], protocolo);
    return { nova: true, atualizada: false, mensagens: n };
  }

  // Já conhecida. v1.21.1: importada com o número do envio no lugar do pedido
  if (claim.resource === "shipment" && claim.resource_id != null && existente.pedido === String(claim.resource_id) && !existente.anonimizada) {
    try { await corrigirPedidoDoEnvio(existente, claim, vendedor); }
    catch (e: any) { console.error(`[ml] correção do pedido da reclamação ${id}: ${e?.message}`); }
  }
  // Reclamações importadas antes da v1.5.0 ainda não têm a foto do produto: busca agora
  if (!existente.produto_json && !existente.anonimizada && existente.status !== "resolvida") {
    const { produtos } = await dadosDoPedido(claim);
    if (produtos.length) db.prepare("UPDATE ocorrencias SET produto_json = ? WHERE id = ?").run(JSON.stringify(produtos), existente.id);
  }
  // Atualiza resumo/prazo, confere encerramento e novas mensagens
  const anterior = existente.ml_json ? JSON.parse(existente.ml_json) : {};
  const mudou = anterior.last_updated !== (claim.last_updated ?? null) || anterior.status !== (claim.status ?? null);
  let mensagens = 0;
  if (mudou) {
    const resumo = resumoClaim(claim, vendedor, anterior);
    db.prepare("UPDATE ocorrencias SET ml_json = ?, prazo_em = ?, atualizado_em = datetime('now') WHERE id = ?")
      .run(JSON.stringify(resumo), prazo, existente.id);
    mensagens = gravarMensagens(existente.id, await baixarMensagens(id), true, existente);
  }
  // Devolução (v1.8.0): atualiza quando a reclamação mudou ou enquanto a devolução ainda anda
  if (mudou || precisaVerDevolucao(existente.id)) await sincronizarDevolucao(existente.id, claim, vendedor);
  if (mudou && !existente.anonimizada) await atualizarConta(existente.id, existente.pedido, vendedor);
  if (claim.status === "closed" && existente.status !== "resolvida") {
    // v1.21.3: com devolução ainda sem conferência, o caso não está resolvido para a MCS
    if (aguardaConferencia(existente.id)) {
      const ja = db.prepare("SELECT 1 FROM eventos WHERE ocorrencia_id = ? AND texto = ?").get(existente.id, TEXTO_ENCERRADA_COM_DEVOLUCAO);
      if (!ja) {
        db.transaction(() => {
          db.prepare("UPDATE ocorrencias SET prazo_em = NULL, atualizado_em = datetime('now') WHERE id = ?").run(existente.id);
          db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)")
            .run(existente.id, TEXTO_ENCERRADA_COM_DEVOLUCAO, "Sistema");
        })();
      }
      return { nova: false, atualizada: mudou, mensagens };
    }
    db.transaction(() => {
      db.prepare("UPDATE ocorrencias SET status = 'resolvida', resolvida_em = datetime('now'), prazo_em = NULL, atualizado_em = datetime('now') WHERE id = ?").run(existente.id);
      db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)")
        .run(existente.id, "Reclamação encerrada no Mercado Livre.", "Sistema");
    })();
  }
  return { nova: false, atualizada: mudou, mensagens };
}

export const TEXTO_ENCERRADA_COM_DEVOLUCAO =
  "Reclamação encerrada no Mercado Livre. A devolução continua aqui até a conferência; marque como resolvida depois de conferir.";

/** Tem devolução (não cancelada) que a equipe ainda não conferiu. */
export function aguardaConferencia(ocorrenciaId: number): boolean {
  const d = db.prepare("SELECT status, conferencia FROM devolucoes WHERE ocorrencia_id = ?").get(ocorrenciaId) as
    { status: string; conferencia: string | null } | undefined;
  return !!d && d.status !== "cancelada" && !d.conferencia;
}

/** v1.21.5: casos já importados leem o motivo completo no ML e corrigem o assunto (até 30 por sincronização). */
export async function reclassificarMotivos(max = 30): Promise<number> {
  const linhas = db.prepare(
    `SELECT id, tipo, ml_json FROM ocorrencias WHERE origem = 'ml' AND ml_json IS NOT NULL
       AND COALESCE(json_extract(ml_json, '$.motivo_lido'), 0) = 0 ORDER BY id DESC LIMIT ?`,
  ).all(max) as { id: number; tipo: string; ml_json: string }[];
  let corrigidos = 0;
  for (const l of linhas) {
    const j = JSON.parse(l.ml_json);
    const info = await motivoDe(j.reason_id ?? null);
    if (!info.motivo_lido) continue; // o ML não respondeu: tenta na próxima
    const novo = { ...j, motivo: info.motivo ?? j.motivo ?? null, motivo_detalhe: info.motivo_detalhe, motivo_lido: true };
    const tipo = tipoDoMotivo(j.reason_id ?? "", j.type ?? "", textoMotivo(novo));
    db.transaction(() => {
      db.prepare("UPDATE ocorrencias SET ml_json = ? WHERE id = ?").run(JSON.stringify(novo), l.id);
      if (tipo !== l.tipo) {
        db.prepare("UPDATE ocorrencias SET tipo = ?, atualizado_em = datetime('now') WHERE id = ?").run(tipo, l.id);
        db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)")
          .run(l.id, `Assunto corrigido pelo motivo do Mercado Livre: ${TIPOS[l.tipo as Tipo] ?? l.tipo} → ${TIPOS[tipo]}.`, "Sistema");
        corrigidos++;
      }
    })();
  }
  return corrigidos;
}

async function baixarMensagens(claimId: string): Promise<any[]> {
  try {
    return listaDe(await ml(`/post-purchase/v1/claims/${encodeURIComponent(claimId)}/messages`));
  } catch (e: any) {
    console.error(`[ml] mensagens da reclamação ${claimId}: ${e?.message}`);
    return [];
  }
}

/** Grava mensagens ainda não vistas. Devolve quantas eram novas. Avisa o Telegram se o comprador escreveu. */
function gravarMensagens(ocId: number, msgs: any[], avisar = false, oc?: any): number {
  let novas = 0;
  const novasDoComprador: string[] = [];
  const claimId = oc?.ml_claim_id ?? (db.prepare("SELECT ml_claim_id FROM ocorrencias WHERE id = ?").get(ocId) as any)?.ml_claim_id;
  for (const m of msgs) {
    const texto = String(m.message ?? "").trim();
    const anexos = Array.isArray(m.attachments) ? m.attachments.length : 0;
    if (!texto && !anexos) continue;
    const data = String(m.date_created ?? m.message_date ?? "");
    const k = hashTxt(`${m.sender_role}|${m.receiver_role}|${data}|${texto}`);
    const dataSql = data ? sqlData(new Date(data)) : sqlData(new Date());
    // Mensagem que nós mesmos enviamos: descobre quem foi (pessoa ou Gerente IA)
    let autor: string | null = null;
    if (m.sender_role === "respondent" && claimId) {
      const env = db
        .prepare("SELECT id, autor FROM ml_envios WHERE claim_id = ? AND texto_hash = ? AND criado_em > datetime('now','-1 day') ORDER BY id LIMIT 1")
        .get(claimId, hashTxt(texto)) as { id: number; autor: string } | undefined;
      if (env) autor = env.autor;
    }
    const r = db
      .prepare("INSERT OR IGNORE INTO ml_mensagens (ocorrencia_id, chave, remetente, destinatario, texto, anexos, autor, data) VALUES (?,?,?,?,?,?,?,?)")
      .run(ocId, k, String(m.sender_role ?? ""), m.receiver_role ?? null, texto || "(anexo)", anexos, autor, dataSql);
    if (r.changes > 0) {
      novas++;
      if (autor && claimId) db.prepare("DELETE FROM ml_envios WHERE claim_id = ? AND texto_hash = ?").run(claimId, hashTxt(texto));
      if (m.sender_role === "complainant") novasDoComprador.push(texto || "(anexo)");
    }
  }
  if (avisar && novasDoComprador.length && oc) {
    // Comprador respondeu: tira de "aguardando" e avisa
    if (oc.status === "aguardando_cliente" || oc.status === "resolvida") {
      db.prepare("UPDATE ocorrencias SET status = 'em_analise', resolvida_em = NULL WHERE id = ?").run(ocId);
    }
    const ultimo = novasDoComprador[novasDoComprador.length - 1];
    void enviarTelegram(
      [
        `💬 <b>Comprador respondeu no Mercado Livre</b> <code>${esc(oc.protocolo)}</code>`,
        esc(ultimo.length > 400 ? ultimo.slice(0, 400) + "…" : ultimo),
        `<a href="${esc(config.publicUrl)}/painel#${encodeURIComponent(oc.protocolo)}">Abrir no painel</a>`,
      ].join("\n"),
    );
  }
  return novas;
}

// ---------- Responder o comprador ----------
const LIMITE_TEXTO = 2000;

export async function enviarMensagem(oc: any, texto: string, autor: string): Promise<{ destinatario: string }> {
  const t = texto.trim();
  if (t.length < 2) throw new MlErro(400, "Escreva a mensagem.");
  if (t.length > LIMITE_TEXTO) throw new MlErro(400, `A mensagem pode ter no máximo ${LIMITE_TEXTO} caracteres.`);
  const claimId = String(oc.ml_claim_id);
  // Detalhe atualizado: se já está em mediação, a mensagem vai ao mediador, não ao comprador
  const claim = await ml(`/post-purchase/v1/claims/${encodeURIComponent(claimId)}`);
  if (claim?.status === "closed") throw new MlErro(409, "Esta reclamação já foi encerrada no Mercado Livre.");
  const destinatario = claim?.stage === "dispute" ? "mediator" : "complainant";
  db.prepare("INSERT INTO ml_envios (claim_id, texto_hash, autor) VALUES (?,?,?)").run(claimId, hashTxt(t), autor);
  try {
    // O envio usa /actions/send-message; o /messages só aceita leitura (GET).
    await ml(`/post-purchase/v1/claims/${encodeURIComponent(claimId)}/actions/send-message`, {
      metodo: "POST",
      corpo: { receiver_role: destinatario, message: t },
    });
  } catch (e) {
    db.prepare("DELETE FROM ml_envios WHERE claim_id = ? AND texto_hash = ? AND autor = ?").run(claimId, hashTxt(t), autor);
    throw e;
  }
  const c = conexao();
  const resumo = resumoClaim(claim, c?.user_id ?? "", oc.ml_json ? JSON.parse(oc.ml_json) : {});
  db.prepare("UPDATE ocorrencias SET ml_json = ?, prazo_em = ?, atualizado_em = datetime('now') WHERE id = ?")
    .run(JSON.stringify(resumo), prazoDe(claim, c?.user_id ?? ""), oc.id);
  gravarMensagens(oc.id, await baixarMensagens(claimId));
  return { destinatario };
}

async function atualizarConta(ocId: number, pedido: string, vendedor: string): Promise<void> {
  try { await atualizarContaVenda(ocId, await ml(`/orders/${encodeURIComponent(pedido)}`), vendedor); }
  catch (e: any) {
    console.error(`[conta] pedido ${pedido}: ${e?.message}`);
    // v1.10.6: guarda o erro para aparecer no painel (e não reconsultar em seguida)
    registrarErroConta(ocId, `Não consegui ler o pedido no Mercado Livre: ${String(e?.message ?? e).slice(0, 200)}`);
  }
}

/** v1.27.1: procura o pedido no Tiny de novo agora (venda, carrinho e "S" + envio). Sem o carrinho ou o envio guardados,
 *  lê o pedido no ML. Achou: o caso passa a "encontrado". Devolve por quais números procurou. */
export async function procurarNoTinyAgora(oc: { id: number; pedido: string }): Promise<{ status: string; tentativas: string[]; pedido?: any }> {
  const cv = db.prepare("SELECT carrinho, envio_ida_id FROM conta_venda WHERE ocorrencia_id = ?").get(oc.id) as { carrinho: string | null; envio_ida_id: string | null } | undefined;
  let carrinho = cv?.carrinho ?? null, envio = cv?.envio_ida_id ?? null;
  if ((!carrinho || !envio) && conexao()) {
    try {
      const o: any = await ml(`/orders/${encodeURIComponent(oc.pedido)}`);
      carrinho ??= o?.pack_id != null && String(o.pack_id) !== String(o?.id ?? "") ? String(o.pack_id) : null;
      envio ??= o?.shipping?.id != null ? String(o.shipping.id) : null;
    } catch (e: any) { console.error(`[tiny] pedido ${oc.pedido} no ML: ${e?.message}`); }
  }
  const { resultado: t, tentativas } = await buscarPedidoMlDetalhado(oc.pedido, carrinho, envio);
  if (t.status === "encontrado") {
    db.prepare("UPDATE ocorrencias SET tiny_status = 'encontrado', tiny_json = ?, atualizado_em = datetime('now') WHERE id = ?").run(JSON.stringify(t.pedido), oc.id);
    // v1.27.2: já traz os itens do pedido (e o custo) do Tiny; antes esperava a rotina diária do custo
    await atualizarCustoTiny(oc.id);
  }
  return { status: t.status, tentativas, ...(t.status === "encontrado" ? { pedido: t.pedido } : t.status === "erro" ? { erro: t.detalhe } : {}) };
}

/** Botão "Atualizar do Mercado Livre" da conta da venda (v1.10.6). */
export async function atualizarContaAgora(oc: { id: number; pedido: string }): Promise<void> {
  const c = conexao();
  if (!c) throw new MlErro(409, "Mercado Livre não conectado.");
  await atualizarConta(oc.id, oc.pedido, c.user_id);
  await faturamentoAgora(oc);
}

/** v1.30.4: o botão espera o faturamento da venda (até 25 s, por causa do limite de 5 consultas por minuto no ML).
 *  Antes ele seguia em segundo plano e a tela recarregava antes de chegar, então os valores pareciam não mudar.
 *  Se passar do tempo, termina em segundo plano e aparece na próxima abertura do caso. */
async function faturamentoAgora(oc: { id: number; pedido: string }): Promise<void> {
  const p = atualizarFaturamentoDaVenda(oc.id, oc.pedido).catch((e) => console.error(`[conta] faturamento do pedido ${oc.pedido}: ${e?.message}`));
  await Promise.race([p, new Promise((r) => setTimeout(r, 25_000))]);
}

/** Reconsulta a conta de algumas ocorrências do ML por rodada (dinheiro ainda retido, ou conta antiga/inexistente). */
export async function completarContas(max = 10): Promise<number> {
  const c = conexao();
  if (!c) return 0;
  let n = 0;
  for (const p of contasPendentes(max)) { await atualizarConta(p.id, p.pedido, c.user_id); n++; }
  // v1.26.0: faturamento por venda, poucas por rodada (o ML permite 5 consultas por minuto)
  for (const p of faturamentosPendentes(4)) {
    try { await atualizarFaturamentoDaVenda(p.id, p.pedido); }
    catch (e: any) { console.error(`[conta] faturamento do pedido ${p.pedido}: ${e?.message}`); break; }
  }
  return n;
}

/** Relê uma reclamação agora (botão "Atualizar" da devolução). */
export async function atualizarOcorrenciaMl(oc: any): Promise<void> {
  const c = conexao();
  if (!c) throw new MlErro(409, "Mercado Livre não conectado.");
  // v1.23.0: pacote que voltou sem reclamação (entrega não realizada): só conta da venda e custo
  if (!oc.ml_claim_id) { await atualizarConta(oc.id, oc.pedido, c.user_id); await atualizarCustoTiny(oc.id); if (oc.pedido) await faturamentoAgora(oc); return; }
  const claim = await ml(`/post-purchase/v1/claims/${encodeURIComponent(String(oc.ml_claim_id))}`);
  await processarClaim(claim, c.user_id);
  await sincronizarDevolucao(oc.id, claim, c.user_id, true);
  await atualizarConta(oc.id, oc.pedido, c.user_id);
  await atualizarCustoTiny(oc.id);
  // v1.30.4: o botão da devolução também relê o faturamento (tarifa de devolução, cancelamentos de tarifa)
  if (oc.pedido) await faturamentoAgora(oc);
}

/** Diagnóstico (v1.8.1): tudo que o ML entrega sobre o dinheiro de um pedido, sem tratamento.
 *  Serve para confirmar os campos antes de montar a "conta da venda". Cada consulta que falhar vira { erro }. */
export async function financeiroBruto(oc: any): Promise<Record<string, unknown>> {
  const c = conexao();
  if (!c) throw new MlErro(409, "Mercado Livre não conectado.");
  const pedido = String(oc.pedido);
  const claimId = oc.ml_claim_id ? String(oc.ml_claim_id) : null;
  const tenta = async (nome: string, caminho: string) => {
    try { return [nome, await ml(caminho)] as const; }
    catch (e: any) { return [nome, { erro: e?.message, status: e?.status, corpo: e?.corpo ?? null }] as const; }
  };
  const consultas: Promise<readonly [string, unknown]>[] = [
    tenta("pedido", `/orders/${encodeURIComponent(pedido)}`),
    tenta("faturamento_periodos", `/billing/integration/monthly/periods?group=ML&document_type=BILL&limit=3`),
  ];
  if (claimId) {
    consultas.push(tenta("reclamacao", `/post-purchase/v1/claims/${encodeURIComponent(claimId)}`));
    consultas.push(tenta("devolucao_v2", `/post-purchase/v2/claims/${encodeURIComponent(claimId)}/returns`));
    consultas.push(tenta("devolucao_v1", `/post-purchase/v1/claims/${encodeURIComponent(claimId)}/returns`));
  }
  const out: Record<string, unknown> = Object.fromEntries(await Promise.all(consultas));
  // Envios (ida e volta) e pagamentos citados no pedido e na devolução
  const ped: any = out.pedido;
  const envios = new Set<string>();
  if (ped?.shipping?.id) envios.add(String(ped.shipping.id));
  for (const d of [out.devolucao_v2, out.devolucao_v1]) {
    const lista: any[] = Array.isArray(d) ? d : (d as any)?.results ?? (d as any)?.data ?? (d && typeof d === "object" && !(d as any).erro ? [d] : []);
    for (const r of lista) {
      if (r?.shipping?.id) envios.add(String(r.shipping.id));
      for (const e of Array.isArray(r?.shipments) ? r.shipments : []) if (e?.shipment_id ?? e?.id) envios.add(String(e.shipment_id ?? e.id));
    }
  }
  const extras: Promise<readonly [string, unknown]>[] = [];
  // Faturamento: lançamentos dos últimos períodos, filtrados por este pedido (o ML não aceita buscar direto pelo pedido)
  const periodos: any[] = Array.isArray((out.faturamento_periodos as any)?.results) ? (out.faturamento_periodos as any).results : [];
  for (const per of periodos.slice(0, 3)) {
    const chave = per?.key ?? per?.period?.key ?? per?.id;
    if (!chave) continue;
    extras.push((async () => {
      try {
        const det: any = await ml(`/billing/integration/periods/key/${encodeURIComponent(String(chave))}/group/ML/details?document_type=BILL&limit=1000`);
        const itens: any[] = Array.isArray(det?.results) ? det.results : [];
        const meus = itens.filter((it) => JSON.stringify(it).includes(pedido));
        return [`faturamento_${chave}`, { total_no_periodo: itens.length, deste_pedido: meus, exemplo: meus.length ? null : itens[0] ?? null }] as const;
      } catch (e: any) { return [`faturamento_${chave}`, { erro: e?.message, status: e?.status, corpo: e?.corpo ?? null }] as const; }
    })());
  }
  for (const id of envios) {
    extras.push(tenta(`envio_${id}`, `/shipments/${encodeURIComponent(id)}`));
    extras.push(tenta(`envio_${id}_custos`, `/shipments/${encodeURIComponent(id)}/costs`));
  }
  for (const pg of (Array.isArray(ped?.payments) ? ped.payments : []).slice(0, 5)) {
    if (pg?.id) extras.push(tenta(`pagamento_${pg.id}`, `/collections/${encodeURIComponent(String(pg.id))}`));
    // v1.21.4: no Mercado Pago, charges_details mostra o que foi estornado de tarifa e de envio
    if (pg?.id) extras.push(tenta(`pagamento_mp_${pg.id}`, `https://api.mercadopago.com/v1/payments/${encodeURIComponent(String(pg.id))}`));
  }
  if (ped?.pack_id) extras.push(tenta("pacote", `/packs/${encodeURIComponent(String(ped.pack_id))}`));
  Object.assign(out, Object.fromEntries(await Promise.all(extras)));
  // v1.10.6: o que o sistema já guardou do faturamento (sincronizado página a página) e a conta como está calculada
  out.faturamento_guardado = {
    sincronizacao: statusFaturamento(),
    lancamentos: lancamentosDoPedido(pedido, [...envios]),
  };
  if (oc.id != null) out.conta_calculada = contaDa(Number(oc.id));
  return { versao: config.version, consultado_em: new Date().toISOString(), pedido, claim_id: claimId, respostas: out };
}

/** v1.25.0: comparação das fontes de dinheiro do ML para as vendas informadas, para achar a que bate com a tela
 *  "Recebimento" do ML. Para cada venda: o que a Central calcula, o pagamento no Mercado Pago (cobranças e estornos),
 *  o faturamento por venda, as movimentações da conta e o que já foi guardado do faturamento. Só leitura. */
export async function compararFontes(vendas: string[]): Promise<Record<string, unknown>> {
  const c = conexao();
  if (!c) throw new MlErro(409, "Mercado Livre não conectado.");
  const tenta = async (caminho: string) => { try { return await ml(caminho); } catch (e: any) { return { erro: e?.message, status: e?.status, corpo: e?.corpo ?? null }; } };
  const enc = encodeURIComponent;
  const num = (v: any) => (typeof v === "number" ? Math.round(v * 100) / 100 : null);
  const resumoMp = (p: any) => {
    if (!p || p.erro) return p;
    const cobr: any[] = Array.isArray(p.charges_details) ? p.charges_details : [];
    return {
      status: p.status, status_detail: p.status_detail, valor: num(p.transaction_amount), reembolsado: num(p.transaction_amount_refunded),
      frete_pago_comprador: num(p.shipping_amount ?? p.shipping_cost), liquido: num(p.transaction_details?.net_received_amount),
      liberacao: p.money_release_date ?? null, status_liberacao: p.money_release_status ?? null,
      tarifas: (Array.isArray(p.fee_details) ? p.fee_details : []).map((f: any) => ({ tipo: f.type, valor: num(f.amount), pagador: f.fee_payer })),
      cobrancas: cobr.map((x: any) => ({ nome: x.name, tipo: x.type, de: x.accounts?.from, para: x.accounts?.to,
        valor: num(x.amounts?.original), estornado: num(x.amounts?.refunded), data: x.date_created ?? null })),
      reembolsos: (Array.isArray(p.refunds) ? p.refunds : []).map((r: any) => ({ valor: num(r.amount), data: r.date_created, motivo: r.reason ?? null })),
    };
  };
  const out: Record<string, unknown> = {};
  // v1.25.1: o número da tela do ML pode ser o do carrinho (pack); aí abre cada pedido do carrinho
  const alvos: { venda: string; carrinho: string | null }[] = [];
  for (const venda of vendas.slice(0, 5)) {
    const pedido: any = await tenta(`/orders/${enc(venda)}`);
    if (pedido?.status === 404 && pedido?.erro) {
      const pack: any = await tenta(`/packs/${enc(venda)}`);
      const ids = (Array.isArray(pack?.orders) ? pack.orders : []).map((o: any) => String(o?.id ?? "")).filter(Boolean);
      if (ids.length) { for (const id of ids.slice(0, 3)) alvos.push({ venda: id, carrinho: venda }); continue; }
      out[venda] = { pedido, carrinho: pack };
      continue;
    }
    alvos.push({ venda, carrinho: null });
  }
  for (const { venda, carrinho } of alvos.slice(0, 5)) {
    const pedido: any = await tenta(`/orders/${enc(venda)}`);
    const pags: any[] = Array.isArray(pedido?.payments) ? pedido.payments : [];
    const oc = db.prepare("SELECT id, protocolo FROM ocorrencias WHERE pedido IN (?, ?) AND anonimizada = 0 ORDER BY id DESC LIMIT 1").get(venda, carrinho ?? venda) as { id: number; protocolo: string } | undefined;
    const conta = oc ? contaDa(oc.id) : null;
    const fontes: Record<string, unknown> = {};
    for (const pg of pags.slice(0, 3)) {
      const id = enc(String(pg.id));
      fontes[`mp_pagamento_${pg.id}`] = resumoMp(await tenta(`https://api.mercadopago.com/v1/payments/${id}`));
      fontes[`mp_reembolsos_${pg.id}`] = await tenta(`https://api.mercadopago.com/v1/payments/${id}/refunds`);
      fontes[`mp_movimentos_${pg.id}`] = await tenta(`/mercadopago_account/movements/search?reference_id=${id}&limit=50`);
      fontes[`mp_movimentos_v1_${pg.id}`] = await tenta(`https://api.mercadopago.com/v1/account/movements/search?reference_id=${id}&limit=50`);
    }
    fontes.faturamento_por_venda = await tenta(`/billing/integration/group/ML/order/details?order_ids=${enc(venda)}`);
    fontes.faturamento_guardado = lancamentosDoPedido(venda, [pedido?.shipping?.id ? String(pedido.shipping.id) : null]);
    out[venda] = {
      carrinho,
      caso: oc?.protocolo ?? null,
      central: conta ? { preco: conta.preco, tarifa: conta.tarifa, envios: conta.envios, cancelamentos: conta.cancelamentos, total: conta.totalMl } : null,
      pedido: pedido?.erro ? pedido : { status: pedido?.status, tags: pedido?.tags, total: num(pedido?.total_amount), pagamentos: pags.map((p: any) => p.id),
        envio: pedido?.shipping?.id ?? null, mediacoes: pedido?.mediations ?? [], cancelamento: pedido?.cancel_detail ?? null },
      fontes,
    };
  }
  return { versao: config.version, consultado_em: new Date().toISOString(), vendedor: c.user_id, vendas: out };
}

// ---------- Agendamento ----------
export function iniciarSincronizacaoML(): void {
  if (!mlConfigurado()) {
    console.log("[ml] Integração com o Mercado Livre desligada (ML_CLIENT_ID/ML_CLIENT_SECRET vazios).");
    return;
  }
  console.log(`[ml] Integração ligada. ${conexao() ? `Conectado como ${conexao()!.nickname ?? conexao()!.user_id}.` : "Ainda não conectado: use a aba Equipe do painel."} Sincroniza a cada ${config.mlPollMinutes} min.`);
  const rodar = () => { if (conexao()) void sincronizar(); };
  setTimeout(rodar, 15000).unref();
  setInterval(rodar, config.mlPollMinutes * 60 * 1000).unref();
}

// ---------- v1.23.0: pacote devolvido sem reclamação (comprador não encontrado no endereço) ----------
// Quando a entrega falha, o Mercado Envios devolve o pacote ao vendedor sem abrir reclamação: não há claim para importar.
// O pacote chega com a etiqueta do envio de ida; ao bipar, a Central lê o envio no ML e abre o caso, já "Recebida, a conferir".

const SUBSTATUS_ENTREGA: [RegExp, string][] = [
  [/receiver_absent|buyer_absent|absent/, "comprador ausente no endereço"],
  [/bad_address|wrong_address|address|not_found|unknown/, "endereço não encontrado ou incompleto"],
  [/refused|rejected/, "comprador recusou o pacote"],
  [/unclaimed|not_picked|not_withdrawn/, "pacote não retirado"],
  [/damaged|lost|stolen/, "pacote danificado ou extraviado"],
];
export function motivoEntregaFalhou(substatus: string | null | undefined): string {
  const st = String(substatus ?? "").toLowerCase();
  for (const [re, t] of SUBSTATUS_ENTREGA) if (re.test(st)) return t;
  return "entrega não realizada";
}

/** O envio de ida voltou para o vendedor? (não entregue ou devolvido ao remetente) */
export function envioVoltou(s: any): boolean {
  const st = String(s?.status ?? "").toLowerCase(), sub = String(s?.substatus ?? "").toLowerCase();
  const hist = s?.status_history ?? {};
  if (st === "not_delivered" || st === "returned" || /return/.test(sub) || hist.date_returned || hist.date_not_delivered) return true;
  // v1.23.1: compra cancelada com o pacote já a caminho: o envio fica "cancelled", mas o pacote volta para a MCS
  // (ex.: venda 2000019473474248, "retornou porque a pessoa solicitou o cancelamento")
  return st === "cancelled" && Boolean(hist.date_shipped || hist.date_first_visit);
}

/** Motivo da volta do pacote, pelo envio (status, substatus). */
export function motivoDoEnvio(s: any): string {
  if (String(s?.status ?? "").toLowerCase() === "cancelled") return "compra cancelada com o pacote a caminho";
  return motivoEntregaFalhou(s?.substatus);
}

const vendedorDoEnvio = (s: any) => s?.sender_id ?? s?.origin?.sender_id ?? s?.seller_id ?? null;
const destinatarioDoEnvio = (s: any) => s?.receiver_id ?? s?.destination?.receiver_id ?? null;

/** Procura no ML o envio bipado (ou o pedido digitado) e, se for um pacote que voltou sem reclamação, abre o caso.
 *  Devolve o id da ocorrência (nova ou já existente para o pedido) ou null. */
export async function importarEnvioDevolvido(codigos: string[], autor: string): Promise<{ id: number | null; aviso: string | null }> {
  const c = conexao();
  if (!c) return { id: null, aviso: "Mercado Livre não conectado." };
  const motivos: string[] = [];
  let aviso: string | null = null;
  for (const cod of codigos.filter((x) => /^\d{10,16}$/.test(x))) {
    let envio: any = null;
    try {
      if (cod.startsWith("2000")) {
        const o = await ml(`/orders/${encodeURIComponent(cod)}`);
        const sid = o?.shipping?.id;
        if (sid) envio = await ml(`/shipments/${encodeURIComponent(String(sid))}`);
      } else {
        envio = await ml(`/shipments/${encodeURIComponent(cod)}`);
      }
    } catch (e: any) {
      if (e instanceof MlErro && e.status === 401) throw e;
      motivos.push(`${cod}: o ML respondeu ${e?.status ?? "erro"} ao consultar o envio`);
      continue;
    }
    if (!envio?.id) { motivos.push(`${cod}: o ML não devolveu dados do envio`); continue; }
    const eu = String(c.user_id);
    const vend = vendedorDoEnvio(envio);
    // v1.23.2: a etiqueta colada no pacote que volta é de um envio NOVO, de volta para a MCS (a MCS é a destinatária).
    // Ex.: bipe 48608227567 (volta) da venda 2000019473474248, cujo envio de ida era 48490674819.
    let ehVolta = String(destinatarioDoEnvio(envio) ?? "") === eu && String(vend ?? "") !== eu;
    const pedido = envio.order_id != null ? String(envio.order_id) : await pedidoDoEnvio(String(envio.id));
    if (!pedido) { motivos.push(`${cod}: envio sem pedido`); continue; }
    // v1.23.4: envio que não é da MCS como remetente: vale se o pedido é da MCS (o envio de volta nem sempre traz o destinatário)
    if (!ehVolta && vend != null && String(vend) !== eu) {
      try {
        const o = await ml(`/orders/${encodeURIComponent(pedido)}`);
        if (String(o?.seller?.id ?? "") === eu) ehVolta = true;
      } catch (e: any) { if (e instanceof MlErro && e.status === 401) throw e; }
      if (!ehVolta) { motivos.push(`${cod}: envio e pedido de outra conta`); continue; }
    }
    if (ehVolta) {
      // motivo pelo envio de ida do pedido
      let ida: any = null;
      try {
        const o = await ml(`/orders/${encodeURIComponent(pedido)}`);
        const sid = o?.shipping?.id;
        if (sid && String(sid) !== String(envio.id)) ida = await ml(`/shipments/${encodeURIComponent(String(sid))}`);
      } catch (e: any) { if (e instanceof MlErro && e.status === 401) throw e; }
      const id = await abrirCasoEntregaFalhou(ida?.id ? ida : envio, pedido, c.user_id, autor, envio);
      return { id, aviso: null };
    }
    if (!envioVoltou(envio)) {
      aviso = `O Mercado Livre não mostra devolução para este envio (situação: ${envio.status ?? "?"}${envio.substatus ? `, ${envio.substatus}` : ""}).`;
      continue;
    }
    const id = await abrirCasoEntregaFalhou(envio, pedido, c.user_id, autor);
    return { id, aviso: null };
  }
  return { id: null, aviso: aviso ?? (motivos.length ? `Consulta no ML: ${motivos.join("; ")}.` : null) };
}

/** v1.24.0: procura nas vendas recentes as entregas que não foram feitas (sem reclamação) e já abre o caso, "Em trânsito".
 *  Necessário porque a etiqueta colada no pacote que volta nem sempre é um envio que a API do ML mostra
 *  (ex.: bipe 48605953439 dá 404 em /shipments; envio de ida 48449886999). Assim a devolução já está na Central
 *  e, no bipe, a equipe só aponta qual caso é aquele pacote. Cada venda é consultada até ter resposta final. */
export async function buscarEntregasNaoRealizadas(vendedor: string, maxEnvios = 30, dias = 45): Promise<number> {
  const desde = new Date(Date.now() - dias * 864e5).toISOString().replace(/\.\d+Z$/, ".000-00:00");
  const visto = db.prepare("SELECT 1 FROM ml_pedidos_vistos WHERE pedido = ?");
  const marcar = db.prepare("INSERT OR IGNORE INTO ml_pedidos_vistos (pedido) VALUES (?)");
  const temDevolucao = db.prepare(
    "SELECT 1 FROM ocorrencias o JOIN devolucoes d ON d.ocorrencia_id = o.id WHERE o.origem = 'ml' AND o.pedido = ? AND o.anonimizada = 0");
  let abertos = 0, consultas = 0;
  // v1.24.2: busca filtrada (canceladas e "não entregue") em vez das últimas 400 vendas: com muitas vendas, as de
  // 2 ou 3 semanas atrás nunca eram lidas (ex.: venda 2000019473474248, cancelada com o pacote a caminho).
  // O filtro do lado do código continua, caso o ML ignore algum filtro da busca.
  for (const filtro of [{ "order.status": "cancelled" }, { tags: "not_delivered" }] as Record<string, string>[])
  for (let offset = 0; offset < 1000; offset += 50) {
    const q = new URLSearchParams({ seller: vendedor, ...filtro, sort: "date_desc", "order.date_created.from": desde, limit: "50", offset: String(offset) });
    const lista = listaDe(await ml(`/orders/search?${q}`));
    for (const o of lista) {
      const pedido = String(o?.id ?? ""), sid = o?.shipping?.id;
      const tags: string[] = Array.isArray(o?.tags) ? o.tags : [];
      if (!pedido || !sid || !(tags.includes("not_delivered") || o.status === "cancelled")) continue;
      if (visto.get(pedido)) continue;
      if (temDevolucao.get(pedido)) { marcar.run(pedido); continue; }
      if (consultas >= maxEnvios) return abertos;
      consultas++;
      let envio: any;
      try { envio = await ml(`/shipments/${encodeURIComponent(String(sid))}`); }
      catch (e: any) { if (e instanceof MlErro && e.status === 401) throw e; continue; }
      if (envioVoltou(envio)) {
        await abrirCasoEntregaFalhou(envio, pedido, vendedor, "Central (sincronização)", null, true);
        marcar.run(pedido);
        abertos++;
      } else if (["delivered", "cancelled"].includes(String(envio?.status ?? ""))) marcar.run(pedido); // resposta final: não volta
    }
    if (lista.length < 50) break;
  }
  return abertos;
}

/** v1.24.4: códigos do envio de volta guardados nas devoluções das mediações da venda (ex.: venda 2000019473474248,
 *  mediação 5613713033 de cancelamento: o envio de volta 48608227567 não aparece em /shipments, nem no pedido). */
export function codigosDeVolta(resp: any, ida: string | null): string[] {
  const out = new Set<string>();
  const anda = (v: any, chave: string, pai: string) => {
    if (v == null) return;
    if (Array.isArray(v)) { for (const x of v) anda(x, chave, pai); return; }
    if (typeof v === "object") { for (const [k, x] of Object.entries(v)) anda(x, k, chave); return; }
    const t = String(v);
    const ehEnvio = chave === "shipment_id" || (chave === "id" && /shipments?|shipping/.test(pai));
    if (ehEnvio && /^\d{10,13}$/.test(t)) out.add(t);
    else if (chave === "tracking_number" && /^[A-Z0-9]{8,30}$/i.test(t)) out.add(t.toUpperCase());
  };
  anda(resp, "", "");
  if (ida) out.delete(ida);
  return [...out];
}

/** Liga à devolução sem etiqueta de volta o primeiro código de envio achado nas devoluções das mediações da venda. */
export async function ligarEtiquetaDeVolta(ocId: number, pedido: string, ida: string | null): Promise<string | null> {
  let o: any;
  try { o = await ml(`/orders/${encodeURIComponent(pedido)}`); }
  catch (e: any) { if (e instanceof MlErro && e.status === 401) throw e; return null; }
  for (const m of Array.isArray(o?.mediations) ? o.mediations : []) {
    if (!m?.id) continue;
    let r: any;
    try { r = await ml(`/post-purchase/v2/claims/${encodeURIComponent(String(m.id))}/returns`); }
    catch (e: any) { if (e instanceof MlErro && e.status === 401) throw e; continue; }
    const cod = codigosDeVolta(r, ida ?? (o?.shipping?.id != null ? String(o.shipping.id) : null)).find((x) => /^\d+$/.test(x));
    if (cod) {
      const mudou = db.prepare("UPDATE devolucoes SET codigo_volta = ? WHERE ocorrencia_id = ? AND codigo_volta IS NULL").run(cod, ocId).changes;
      if (mudou) db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)")
        .run(ocId, `Etiqueta de volta ${cod} lida no Mercado Livre (devolução da mediação ${m.id}).`, "Central (sincronização)");
      return cod;
    }
  }
  return null;
}

/** Na sincronização: procura a etiqueta de volta das devoluções sem reclamação que ainda não têm uma. Cada uma é tentada uma vez. */
export async function ligarEtiquetasDeVolta(max = 10): Promise<number> {
  const pend = db.prepare(
    `SELECT o.id, o.pedido, d.envio_id FROM ocorrencias o JOIN devolucoes d ON d.ocorrencia_id = o.id
     WHERE o.origem = 'ml' AND o.anonimizada = 0 AND d.origem = 'entrega' AND d.codigo_volta IS NULL
       AND o.criado_em >= datetime('now', '-45 days')
       AND NOT EXISTS (SELECT 1 FROM ml_pedidos_vistos v WHERE v.pedido = 'volta:' || o.pedido)
     ORDER BY o.id DESC LIMIT ?`).all(max) as { id: number; pedido: string; envio_id: string | null }[];
  let n = 0;
  for (const p of pend) {
    if (await ligarEtiquetaDeVolta(p.id, p.pedido, p.envio_id)) n++;
    db.prepare("INSERT OR IGNORE INTO ml_pedidos_vistos (pedido) VALUES (?)").run(`volta:${p.pedido}`);
  }
  return n;
}

/** v1.23.4: diagnóstico de um código bipado: o que o ML devolve para o envio e o pedido, sem tratamento.
 *  v1.24.3: com o número da venda (2000...), lê também outros endereços do ML sobre o envio de ida e a venda, e com
 *  `procurar` diz em quais respostas aparece o código da etiqueta de volta (para descobrir onde o ML guarda esse envio). */
export async function envioBruto(codigo: string, procurar = ""): Promise<Record<string, unknown>> {
  const c = conexao();
  if (!c) throw new MlErro(409, "Mercado Livre não conectado.");
  const tenta = async (caminho: string) => { try { return await ml(caminho); } catch (e: any) { return { erro: e?.message, status: e?.status, corpo: e?.corpo ?? null }; } };
  const enc = encodeURIComponent;
  if (codigo.startsWith("2000")) {
    const pedido: any = await tenta(`/orders/${enc(codigo)}`);
    const sid = pedido?.shipping?.id ? String(pedido.shipping.id) : null;
    const caminhos = [
      `/orders/${enc(codigo)}`, `/orders/${enc(codigo)}/shipments`, `/orders/${enc(codigo)}/feedback`,
      `/post-purchase/v1/claims/search?resource_id=${enc(codigo)}`, `/post-purchase/v1/claims/search?resource=order&resource_id=${enc(codigo)}`,
      `/v2/orders/${enc(codigo)}/returns`, `/marketplace/orders/${enc(codigo)}`,
      ...(sid ? [`/shipments/${sid}`, `/shipments/${sid}/history`, `/shipments/${sid}/items`, `/shipments/${sid}/lead_time`,
        `/shipments/${sid}/returns`, `/shipments/${sid}/carrier`, `/shipments/${sid}/costs`, `/shipments/${sid}/sla`,
        `/shipments/${sid}/delays`, `/marketplace/shipments/${sid}`, `/shipments/${sid}/tracking`] : []),
    ];
    // v1.24.4: a venda pode ter mediação (reclamação de cancelamento): a devolução e o envio de volta ficam nela
    for (const m of Array.isArray(pedido?.mediations) ? pedido.mediations : []) {
      const mid = enc(String(m?.id ?? ""));
      if (mid) caminhos.push(`/post-purchase/v1/claims/${mid}`, `/post-purchase/v2/claims/${mid}/returns`, `/post-purchase/v1/claims/${mid}/returns`);
    }
    const respostas: Record<string, unknown> = {};
    for (const cam of caminhos) respostas[cam] = cam === caminhos[0] ? pedido : await tenta(cam);
    const alvo = procurar.replace(/\D/g, "");
    const achou = alvo ? Object.entries(respostas).filter(([, v]) => JSON.stringify(v ?? null).includes(alvo)).map(([k]) => k) : null;
    return { versao: config.version, vendedor: c.user_id, pedido: codigo, envio_de_ida: sid, procurar: alvo || null, achou, respostas };
  }
  const envio: any = await tenta(`/shipments/${enc(codigo)}`);
  const itens = await tenta(`/shipments/${enc(codigo)}/items`);
  const pedidoId = envio?.order_id ?? (Array.isArray(itens) ? (itens as any[])[0]?.order_id : null);
  const pedido: any = pedidoId ? await tenta(`/orders/${enc(String(pedidoId))}`) : null;
  const ida = pedido?.shipping?.id && String(pedido.shipping.id) !== codigo ? await tenta(`/shipments/${enc(String(pedido.shipping.id))}`) : null;
  return { versao: config.version, vendedor: c.user_id, codigo, envio, itens, pedido_id: pedidoId ?? null,
    pedido: pedido ? { id: pedido.id, status: pedido.status, seller: pedido.seller?.id, shipping: pedido.shipping } : null, envio_de_ida: ida };
}

async function abrirCasoEntregaFalhou(envio: any, pedido: string, vendedor: string, autor: string, volta: any = null, aCaminho = false): Promise<number> {
  const motivo = volta && envio === volta ? "entrega não realizada" : motivoDoEnvio(envio);
  // v1.24.0: aCaminho = achado pela Central na sincronização, antes de o pacote chegar: fica "Em trânsito" até ser bipado
  const textoEvento = aCaminho
    ? `Entrega não realizada no Mercado Livre (${motivo}), sem reclamação: o pacote está voltando para a MCS. Ao chegar, bipe a etiqueta.`
    : `Pacote devolvido pelo Mercado Envios (${motivo}), sem reclamação no Mercado Livre. Bipado na MCS: devolução recebida, a conferir.`;
  const novaDevolucao = (ocId: number) => {
    db.prepare(
      `INSERT INTO devolucoes (ocorrencia_id, origem, status, ml_status, ml_subtype, envio_id, envio_status, recebida_em, frete_revisto, aberta_em)
       VALUES (?, 'entrega', ?, ?, ?, ?, ?, ${aCaminho ? "NULL" : "datetime('now')"}, ?, datetime(?))`,
    ).run(ocId, aCaminho ? "em_transito" : "recebida", aCaminho ? "entrega_a_caminho" : "entrega_nao_realizada",
      envio.substatus ?? null, String((volta ?? envio).id), (volta ?? envio).status ?? null, volta ? 0 : 1,
      // v1.24.5: quando o pacote voltou (ou a entrega falhou), para ordenar a lista do bipe
      envio.status_history?.date_returned ?? envio.status_history?.date_not_delivered ?? envio.status_history?.date_cancelled ?? null);
    if (!aCaminho) db.prepare("UPDATE ocorrencias SET tratar = 1, atualizado_em = datetime('now') WHERE id = ?").run(ocId);
    db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)").run(ocId, textoEvento, autor);
  };
  // Já existe caso deste pedido (ex.: reclamação aberta depois): só acrescenta a devolução
  const existente = db.prepare("SELECT o.id FROM ocorrencias o WHERE o.origem = 'ml' AND o.pedido = ? AND o.anonimizada = 0 ORDER BY o.id DESC LIMIT 1")
    .get(pedido) as { id: number } | undefined;
  if (existente) {
    if (!db.prepare("SELECT 1 FROM devolucoes WHERE ocorrencia_id = ?").get(existente.id)) db.transaction(() => novaDevolucao(existente.id))();
    return existente.id;
  }
  const { pack, nome, titulo, produtos, bruto } = await dadosDoPedido({ resource: "order", resource_id: pedido });
  const tiny = await buscarNoTiny(pedido, pack, bruto);
  const descricao = [
    "Pacote devolvido pelo Mercado Envios: a entrega não foi feita e não há reclamação no Mercado Livre.",
    `Motivo: ${motivo}${envio.substatus ? ` [${envio.substatus}]` : ""}`,
    titulo ? `Produto: ${titulo}` : "",
    `Envio: ${envio.id}`,
  ].filter(Boolean).join("\n");
  const resumo = { sem_reclamacao: true, status: "closed", motivo: "Entrega não realizada", motivo_detalhe: motivo, motivo_lido: 1,
    envio: { id: String(envio.id), status: envio.status ?? null, substatus: envio.substatus ?? null } };
  let ocId = 0;
  db.transaction(() => {
    for (let t = 0; ; t++) {
      try {
        const r = db.prepare(
          `INSERT INTO ocorrencias (protocolo, canal, pedido, tipo, descricao, nome, email, telefone, tiny_status, tiny_json,
                                    origem, ml_claim_id, ml_json, prazo_em, produto_json)
           VALUES (?, 'mercado_livre', ?, 'nao_recebido', ?, ?, '', NULL, ?, ?, 'ml', NULL, ?, NULL, ?)`,
        ).run(gerarProtocolo(), pedido, descricao, nome, tiny.status, tiny.status === "encontrado" ? JSON.stringify(tiny.pedido) : null,
          JSON.stringify(resumo), produtos.length ? JSON.stringify(produtos) : null);
        ocId = Number(r.lastInsertRowid);
        break;
      } catch (e: any) {
        if (e?.code === "SQLITE_CONSTRAINT_UNIQUE" && t < 5) continue;
        throw e;
      }
    }
    novaDevolucao(ocId);
  })();
  if (bruto) await atualizarContaVenda(ocId, bruto, vendedor);
  await atualizarCustoTiny(ocId);
  return ocId;
}
