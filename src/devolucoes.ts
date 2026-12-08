import { CONFERENCIAS, DESFECHOS, RISCOS_SEGURANCA, SOLUCOES_CONSUMIDOR, TRATATIVAS_FABRICANTE, ESTADOS_UNIDADE, STATUS_DEVOLUCAO, UNIDADE_COM_PERDA, config, type Conferencia, type EstadoUnidade, type StatusDevolucao } from "./config.js";
import { db } from "./db.js";
import { MlErro, ml } from "./ml-api.js";
import { esc } from "./notify.js";

/** Devoluções do Mercado Livre (v1.8.0): importa da API, calcula o status, guarda conferência e custos e contesta. */

const sqlData = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
const dataSql = (v: unknown): string | null => {
  if (typeof v !== "string" || !v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : sqlData(d);
};
const centavosDe = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) : null);
const reais = (c: number | null | undefined) => (c == null ? null : c / 100);

// ---------- Leitura da resposta do ML (funções puras, testadas) ----------
export interface RetornoMl {
  returnId: string | null;
  mlStatus: string | null;
  subtype: string | null;
  tipo: string | null;
  dinheiro: string | null;
  envioId: string | null;
  envioStatus: string | null;
  rastreio: string | null;
  previsaoEm: string | null;
  abertaEm: string | null;
  enviadaEm: string | null;
  recebidaEm: string | null;
  fechadaEm: string | null;
  reembolsoEm: string | null;
  /** v1.29.0: unidades que o comprador devolve e o total delas no pedido (orders[].return_quantity / total_quantity) */
  qtdDevolvida: number | null;
  qtdTotal: number | null;
}

/** v1.29.0: soma de return_quantity e total_quantity dos itens da devolução; null quando o ML não informa. */
export function quantidades(r: any): { qtdDevolvida: number | null; qtdTotal: number | null } {
  const itens: any[] = Array.isArray(r?.orders) ? r.orders : [];
  const soma = (k: string) => {
    const vals = itens.map((x) => Number(x?.[k])).filter((n) => Number.isFinite(n) && n >= 0);
    return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  };
  return { qtdDevolvida: soma("return_quantity"), qtdTotal: soma("total_quantity") };
}

/** Aceita objeto único ou lista (a doc do ML varia) e devolve a devolução mais recente, já normalizada. */
export function extrairRetorno(resp: any): RetornoMl | null {
  const lista: any[] = Array.isArray(resp) ? resp
    : Array.isArray(resp?.results) ? resp.results
    : Array.isArray(resp?.data) ? resp.data
    : Array.isArray(resp?.returns) ? resp.returns
    : [resp];
  const validos = lista.filter((x) => x && typeof x === "object");
  if (!validos.length) return null;
  const chave = (x: any) => String(x.last_updated ?? x.date_created ?? "");
  const r = [...validos].sort((a, b) => chave(b).localeCompare(chave(a)))[0];
  if (!r.status && !r.shipping && !r.shipments && !r.subtype) return null;
  const env = r.shipping ?? (Array.isArray(r.shipments) ? r.shipments[0] : null) ?? {};
  const histLista: any[] = Array.isArray(env.status_history) ? env.status_history : [];
  const histObj: any = env.status_history && !Array.isArray(env.status_history) ? env.status_history : {};
  const quando = (st: string) => {
    const h = histLista.find((x) => x?.status === st);
    return dataSql(h?.date ?? h?.date_created ?? h?.timestamp ?? histObj[`date_${st}`]);
  };
  const str = (v: unknown) => (v == null || v === "" ? null : String(v));
  return {
    returnId: str(r.id ?? r.return_id ?? r.resource_id),
    mlStatus: str(r.status),
    subtype: str(r.subtype),
    tipo: str(r.type),
    dinheiro: str(r.status_money),
    envioId: str(env.id ?? env.shipment_id),
    envioStatus: str(env.status),
    rastreio: str(env.tracking_number),
    previsaoEm: dataSql(env.lead_time?.estimated_delivery_time?.date),
    abertaEm: dataSql(r.date_created),
    enviadaEm: quando("shipped"),
    recebidaEm: quando("delivered") ?? (env.status === "delivered" || r.status === "delivered" ? dataSql(r.last_updated) : null),
    fechadaEm: dataSql(r.date_closed),
    reembolsoEm: dataSql(r.refund_at),
    ...quantidades(r),
  };
}

export interface EntradaStatus {
  mlStatus: string | null;
  envioStatus: string | null;
  acoes: string[];
  conferencia: string | null;
  contestacao: string | null;
}

/** Status que a equipe vê, a partir do que o ML informa e do que a equipe já registrou. */
export function calcularStatus(i: EntradaStatus): StatusDevolucao {
  const s = i.mlStatus, e = i.envioStatus;
  if (s === "cancelled" || s === "failed" || s === "expired") return "cancelada";
  if (s === "closed") return "encerrada";
  if (i.contestacao === "enviada") return "em_contestacao";
  if (i.contestacao === "ganha" || i.contestacao === "perdida") return "encerrada";
  if (e === "cancelled") return "cancelada";
  // v1.23.0: pacote que voltou sem reclamação (entrega não realizada) só existe depois de bipado na MCS
  if (s === "entrega_nao_realizada") return i.conferencia ? "conferida" : "recebida";
  // v1.24.0: entrega não realizada achada na sincronização: o pacote ainda está voltando
  if (s === "entrega_a_caminho") return i.conferencia ? "conferida" : "em_transito";
  if (s === "delivered" || e === "delivered") return i.conferencia ? "conferida" : "recebida";
  if (s === "not_delivered" || e === "not_delivered") return "nao_entregue";
  if (s === "shipped" || e === "shipped") return "em_transito";
  // "label_generated": a etiqueta de volta já existe e o comprador ainda vai postar
  return i.acoes.includes("allow_return_label") && s !== "label_generated" ? "aguardando_liberacao" : "liberada";
}

/** Custo do frete da devolução que fica com o vendedor. A resposta do ML não é bem documentada: lê o que reconhece. */
export function custoDoEnvio(resp: any, vendedor?: string | null): number | null {
  if (!resp || typeof resp !== "object") return null;
  const senders: any[] = Array.isArray(resp.senders) ? resp.senders : [];
  // v1.22.4: no envio da devolução a MCS é quem RECEBE o pacote (receiver); o sender é o comprador, com custo 0.
  // Antes só se olhava os senders e, sem a MCS entre eles, valia o custo do comprador: a etiqueta saía R$ 0,00
  // (ex.: venda 2000016208493965, tarifa de devolução de 40,90 no ML).
  if (vendedor) {
    let total = 0, achou = false;
    for (const x of senders) if (String(x?.user_id) === String(vendedor) && typeof x?.cost === "number") { total += x.cost; achou = true; }
    const rec = resp.receiver;
    if (rec && String(rec.user_id) === String(vendedor) && typeof rec.cost === "number") { total += rec.cost; achou = true; }
    if (achou) return Math.round(total * 100);
    if (senders.length || rec) return null; // a MCS não aparece: não dá para saber quanto ela paga
  }
  if (senders.length) {
    const soma = senders.reduce((t, x) => t + (typeof x?.cost === "number" ? x.cost : 0), 0);
    if (senders.some((x) => typeof x?.cost === "number")) return Math.round(soma * 100);
  }
  return centavosDe(resp.cost) ?? centavosDe(resp.gross_amount);
}

/** v1.22.4: relê uma vez o custo do envio de cada devolução (inclusive as encerradas), com a regra nova acima. */
export async function refazerFretesDevolucao(vendedor: string, max = 30): Promise<number> {
  const linhas = db.prepare(
    `SELECT ocorrencia_id, envio_id FROM devolucoes WHERE frete_revisto = 0 AND envio_id IS NOT NULL LIMIT ?`,
  ).all(max) as { ocorrencia_id: number; envio_id: string }[];
  let n = 0;
  for (const l of linhas) {
    try {
      const c = custoDoEnvio(await ml(`/shipments/${encodeURIComponent(l.envio_id)}/costs`), vendedor);
      db.prepare("UPDATE devolucoes SET frete_ml_centavos = ?, frete_revisto = 1 WHERE ocorrencia_id = ?").run(c, l.ocorrencia_id);
      n++;
    } catch (e: any) {
      console.error(`[devolucao] custo do envio ${l.envio_id}: ${e?.message}`);
      if (e instanceof MlErro && e.status === 401) throw e;
      db.prepare("UPDATE devolucoes SET frete_revisto = 1 WHERE ocorrencia_id = ?").run(l.ocorrencia_id);
    }
  }
  return n;
}

export function acoesDoVendedor(claim: any, vendedor: string): string[] {
  const eu = (claim?.players ?? []).find((p: any) => p.role === "respondent" && String(p.user_id) === String(vendedor));
  return (eu?.available_actions ?? []).map((a: any) => String(a.action)).filter(Boolean);
}

/** v1.22.0: caso que a MCS trata. Os do ML só entram quando alguém mexeu: bipou o pacote, trouxe para tratar,
 *  pegou para a fila, conferiu a devolução ou fez qualquer ação (evento com autor que não é o Sistema).
 *  `p` é o prefixo da tabela de ocorrências na consulta (ex.: "o."). */
export const paraTratarSql = (p = "") => `(${p}origem != 'ml' OR ${p}tratar = 1 OR ${p}responsavel_id IS NOT NULL
  OR ${p}id IN (SELECT ocorrencia_id FROM eventos WHERE autor IS NOT NULL AND autor != 'Sistema')
  OR ${p}id IN (SELECT ocorrencia_id FROM devolucoes WHERE conferencia IS NOT NULL))`;

// ---------- Banco ----------
const FINAIS: StatusDevolucao[] = ["encerrada", "cancelada"];

/** A devolução ainda anda (ou a ocorrência ainda não tem registro): vale reconsultar o ML no próximo ciclo. */
export function precisaVerDevolucao(ocorrenciaId: number): boolean {
  const d = db.prepare("SELECT status FROM devolucoes WHERE ocorrencia_id = ?").get(ocorrenciaId) as { status: StatusDevolucao } | undefined;
  if (!d) return semDevolucaoAte.get(ocorrenciaId) ? Date.now() > (semDevolucaoAte.get(ocorrenciaId) ?? 0) : true;
  return !FINAIS.includes(d.status);
}

// Reclamações que o ML disse não ter devolução: não perguntar de novo por 1 hora
const semDevolucaoAte = new Map<number, number>();

function produtosDe(json: string | null | undefined): any[] {
  try { const j = json ? JSON.parse(json) : []; return Array.isArray(j) ? j : []; } catch { return []; }
}


/** Importa/atualiza a devolução da reclamação. Nunca lança: falha vai para o log. */
export async function sincronizarDevolucao(ocId: number, claim: any, vendedor: string, forcar = false): Promise<void> {
  try {
    const entidades: unknown = claim?.related_entities;
    if (Array.isArray(entidades) && !entidades.includes("return") && !forcar) return;
    const claimId = String(claim.id);
    let resp: any;
    try {
      resp = await ml(`/post-purchase/v2/claims/${encodeURIComponent(claimId)}/returns`);
    } catch (e: any) {
      if (e instanceof MlErro && (e.status === 404 || e.status === 400)) {
        if (!db.prepare("SELECT 1 FROM devolucoes WHERE ocorrencia_id = ?").get(ocId)) semDevolucaoAte.set(ocId, Date.now() + 3600_000);
        return;
      }
      throw e;
    }
    const r = extrairRetorno(resp);
    if (!r) return;
    semDevolucaoAte.delete(ocId);

    const acoes = acoesDoVendedor(claim, vendedor);
    const existente = db.prepare("SELECT * FROM devolucoes WHERE ocorrencia_id = ?").get(ocId) as any | undefined;
    const oc = db.prepare("SELECT protocolo, pedido, nome, produto_json FROM ocorrencias WHERE id = ?").get(ocId) as
      { protocolo: string; pedido: string; nome: string; produto_json: string | null } | undefined;
    if (!oc) return;

    // Frete da devolução: só o que a equipe digitou. v1.23.3: o custo do envio de volta que o ML informa é só uma
    // previsão (frete_ml_centavos): o ML nem sempre cobra (ex.: venda 2000019417381108, informa 40,90 e não cobrou).
    // Na conta da venda a etiqueta entra quando aparece cobrada no faturamento ("Tarifa de devolução") ou digitada.
    const frete: number | null = existente?.frete_origem === "manual" ? existente.frete_centavos ?? null : null;
    const freteOrigem: string | null = frete != null ? "manual" : null;
    let freteMl: number | null = existente?.frete_ml_centavos ?? null;
    if (r.envioId) {
      try { freteMl = custoDoEnvio(await ml(`/shipments/${encodeURIComponent(r.envioId)}/costs`), vendedor); }
      catch (e: any) { console.error(`[devolucao] custo do envio ${r.envioId}: ${e?.message}`); }
    }
    // Reembolso: devolução total = valor dos produtos (estimativa). A equipe pode corrigir.
    let reembolso: number | null = existente?.reembolso_centavos ?? null;
    let reembolsoOrigem: string | null = existente?.reembolso_origem ?? null;
    if (reembolsoOrigem !== "manual" && r.subtype === "return_total") {
      const total = produtosDe(oc.produto_json).reduce((t, p) => t + (typeof p.preco === "number" ? p.preco * (p.qtd ?? 1) : 0), 0);
      if (total > 0) { reembolso = Math.round(total * 100); reembolsoOrigem = "estimado"; }
    }

    const calculado = calcularStatus({
      mlStatus: r.mlStatus, envioStatus: r.envioStatus, acoes,
      conferencia: existente?.conferencia ?? null, contestacao: existente?.contestacao_status ?? null,
    });
    // v1.22.0: pacote bipado na MCS vale mais que o ML ainda dizendo que está a caminho
    const ANTES: StatusDevolucao[] = ["aguardando_liberacao", "liberada", "em_transito", "nao_entregue"];
    const status: StatusDevolucao = ["recebida", "conferida"].includes(existente?.status) && ANTES.includes(calculado) ? (existente?.conferencia ? "conferida" : "recebida") : calculado;
    const resumo = JSON.stringify({ id: r.returnId, status: r.mlStatus, subtype: r.subtype, tipo: r.tipo, dinheiro: r.dinheiro, envio: r.envioStatus });

    if (!existente) {
      db.transaction(() => {
        db.prepare(
          `INSERT INTO devolucoes (ocorrencia_id, claim_id, return_id, status, ml_status, ml_subtype, ml_tipo, dinheiro, envio_id, envio_status,
             rastreio, previsao_em, aberta_em, enviada_em, recebida_em, fechada_em, reembolso_em, acoes_json,
             frete_centavos, frete_origem, reembolso_centavos, reembolso_origem, ml_json, frete_ml_centavos, qtd_ml, qtd_ml_total)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(ocId, claimId, r.returnId, status, r.mlStatus, r.subtype, r.tipo, r.dinheiro, r.envioId, r.envioStatus,
          r.rastreio, r.previsaoEm, r.abertaEm, r.enviadaEm, r.recebidaEm, r.fechadaEm, r.reembolsoEm, JSON.stringify(acoes),
          frete, freteOrigem, reembolso, reembolsoOrigem, resumo, freteMl, r.qtdDevolvida, r.qtdTotal);
        db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)")
          .run(ocId, `Devolução importada do Mercado Livre: ${STATUS_DEVOLUCAO[status]}.`, "Sistema");
      })();
      return; // v1.21.5: sem aviso por devolução; entra no relatório das 9h e 17h

    }

    db.prepare(
      `UPDATE devolucoes SET status = ?, ml_status = ?, ml_subtype = ?, ml_tipo = ?, dinheiro = ?, envio_id = ?, envio_status = ?, rastreio = ?,
         previsao_em = ?, aberta_em = ?, enviada_em = ?, recebida_em = ?, fechada_em = ?, reembolso_em = ?, acoes_json = ?, return_id = ?,
         frete_centavos = ?, frete_origem = ?, reembolso_centavos = ?, reembolso_origem = ?, ml_json = ?, frete_ml_centavos = ?,
         qtd_ml = COALESCE(?, qtd_ml), qtd_ml_total = COALESCE(?, qtd_ml_total), atualizado_em = datetime('now')
       WHERE id = ?`,
    ).run(status, r.mlStatus, r.subtype, r.tipo, r.dinheiro, r.envioId, r.envioStatus, r.rastreio,
      r.previsaoEm, r.abertaEm, r.enviadaEm, r.recebidaEm, r.fechadaEm, r.reembolsoEm, JSON.stringify(acoes), r.returnId,
      frete, freteOrigem, reembolso, reembolsoOrigem, resumo, freteMl, r.qtdDevolvida, r.qtdTotal, existente.id);
    if (existente.status !== status) {
      db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)")
        .run(ocId, `Devolução: ${STATUS_DEVOLUCAO[status]}.`, "Sistema");
    }
  } catch (e: any) {
    console.error(`[devolucao] reclamação ${claim?.id}: ${e?.message}`);
  }
}

// ---------- Relatório de devoluções no Telegram (v1.21.5: substitui o aviso a cada devolução) ----------
type LinhaRel = { protocolo: string; pedido: string; nome: string };
export function montarRelatorioDevolucoes(desde: string | null) {
  const lista = (status: string) => db.prepare(
    `SELECT o.protocolo, o.pedido, o.nome FROM devolucoes d JOIN ocorrencias o ON o.id = d.ocorrencia_id
     WHERE d.status = ? ORDER BY d.atualizado_em LIMIT 50`,
  ).all(status) as LinhaRel[];
  const n = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;
  const base = desde ?? "1970-01-01 00:00:00";
  return {
    novas: n("SELECT COUNT(*) n FROM devolucoes WHERE criado_em > ?", base),
    chegaram: n("SELECT COUNT(DISTINCT ocorrencia_id) n FROM eventos WHERE autor = 'Sistema' AND criado_em > ? AND texto IN ('Devolução: Recebida, a conferir.', 'Devolução importada do Mercado Livre: Recebida, a conferir.')", base),
    liberar: lista("aguardando_liberacao"),
    conferir: lista("recebida"),
    naoChegou: lista("nao_entregue"),
    caminho: n("SELECT COUNT(*) n FROM devolucoes WHERE status IN ('liberada','em_transito')"),
  };
}

export function textoRelatorioDevolucoes(r: ReturnType<typeof montarRelatorioDevolucoes>, hora: number): string | null {
  if (!r.novas && !r.chegaram && !r.liberar.length && !r.conferir.length && !r.naoChegou.length) return null;
  const link = (p: string) => `<a href="${esc(config.publicUrl)}/painel#${encodeURIComponent(p)}">${esc(p)}</a>`;
  const bloco = (titulo: string, itens: LinhaRel[]) => itens.length
    ? [titulo, ...itens.slice(0, 10).map((x) => `• ${link(x.protocolo)} · pedido <code>${esc(x.pedido)}</code> · ${esc(x.nome)}`),
       ...(itens.length > 10 ? [`… e mais ${itens.length - 10}`] : [])]
    : [];
  return [
    `↩️ <b>Devoluções — relatório das ${hora}h</b>`,
    `Desde o último relatório: ${r.novas} nova(s) · ${r.chegaram} chegaram aqui`,
    ...bloco(`⚠️ <b>Aguardando liberação: ${r.liberar.length}</b>`, r.liberar),
    ...bloco(`📦 <b>Recebidas, a conferir: ${r.conferir.length}</b>`, r.conferir),
    ...bloco(`🚫 <b>Não chegaram: ${r.naoChegou.length}</b>`, r.naoChegou),
    r.caminho ? `🚚 A caminho: ${r.caminho}` : "",
    `<a href="${esc(config.publicUrl)}/painel">Abrir o painel</a>`,
  ].filter(Boolean).join("\n");
}

// ---------- Unidades do pedido no Tiny (v1.20.0) ----------
export interface Unidade { chave: string; sku: string | null; titulo: string | null; kit: string | null; custo: number | null; idProduto?: string | null }
const MAX_UNIDADES = 30;

/** Uma linha por unidade física do pedido, pelos itens do Tiny (kits abertos nos componentes). Lê o que a rotina de custo gravou. */
export function unidadesDoPedido(ocId: number): Unidade[] {
  const r = db.prepare("SELECT custo_tiny_json FROM conta_venda WHERE ocorrencia_id = ?").get(ocId) as { custo_tiny_json: string | null } | undefined;
  let itens: any[] = [];
  try { itens = r?.custo_tiny_json ? JSON.parse(r.custo_tiny_json) : []; } catch { return []; }
  const out: Unidade[] = [];
  const vistas = new Map<string, number>();
  const somar = (sku: string | null, titulo: string | null, kit: string | null, qtd: number, custo: number | null, idProduto: string | null = null) => {
    const n = Math.max(1, Math.min(MAX_UNIDADES, Math.round(qtd) || 1));
    for (let i = 0; i < n && out.length < MAX_UNIDADES; i++) {
      const base = (sku || titulo || "item").slice(0, 60);
      const k = (vistas.get(base) ?? 0) + 1;
      vistas.set(base, k);
      out.push({ chave: `${base}#${k}`, sku, titulo, kit, custo, idProduto });
    }
  };
  for (const it of Array.isArray(itens) ? itens : []) {
    const comps = Array.isArray(it?.componentes) ? it.componentes : [];
    if (comps.length) for (const c of comps) somar(c.sku ?? null, c.titulo ?? null, it.sku ?? it.titulo ?? null, Number(c.qtd) || 1, typeof c.unitario === "number" ? c.unitario : null, c.id ? String(c.id) : null);
    else somar(it?.sku ?? null, it?.titulo ?? null, null, Number(it?.qtd) || 1, typeof it?.unitario === "number" ? it.unitario : null, it?.id ? String(it.id) : null);
  }
  return out;
}

export function estadosDe(json: string | null): Record<string, EstadoUnidade> {
  try { const v = json ? JSON.parse(json) : {}; return v && typeof v === "object" ? v : {}; } catch { return {}; }
}

/** Custo, em centavos, das unidades que voltaram com defeito ou não voltaram. null se alguma delas está sem custo no Tiny. */
export function perdaPelasUnidades(unidades: Unidade[], estados: Record<string, string>): number | null {
  let total = 0;
  for (const u of unidades) {
    if (!UNIDADE_COM_PERDA.has(estados[u.chave] ?? "")) continue;
    if (u.custo == null) return null;
    total += Math.round(u.custo * 100);
  }
  return total;
}

// ---------- Devolução parcial (v1.29.0) ----------
/**
 * Sugestão de quais unidades voltam, pela devolução do ML: todas na devolução total (ou entrega que voltou);
 * na parcial, as N primeiras quando o pedido no Tiny é um produto só (sem kit) com a mesma quantidade do ML.
 * null quando não dá para saber.
 */
export function sugestaoDeItens(unidades: Unidade[], d: { origem?: string | null; ml_subtype?: string | null; qtd_ml?: number | null; qtd_ml_total?: number | null }):
  { estados: Record<string, EstadoUnidade>; texto: string } | null {
  if (!unidades.length) return null;
  const todas = (texto: string) => ({ estados: Object.fromEntries(unidades.map((u) => [u.chave, "devolvida" as EstadoUnidade])), texto });
  const qtd = d.qtd_ml ?? null;
  const total = d.qtd_ml_total ?? null;
  if (d.origem === "entrega") return todas("o pacote inteiro voltou");
  if (qtd != null && total != null && qtd > 0 && qtd < total) {
    const umProduto = unidades.every((u) => !u.kit && (u.sku ?? u.titulo) === (unidades[0].sku ?? unidades[0].titulo));
    if (!umProduto || unidades.length !== total) return null;
    return { estados: Object.fromEntries(unidades.map((u, i) => [u.chave, (i < qtd ? "devolvida" : "nao_devolvida") as EstadoUnidade])), texto: `o comprador devolve ${qtd} de ${total} un.` };
  }
  if (d.ml_subtype === "return_total" || (qtd != null && total != null && qtd > 0 && qtd >= total)) return todas("devolução total");
  return null;
}

/** Pré-marca os itens da devolução uma vez, quando ainda ninguém marcou e o ML diz quantos voltam. */
export function preMarcarItens(ocId: number): void {
  const d = db.prepare("SELECT id, origem, ml_subtype, qtd_ml, qtd_ml_total, itens_json, pre_marcado FROM devolucoes WHERE ocorrencia_id = ?").get(ocId) as any | undefined;
  if (!d || d.itens_json || d.pre_marcado) return;
  const s = sugestaoDeItens(unidadesDoPedido(ocId), d);
  if (!s) return;
  db.transaction(() => {
    db.prepare("UPDATE devolucoes SET itens_json = ?, pre_marcado = ? WHERE id = ? AND itens_json IS NULL").run(JSON.stringify(s.estados), s.texto, d.id);
    db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)")
      .run(ocId, `Itens da devolução pré-marcados pelo Mercado Livre (${s.texto}). Confira na Conferência.`, "Sistema");
  })();
}

export type EstoqueLancado = Record<string, { em: string; id: string; por: string }>;
export function estoqueDe(json: string | null): EstoqueLancado {
  try { const v = json ? JSON.parse(json) : {}; return v && typeof v === "object" ? v : {}; } catch { return {}; }
}

/** Unidades que voltaram em bom estado e ainda não tiveram a entrada no estoque do Tiny. Pedido de uma unidade só,
 *  sem marcação por unidade: vale a conferência do produto ("Voltou em bom estado"). */
export function unidadesParaEstoque(unidades: Unidade[], estados: Record<string, string>, conferencia: string | null, lancado: EstoqueLancado): Unidade[] {
  const algumaMarcada = unidades.some((u) => estados[u.chave] === "ok" || UNIDADE_COM_PERDA.has(estados[u.chave] ?? ""));
  const boas = algumaMarcada ? unidades.filter((u) => estados[u.chave] === "ok")
    : conferencia === "ok" ? unidades.filter((u) => estados[u.chave] !== "nao_devolvida") : [];
  return boas.filter((u) => !lancado[u.chave]);
}

// ---------- v1.33.0: análise de qualidade (defeito de funcionamento) ----------
export interface Qualidade {
  lote?: string | null;
  risco?: keyof typeof RISCOS_SEGURANCA | null;
  solucao?: keyof typeof SOLUCOES_CONSUMIDOR | null;
  analise?: string | null;
  fabricante?: keyof typeof TRATATIVAS_FABRICANTE | null;
  acaoCorretiva?: string | null;
}
const CAMPOS_QUALIDADE = ["lote", "risco", "solucao", "analise", "fabricante", "acaoCorretiva"] as const;

export function qualidadeDe(json: string | null | undefined): (Qualidade & { por?: string; em?: string }) | null {
  if (!json) return null;
  try { const v = JSON.parse(json); return v && typeof v === "object" ? v : null; } catch { return null; }
}

/** Junta o que mudou com o que já estava; devolve o JSON (ou null se ficou vazio) e as notas para o histórico. */
export function mesclarQualidade(antes: string | null | undefined, novo: Qualidade, autor: string): { json: string | null; notas: string[]; historico: string[] } {
  const atual: Record<string, unknown> = { ...(qualidadeDe(antes) ?? {}) };
  const notas: string[] = [];
  const historico: string[] = [];
  for (const k of CAMPOS_QUALIDADE) {
    if (novo[k] === undefined) continue;
    const v = typeof novo[k] === "string" ? (novo[k] as string).trim() || null : novo[k] ?? null;
    if ((atual[k] ?? null) === v) continue;
    if (v == null) delete atual[k]; else atual[k] = v;
    if (k === "risco") notas.push(v ? `Risco à segurança: ${RISCOS_SEGURANCA[v as keyof typeof RISCOS_SEGURANCA]}.` : "Risco à segurança removido.");
    else if (k === "solucao") notas.push(v ? `Solução ao consumidor: ${SOLUCOES_CONSUMIDOR[v as keyof typeof SOLUCOES_CONSUMIDOR]}.` : "Solução ao consumidor removida.");
    else if (k === "fabricante") notas.push(v ? `Tratativa com o fabricante: ${TRATATIVAS_FABRICANTE[v as keyof typeof TRATATIVAS_FABRICANTE]}.` : "Tratativa com o fabricante removida.");
    else if (k === "lote") notas.push(v ? `Modelo / lote: ${v}.` : "Modelo / lote removido.");
    else notas.push(k === "analise" ? "Análise do defeito atualizada." : "Ação corretiva atualizada.");
    // no histórico de qualidade vai o texto inteiro, para ver como a tratativa evoluiu
    if (k === "analise" || k === "acaoCorretiva")
      historico.push(`${k === "analise" ? "Observações e análise do defeito" : "Ação corretiva e verificação de eficácia"}: ${v ?? "(apagado)"}`);
    else historico.push(notas[notas.length - 1]);
  }
  if (!notas.length) return { json: antes ?? null, notas, historico };
  const preenchido = CAMPOS_QUALIDADE.some((k) => atual[k] != null);
  if (!preenchido) return { json: null, notas, historico };
  atual.por = autor;
  atual.em = new Date().toISOString().slice(0, 19).replace("T", " ");
  return { json: JSON.stringify(atual), notas, historico };
}

/** v1.34.0: grava no histórico de qualidade (nunca editado nem apagado pela anonimização). */
export function registrarHistoricoQualidade(ocId: number, textos: string[], autor: string | null): void {
  if (!textos.length) return;
  const p = db.prepare("SELECT protocolo FROM ocorrencias WHERE id = ?").get(ocId) as { protocolo: string } | undefined;
  if (!p) return;
  const ins = db.prepare("INSERT INTO qualidade_historico (ocorrencia_id, protocolo, texto, autor) VALUES (?,?,?,?)");
  for (const t of textos) ins.run(ocId, p.protocolo, t, autor);
}

export function historicoQualidade(ocId: number): { texto: string; autor: string | null; em: string }[] {
  return db.prepare("SELECT texto, autor, criado_em AS em FROM qualidade_historico WHERE ocorrencia_id = ? ORDER BY id").all(ocId) as any[];
}

/** v1.34.0: até quando o caso não pode ser excluído (análise de qualidade guardada pelo prazo do Inmetro). null = sem análise. */
export function qualidadeProtegidaAte(ocId: number): string | null {
  const r = db.prepare(
    `SELECT MAX(x) AS ultima FROM (
       SELECT MAX(criado_em) AS x FROM qualidade_historico WHERE ocorrencia_id = ?
       UNION ALL SELECT MAX(enviado_em) FROM qualidade_anexos WHERE ocorrencia_id = ?
       UNION ALL SELECT COALESCE(conferida_em, atualizado_em) FROM devolucoes WHERE ocorrencia_id = ? AND (conferencia = 'defeito_funcionamento' OR qualidade_json IS NOT NULL))`,
  ).get(ocId, ocId, ocId) as { ultima: string | null };
  if (!r.ultima) return null;
  const ate = db.prepare("SELECT datetime(?, ?) AS ate").get(r.ultima, `+${config.qualidadeRetencaoMeses} months`) as { ate: string };
  return ate.ate > (db.prepare("SELECT datetime('now') AS n").get() as { n: string }).n ? ate.ate : null;
}

/** v1.34.0: arquivos da tratativa com o fornecedor. */
export function anexosQualidade(ocId: number): { id: number; original: string; mime: string; tamanho: number; por: string | null; em: string }[] {
  return db.prepare("SELECT id, original, mime, tamanho, enviado_por AS por, enviado_em AS em FROM qualidade_anexos WHERE ocorrencia_id = ? AND removido_em IS NULL ORDER BY id").all(ocId) as any[];
}

/** v1.33.0: linhas do relatório de qualidade (produtos que voltaram com defeito de funcionamento ou com análise preenchida). */
export function relatorioQualidade(filtro: { desdeDias?: number } = {}): any[] {
  const linhas = db.prepare(
    `SELECT o.protocolo, o.pedido, o.criado_em, o.produto_json, d.recebida_em, d.conferencia, d.conferida_por, d.conferida_em,
            d.motivo_real, d.conferencia_obs, d.qualidade_json,
            (SELECT GROUP_CONCAT(a.original, ' | ') FROM qualidade_anexos a WHERE a.ocorrencia_id = o.id AND a.removido_em IS NULL) AS anexos
     FROM devolucoes d JOIN ocorrencias o ON o.id = d.ocorrencia_id
     WHERE d.conferencia = 'defeito_funcionamento' OR d.qualidade_json IS NOT NULL
        OR EXISTS (SELECT 1 FROM qualidade_anexos a WHERE a.ocorrencia_id = o.id)
     ORDER BY COALESCE(d.conferida_em, o.criado_em) DESC LIMIT 20000`,
  ).all() as any[];
  const limite = filtro.desdeDias != null ? new Date(Date.now() - filtro.desdeDias * 86400_000).toISOString().slice(0, 19).replace("T", " ") : null;
  return linhas.filter((r) => !limite || (r.conferencia === "defeito_funcionamento" && r.conferida_em && r.conferida_em >= limite)).map((r) => {
    const p = produtosDe(r.produto_json)[0];
    const q = qualidadeDe(r.qualidade_json) ?? {};
    return {
      protocolo: r.protocolo, pedido: r.pedido, abertaEm: r.criado_em, recebidaEm: r.recebida_em,
      produto: p?.titulo ?? null, sku: p?.sku ?? null,
      conferenciaChave: r.conferencia,
      conferencia: r.conferencia ? CONFERENCIAS[r.conferencia as Conferencia] ?? r.conferencia : null,
      conferidaPor: r.conferida_por, conferidaEm: r.conferida_em, motivoReal: r.motivo_real, observacoes: r.conferencia_obs,
      lote: q.lote ?? null, risco: q.risco ? RISCOS_SEGURANCA[q.risco] : null,
      solucao: q.solucao ? SOLUCOES_CONSUMIDOR[q.solucao] : null, analise: q.analise ?? null,
      fabricante: q.fabricante ? TRATATIVAS_FABRICANTE[q.fabricante] : null, acaoCorretiva: q.acaoCorretiva ?? null,
      atualizadaPor: q.por ?? null, atualizadaEm: q.em ?? null, anexos: r.anexos ?? null,
    };
  });
}

// ---------- Apresentação ----------
export function devolucaoDa(ocId: number): any | null {
  preMarcarItens(ocId);
  const d = db.prepare("SELECT * FROM devolucoes WHERE ocorrencia_id = ?").get(ocId) as any | undefined;
  if (!d) return null;
  const unidades = unidadesDoPedido(ocId);
  const est = estadosDe(d.itens_json);
  const lancado = estoqueDe(d.estoque_json);
  const oc = db.prepare("SELECT pedido FROM ocorrencias WHERE id = ?").get(ocId) as { pedido: string } | undefined;
  let acoes: string[] = [];
  try { acoes = JSON.parse(d.acoes_json ?? "[]"); } catch { /* ignora */ }
  const parts = [d.frete_centavos, d.perda_centavos, d.outros_centavos].map((x: number | null) => x ?? 0);
  const total = parts.reduce((a: number, b: number) => a + b, 0) - (d.recuperado_centavos ?? 0);
  const temCusto = [d.frete_centavos, d.perda_centavos, d.outros_centavos, d.recuperado_centavos].some((x) => x != null);
  return {
    status: d.status,
    statusRotulo: STATUS_DEVOLUCAO[d.status as StatusDevolucao] ?? d.status,
    tipo: d.ml_subtype === "return_total" ? "Total" : d.ml_subtype === "return_partial" ? "Parcial" : d.ml_subtype === "low_cost" ? "Baixo valor" : null,
    mlStatus: d.ml_status,
    dinheiro: d.dinheiro,
    envio: { id: d.envio_id, status: d.envio_status, rastreio: d.rastreio, previsaoEm: d.previsao_em },
    datas: { aberta: d.aberta_em, enviada: d.enviada_em, recebida: d.recebida_em, fechada: d.fechada_em, reembolso: d.reembolso_em },
    motivoReal: d.motivo_real,
    conferencia: d.conferencia,
    conferenciaRotulo: d.conferencia ? CONFERENCIAS[d.conferencia as Conferencia] ?? d.conferencia : null,
    conferenciaObs: d.conferencia_obs,
    conferidaPor: d.conferida_por,
    conferidaEm: d.conferida_em,
    qualidade: qualidadeDe(d.qualidade_json),
    qualidadeAnexos: anexosQualidade(ocId),
    qualidadeHistorico: historicoQualidade(ocId),
    qualidadeGuardadaAte: qualidadeProtegidaAte(ocId),
    unidades: unidades.map((u) => ({ ...u, estado: est[u.chave] ?? null, estoqueEm: lancado[u.chave]?.em ?? null })),
    // v1.29.0: itens pré-marcados pelo ML e entrada no estoque do Tiny
    preMarcado: d.pre_marcado ?? null,
    qtdMl: d.qtd_ml ?? null, qtdMlTotal: d.qtd_ml_total ?? null,
    paraEstoque: unidadesParaEstoque(unidades, est, d.conferencia, lancado).length,
    estoqueLancado: Object.keys(lancado).length,
    // v1.30.0: nota fiscal de entrada criada no Tiny
    notaEntrada: (() => { try { const v = d.nf_entrada_json ? JSON.parse(d.nf_entrada_json) : null; return v ? { numero: v.numero ?? v.id, em: v.em, por: v.por, qtd: v.qtd } : null; } catch { return null; } })(),
    custos: {
      frete: reais(d.frete_centavos), freteOrigem: d.frete_origem, freteMl: reais(d.frete_ml_centavos ?? null),
      perda: reais(d.perda_centavos), perdaOrigem: d.perda_origem, outros: reais(d.outros_centavos),
      reembolso: reais(d.reembolso_centavos), reembolsoOrigem: d.reembolso_origem,
      recuperado: reais(d.recuperado_centavos),
      total: temCusto ? total / 100 : null,
    },
    contestacao: {
      status: d.contestacao_status, motivo: d.contestacao_motivo, mensagem: d.contestacao_mensagem,
      em: d.contestacao_em, por: d.contestacao_por,
    },
    acoes,
    podeLiberar: acoes.includes("allow_return_label"),
    podeContestar: acoes.includes("return_review_fail") && !d.contestacao_status,
    linkMl: oc ? `https://www.mercadolivre.com.br/vendas/${encodeURIComponent(oc.pedido)}/detalhe` : null,
  };
}

// ---------- Conferência e custos (feitos pela equipe) ----------
export interface EdicaoDevolucao {
  conferencia?: Conferencia | null;
  conferenciaObs?: string | null;
  motivoReal?: string | null;
  /** v1.33.0: análise de qualidade do defeito de funcionamento; só os campos enviados mudam */
  qualidade?: Qualidade;
  frete?: number | null;
  perda?: number | null;
  outros?: number | null;
  reembolso?: number | null;
  recuperado?: number | null;
  contestacaoResultado?: "ganha" | "perdida" | null;
  /** v1.20.0: estado de cada unidade, pela chave de unidadesDoPedido; null limpa */
  unidades?: Record<string, EstadoUnidade | null>;
}

export function atualizarDevolucao(ocId: number, e: EdicaoDevolucao, autor: string): any {
  const d = db.prepare("SELECT * FROM devolucoes WHERE ocorrencia_id = ?").get(ocId) as any | undefined;
  if (!d) throw new MlErro(404, "Esta ocorrência não tem devolução.");
  const sets: string[] = [];
  const args: unknown[] = [];
  const notas: string[] = [];
  const cent = (v: number | null) => (v == null ? null : Math.round(v * 100));
  const mudou = (k: keyof EdicaoDevolucao) => e[k] !== undefined;

  const histQ: string[] = [];
  let conferencia = d.conferencia as string | null;
  if (mudou("conferencia") && (e.conferencia ?? null) !== (d.conferencia ?? null)) {
    if (e.conferencia === "defeito_funcionamento" || d.conferencia === "defeito_funcionamento")
      histQ.push(e.conferencia ? `Como o produto voltou: ${CONFERENCIAS[e.conferencia as Conferencia]}.` : "Conferência removida.");
    conferencia = e.conferencia ?? null;
    sets.push("conferencia = ?", "conferida_por = ?", "conferida_em = ?");
    args.push(conferencia, conferencia ? autor : null, conferencia ? new Date().toISOString().slice(0, 19).replace("T", " ") : null);
    notas.push(conferencia ? `Conferência: ${CONFERENCIAS[conferencia as Conferencia]}.` : "Conferência removida.");
  }
  if (mudou("conferenciaObs")) { sets.push("conferencia_obs = ?"); args.push(e.conferenciaObs?.trim() || null); }
  if (mudou("motivoReal") && (e.motivoReal?.trim() || null) !== (d.motivo_real ?? null)) { sets.push("motivo_real = ?"); args.push(e.motivoReal?.trim() || null); notas.push(e.motivoReal?.trim() ? `Motivo real da devolução: ${e.motivoReal.trim()}.` : "Motivo real removido."); }
  if (mudou("qualidade")) {
    const q = mesclarQualidade(d.qualidade_json, e.qualidade ?? {}, autor);
    if (q.notas.length) { sets.push("qualidade_json = ?"); args.push(q.json); notas.push(...q.notas); histQ.push(...q.historico); }
  }
  if (mudou("frete")) { sets.push("frete_centavos = ?", "frete_origem = ?"); args.push(cent(e.frete ?? null), e.frete == null ? null : "manual"); }
  // O valor digitado vale mais que o calculado pelas unidades; salvar o mesmo valor de antes não muda a origem
  if (mudou("perda") && cent(e.perda ?? null) !== d.perda_centavos) {
    sets.push("perda_centavos = ?", "perda_origem = ?"); args.push(cent(e.perda ?? null), e.perda == null ? null : "manual");
  }
  if (mudou("unidades")) {
    const unidades = unidadesDoPedido(ocId);
    const validas = new Set(unidades.map((u) => u.chave));
    const est: Record<string, EstadoUnidade> = {};
    for (const [k, v] of Object.entries(e.unidades ?? {})) if (validas.has(k) && v && v in ESTADOS_UNIDADE) est[k] = v;
    sets.push("itens_json = ?"); args.push(Object.keys(est).length ? JSON.stringify(est) : null);
    const antes = estadosDe(d.itens_json);
    const mudaram = unidades.filter((u) => (antes[u.chave] ?? null) !== (est[u.chave] ?? null));
    if (mudaram.length)
      notas.push("Conferência por unidade: " + mudaram.map((u) => `${u.sku || u.titulo || "item"}: ${est[u.chave] ? ESTADOS_UNIDADE[est[u.chave]].toLowerCase() : "sem marcação"}`).join("; ") + ".");
    if (d.perda_origem !== "manual" && !mudou("perda")) {
      // Só calcula depois de conferir alguma unidade (escolher os itens da devolução não é conferir)
      const conferida = Object.values(est).some((v) => v === "ok" || UNIDADE_COM_PERDA.has(v));
      const perda = conferida ? perdaPelasUnidades(unidades, est) : null;
      if (perda !== d.perda_centavos) { sets.push("perda_centavos = ?", "perda_origem = ?"); args.push(perda, perda == null ? null : "unidades"); }
    }
  }
  if (mudou("outros")) { sets.push("outros_centavos = ?"); args.push(cent(e.outros ?? null)); }
  if (mudou("reembolso")) { sets.push("reembolso_centavos = ?", "reembolso_origem = ?"); args.push(cent(e.reembolso ?? null), e.reembolso == null ? null : "manual"); }
  if (mudou("recuperado")) { sets.push("recuperado_centavos = ?"); args.push(cent(e.recuperado ?? null)); }
  if (["frete", "perda", "outros", "reembolso", "recuperado"].some((k) => mudou(k as keyof EdicaoDevolucao))) notas.push("Custos da devolução atualizados.");

  let contestacao = d.contestacao_status as string | null;
  if (mudou("contestacaoResultado")) {
    if (!d.contestacao_status) throw new MlErro(409, "Ainda não há contestação enviada nesta devolução.");
    contestacao = e.contestacaoResultado ?? "enviada";
    sets.push("contestacao_status = ?");
    args.push(contestacao);
    notas.push(`Contestação: ${contestacao === "ganha" ? "ganha" : contestacao === "perdida" ? "perdida" : "em andamento"}.`);
  }
  if (!sets.length) return devolucaoDa(ocId);

  const acoes: string[] = (() => { try { return JSON.parse(d.acoes_json ?? "[]"); } catch { return []; } })();
  const calc = calcularStatus({ mlStatus: d.ml_status, envioStatus: d.envio_status, acoes, conferencia, contestacao });
  // v1.23.0: pacote já bipado na MCS não volta para "a caminho" só porque o ML ainda não marcou a entrega
  const PRE: StatusDevolucao[] = ["aguardando_liberacao", "liberada", "em_transito", "nao_entregue"];
  const status: StatusDevolucao = ["recebida", "conferida"].includes(d.status) && PRE.includes(calc) ? (conferencia ? "conferida" : "recebida") : calc;
  sets.push("status = ?", "atualizado_em = datetime('now')");
  args.push(status, d.id);
  db.transaction(() => {
    db.prepare(`UPDATE devolucoes SET ${sets.join(", ")} WHERE id = ?`).run(...args);
    for (const t of notas) db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)").run(ocId, t, autor);
    // motivo real entra no histórico de qualidade quando o caso é de defeito de funcionamento
    if (conferencia === "defeito_funcionamento" && mudou("motivoReal") && (e.motivoReal?.trim() || null) !== (d.motivo_real ?? null))
      histQ.unshift(`Motivo real da devolução: ${e.motivoReal?.trim() || "(apagado)"}`);
    registrarHistoricoQualidade(ocId, histQ, autor);
    db.prepare("UPDATE ocorrencias SET atualizado_em = datetime('now') WHERE id = ?").run(ocId);
  })();
  return devolucaoDa(ocId);
}

// ---------- Contestação (produto voltou com problema) ----------
/** Motivos de "falha na devolução" do ML (SRF2..SRF7). */
export const MOTIVOS_CONTESTACAO = [
  { id: "SRF2", nome: "O produto chegou danificado", exigeFoto: true, conferencia: "danificado" },
  { id: "SRF3", nome: "A devolução veio incompleta", exigeFoto: false, conferencia: "incompleto" },
  { id: "SRF4", nome: "O produto devolvido é diferente do enviado", exigeFoto: true, conferencia: "diferente" },
  { id: "SRF5", nome: "A embalagem veio sem o produto", exigeFoto: false, conferencia: "sem_produto" },
  { id: "SRF6", nome: "Outra falha no produto", exigeFoto: false, conferencia: "outro" },
  { id: "SRF7", nome: "A devolução não chegou", exigeFoto: false, conferencia: null },
] as const;

export interface FotoEvidencia { buffer: Buffer; mimetype: string; originalname: string }

export async function contestarDevolucao(
  oc: { id: number; protocolo: string; ml_claim_id: string },
  motivo: string, mensagem: string, fotos: FotoEvidencia[], autor: string,
): Promise<void> {
  const d = db.prepare("SELECT * FROM devolucoes WHERE ocorrencia_id = ?").get(oc.id) as any | undefined;
  if (!d) throw new MlErro(404, "Esta ocorrência não tem devolução.");
  if (d.contestacao_status) throw new MlErro(409, "Esta devolução já tem contestação enviada.");
  const m = MOTIVOS_CONTESTACAO.find((x) => x.id === motivo);
  if (!m) throw new MlErro(400, "Escolha o motivo da contestação.");
  if (m.exigeFoto && !fotos.length) throw new MlErro(400, "Este motivo exige pelo menos uma foto como prova.");
  const claimId = encodeURIComponent(oc.ml_claim_id);

  // O ML só aceita se a ação estiver liberada agora para o vendedor
  const claim = await ml(`/post-purchase/v1/claims/${claimId}`);
  const vendedor = (claim.players ?? []).find((p: any) => p.role === "respondent")?.user_id;
  if (!acoesDoVendedor(claim, String(vendedor)).includes("return_review_fail"))
    throw new MlErro(409, "O Mercado Livre não está aceitando contestação desta devolução agora (a conferência dele ainda não terminou ou o prazo acabou).");

  const arquivos: string[] = [];
  for (const f of fotos) {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(f.buffer)], { type: f.mimetype }), f.originalname);
    const r = await ml(`/post-purchase/v1/claims/${claimId}/returns/attachments`, { metodo: "POST", form });
    const nome = r?.file_name ?? r?.filename ?? r?.name ?? (Array.isArray(r) ? r[0]?.file_name : null);
    if (!nome) throw new MlErro(502, "O Mercado Livre não aceitou uma das fotos. Tente com imagens JPG ou PNG menores.");
    arquivos.push(String(nome));
  }
  const item: Record<string, unknown> = { reason: m.id, message: mensagem.trim() };
  if (arquivos.length) item.attachments = arquivos;
  await ml(`/post-purchase/v1/claims/${claimId}/actions/return-review-fail`, { metodo: "POST", corpo: [item] });

  db.transaction(() => {
    db.prepare(
      `UPDATE devolucoes SET contestacao_status = 'enviada', contestacao_motivo = ?, contestacao_mensagem = ?, contestacao_em = datetime('now'),
         contestacao_por = ?, status = 'em_contestacao', atualizado_em = datetime('now') WHERE id = ?`,
    ).run(m.nome, mensagem.trim(), autor, d.id);
    db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)")
      .run(oc.id, `Contestação enviada ao Mercado Livre: ${m.nome}${arquivos.length ? ` (${arquivos.length} foto${arquivos.length > 1 ? "s" : ""})` : ""}.`, autor);
    db.prepare("UPDATE ocorrencias SET atualizado_em = datetime('now') WHERE id = ?").run(oc.id);
  })();
}

// ---------- Lista da aba Devoluções ----------
export function listarDevolucoes(filtro: { status?: string; desfecho?: string; q?: string; pagina: number; porPagina: number; filaDe?: number | null; vista?: string; conferir?: number[] | null }) {
  const where: string[] = [];
  const args: (string | number)[] = [];
  // v1.22.0: como a lista de ocorrências, "Para tratar" (padrão) ou "Acompanhando no ML"; a busca acha tudo
  // v1.30.8: cartão "Conferir conta": os casos cuja conta pede conferência, em qualquer vista
  const usaVista = !(filtro.q ?? "").trim() && filtro.filaDe == null && filtro.vista !== "todas" && !filtro.conferir;
  if (filtro.conferir) where.push(filtro.conferir.length ? `o.id IN (${filtro.conferir.map(() => "?").join(",")})` : "0"), args.push(...filtro.conferir);
  const PT = paraTratarSql("o.");
  if (usaVista) where.push(filtro.vista === "acompanhando" ? `NOT ${PT}` : PT);
  if (filtro.status && filtro.status in STATUS_DEVOLUCAO) { where.push("d.status = ?"); args.push(filtro.status); }
  // v1.28.1: cartões do topo por desfecho do caso ("nenhum" = ainda sem desfecho)
  if (filtro.desfecho === "nenhum") where.push("o.desfecho IS NULL");
  else if (filtro.desfecho && Object.hasOwn(DESFECHOS, filtro.desfecho)) { where.push("o.desfecho = ?"); args.push(filtro.desfecho); }
  const q = (filtro.q ?? "").trim().slice(0, 80);
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (c) => "\\" + c)}%`;
    // v1.17.0: também pelos códigos do ML da etiqueta (envio da devolução, devolução, reclamação, envio de ida)
    where.push(`(o.protocolo LIKE ? ESCAPE '\\' OR o.pedido LIKE ? ESCAPE '\\' OR o.nome LIKE ? ESCAPE '\\' OR COALESCE(d.rastreio, d.codigo_volta) LIKE ? ESCAPE '\\'
      OR o.produto_json LIKE ? ESCAPE '\\' OR d.envio_id = ? OR d.return_id = ? OR o.ml_claim_id = ?
      OR o.id IN (SELECT ocorrencia_id FROM conta_venda WHERE envio_ida_id = ? OR carrinho = ?))`);
    args.push(like, like, like, like, like, q, q, q, q, q); // v1.35.0: também pelo nome ou SKU do produto
  } else if (filtro.filaDe != null) {
    // v1.11.0: perfil Atendimento vê só a própria fila (as outras pela busca)
    where.push("o.responsavel_id = ?"); args.push(filtro.filaDe);
  }
  const cond = where.length ? "WHERE " + where.join(" AND ") : "";
  const total = (db.prepare(`SELECT COUNT(*) n FROM devolucoes d JOIN ocorrencias o ON o.id = d.ocorrencia_id ${cond}`).get(...args) as { n: number }).n;
  const itens = (db.prepare(
    `SELECT o.protocolo, o.pedido, o.nome, o.prazo_em, o.produto_json, d.status, d.ml_subtype, COALESCE(d.rastreio, d.codigo_volta) AS rastreio, d.envio_status, d.recebida_em, d.aberta_em,
            d.conferencia, d.contestacao_status, d.dinheiro,
            COALESCE(d.frete_centavos,0) + COALESCE(d.perda_centavos,0) + COALESCE(d.outros_centavos,0) - COALESCE(d.recuperado_centavos,0) AS custo_centavos,
            (d.frete_centavos IS NOT NULL OR d.perda_centavos IS NOT NULL OR d.outros_centavos IS NOT NULL) AS tem_custo,
            (SELECT u.nome FROM usuarios u WHERE u.id = o.responsavel_id) AS responsavel
     FROM devolucoes d JOIN ocorrencias o ON o.id = d.ocorrencia_id ${cond}
     ORDER BY CASE d.status WHEN 'aguardando_liberacao' THEN 0 WHEN 'recebida' THEN 1 WHEN 'nao_entregue' THEN 2 WHEN 'em_contestacao' THEN 3
                            WHEN 'em_transito' THEN 4 WHEN 'liberada' THEN 5 WHEN 'conferida' THEN 6 ELSE 7 END, d.atualizado_em DESC
     LIMIT ? OFFSET ?`,
  ).all(...args, filtro.porPagina, (filtro.pagina - 1) * filtro.porPagina) as any[]).map((r) => {
    const { produto_json, custo_centavos, tem_custo, ...resto } = r;
    const p = produtosDe(produto_json)[0];
    return { ...resto, tipo: r.ml_subtype === "return_total" ? "Total" : r.ml_subtype === "return_partial" ? "Parcial" : null,
      custo: tem_custo ? custo_centavos / 100 : null, produto: p ? { foto: p.foto, titulo: p.titulo } : null };
  });
  const contagem: Record<string, number> = Object.fromEntries(Object.keys(STATUS_DEVOLUCAO).map((k) => [k, 0]));
  // Contadores: a fila do Atendimento, ou só "Para tratar" (v1.22.0)
  const fila = filtro.filaDe != null ? "WHERE o.responsavel_id = ?" : `WHERE ${PT}`;
  for (const r of db.prepare(`SELECT d.status, COUNT(*) n FROM devolucoes d JOIN ocorrencias o ON o.id = d.ocorrencia_id ${fila} GROUP BY d.status`).all(...(filtro.filaDe != null ? [filtro.filaDe] : [])) as { status: string; n: number }[]) contagem[r.status] = r.n;
  const porDesfecho: Record<string, number> = { nenhum: 0 };
  for (const r of db.prepare(`SELECT COALESCE(o.desfecho, 'nenhum') d, COUNT(*) n FROM devolucoes d JOIN ocorrencias o ON o.id = d.ocorrencia_id ${fila} GROUP BY 1`).all(...(filtro.filaDe != null ? [filtro.filaDe] : [])) as { d: string; n: number }[]) porDesfecho[r.d] = r.n;
  const ABERTA = "d.status NOT IN ('encerrada','cancelada')";
  const conta = (sql: string) => (db.prepare(`SELECT COUNT(*) n FROM devolucoes d JOIN ocorrencias o ON o.id = d.ocorrencia_id WHERE ${ABERTA} AND ${sql}`).get() as { n: number }).n;
  const paraTratar = filtro.filaDe != null ? 0 : conta(PT);
  const acompanhando = filtro.filaDe != null ? 0 : conta(`NOT ${PT}`);
  return { itens, total, pagina: filtro.pagina, porPagina: filtro.porPagina, contagem, porDesfecho, paraTratar, acompanhando, status: STATUS_DEVOLUCAO, desfechos: DESFECHOS };
}
