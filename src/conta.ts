import { config } from "./config.js";
import { db } from "./db.js";
import { MlErro, ml } from "./ml-api.js";
import { estadosDe, unidadesDoPedido } from "./devolucoes.js";

/** Conta da venda (v1.9.0): o que o Mercado Livre cobrou, reteve e devolveu em cada pedido com reclamação,
 *  no formato do quadro "Recebimento" do próprio ML, mais faturamento, pendência com o ML e reputação. */

export const PENDENCIAS_ML = {
  nenhuma: "Sem pendência",
  aguardando: "Aguardando retorno do Mercado Livre",
  creditou: "Mercado Livre creditou",
  negou: "Mercado Livre negou",
} as const;
export type PendenciaMl = keyof typeof PENDENCIAS_ML;

const cent = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) : null);
const reais = (c: number | null | undefined) => (c == null ? null : c / 100);
const sqlData = (v: unknown): string | null => {
  if (typeof v !== "string" || !v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 19).replace("T", " ");
};

// ---------- Leitura do pedido e dos envios (funções puras, testadas) ----------
export interface ResumoPedido {
  preco: number | null;        // centavos, soma de unit_price × quantidade
  tarifa: number | null;       // centavos, soma de sale_fee × quantidade
  reembolso: number | null;    // centavos devolvidos ao comprador (pagamentos)
  liquido: number | null;      // centavos: net_received_amount (quando o ML informa)
  pagamentoStatus: string | null;
  liberado: boolean | null;
  liberacaoEm: string | null;
  envioIdaId: string | null;
  pagamentoIds: string[];
  carrinho: string | null;      // v1.26.1: pack_id (a tela do ML mostra este número quando a compra é de carrinho)
  pedidoStatus: string | null;  // "cancelled" quando o ML cancela a venda (aí a tarifa de venda é cancelada também)
  canceladoEm: string | null;
}

export function resumirPedido(pedido: any): ResumoPedido {
  const itens: any[] = Array.isArray(pedido?.order_items) ? pedido.order_items : [];
  let preco = 0, tarifa = 0, temPreco = false, temTarifa = false;
  for (const it of itens) {
    const q = typeof it?.quantity === "number" ? it.quantity : 1;
    if (typeof it?.unit_price === "number") { preco += it.unit_price * q; temPreco = true; }
    if (typeof it?.sale_fee === "number") { tarifa += it.sale_fee * q; temTarifa = true; }
  }
  const pags: any[] = Array.isArray(pedido?.payments) ? pedido.payments : [];
  let reembolso = 0, temReembolso = false, liquido: number | null = null;
  for (const p of pags) {
    const r = p?.transaction_amount_refunded ?? p?.amount_refunded;
    if (typeof r === "number") { reembolso += r; temReembolso = true; }
    if (typeof p?.net_received_amount === "number") liquido = (liquido ?? 0) + p.net_received_amount;
  }
  const principal = pags.find((p) => p?.status) ?? null;
  return {
    preco: temPreco ? Math.round(preco * 100) : cent(pedido?.total_amount),
    tarifa: temTarifa ? Math.round(tarifa * 100) : null,
    reembolso: temReembolso ? Math.round(reembolso * 100) : null,
    liquido: liquido == null ? null : Math.round(liquido * 100),
    pagamentoStatus: principal?.status ?? null,
    liberado: principal?.released == null ? null : principal.released === "yes" || principal.released === true,
    liberacaoEm: sqlData(principal?.money_release_date),
    envioIdaId: pedido?.shipping?.id != null ? String(pedido.shipping.id) : null,
    pagamentoIds: pags.map((p) => (p?.id != null ? String(p.id) : null)).filter(Boolean) as string[],
    carrinho: pedido?.pack_id != null && String(pedido.pack_id) !== String(pedido?.id ?? "") ? String(pedido.pack_id) : null,
    pedidoStatus: typeof pedido?.status === "string" ? pedido.status : null,
    canceladoEm: sqlData(pedido?.cancel_detail?.date),
  };
}

/** Pagamento detalhado (/collections/{id}) complementa o que veio no pedido: líquido, liberação e estornos. */
export function aplicarPagamento(r: ResumoPedido, pagamento: any): ResumoPedido {
  if (!pagamento || typeof pagamento !== "object") return r;
  const out = { ...r };
  if (typeof pagamento.net_received_amount === "number") out.liquido = Math.round(pagamento.net_received_amount * 100);
  // Estornos só crescem: fica o maior valor entre o pedido e o pagamento detalhado
  const reemb = pagamento.transaction_amount_refunded ?? pagamento.amount_refunded;
  if (typeof reemb === "number") out.reembolso = Math.max(out.reembolso ?? 0, Math.round(reemb * 100));
  if (pagamento.status) out.pagamentoStatus = String(pagamento.status);
  if (pagamento.released != null) out.liberado = pagamento.released === "yes" || pagamento.released === true;
  if (pagamento.money_release_date) out.liberacaoEm = sqlData(pagamento.money_release_date) ?? out.liberacaoEm;
  return out;
}

/** v1.21.4: estornos que o ML fez ao vendedor, lidos do pagamento no Mercado Pago (charges_details): tarifa de venda e
 *  envio, em centavos. Cada cobrança traz amounts.original e amounts.refunded; só contam as pagas pelo vendedor. */
export function estornosDoPagamento(pagamento: any): { tarifa: number | null; envio: number | null; cobrancas: number } {
  const cd: any[] = Array.isArray(pagamento?.charges_details) ? pagamento.charges_details : [];
  let tarifa: number | null = null, envio: number | null = null, cobrancas = 0;
  for (const ch of cd) {
    const de = String(ch?.accounts?.from ?? "collector").toLowerCase();
    if (de && de !== "collector") continue;
    const nome = `${ch?.name ?? ""} ${ch?.type ?? ""}`.toLowerCase();
    // v1.22.3: juros do parcelamento (financing_fee, repassado pelo comprador em financing_transfer) e cupom não fazem
    // parte da tarifa de venda; contar o estorno deles inflava a "tarifa cancelada" (ex.: MCS-20261125-9TZT34).
    if (String(ch?.name ?? "").toLowerCase() === "financing_fee" || /coupon|cupom/.test(nome)) continue;
    const ref = typeof ch?.amounts?.refunded === "number" ? Math.round(ch.amounts.refunded * 100) : 0;
    if (/ship|envio|frete/.test(nome)) { envio = (envio ?? 0) + ref; cobrancas++; }
    else if (/fee|tarifa|comis/.test(nome)) { tarifa = (tarifa ?? 0) + ref; cobrancas++; }
  }
  return { tarifa, envio, cobrancas };
}

/** Pagamento no Mercado Pago (a API de pagamentos do ML responde 404; o token do ML vale no Mercado Pago). */
export const pagamentoMp = (id: string) => ml(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(id)}`);

// ---------- v1.26.0: conta montada só com o que o ML informa ----------
/** Cobrança do pagamento no Mercado Pago (charges_details), em centavos. */
export interface CobrancaMp { nome: string; tipo: string; de: string; valor: number; estornado: number }
/** Resumo do pagamento no Mercado Pago, em centavos, guardado na conta da venda. */
export interface PagamentoMp {
  id: string; status: string | null; valor: number | null; freteComprador: number; reembolsado: number;
  /** v1.26.2: "bpp_covered" = o ML pagou o reembolso ao comprador (Compra Garantida); a MCS não perde o valor */
  statusDetail?: string | null;
  liberado: boolean | null; liberacao: string | null; cobrancas: CobrancaMp[];
}

export function resumoPagamentoMp(p: any): PagamentoMp | null {
  if (!p || typeof p !== "object" || p.id == null) return null;
  const c = (v: unknown) => cent(v) ?? 0;
  const cd: any[] = Array.isArray(p.charges_details) ? p.charges_details : [];
  return {
    id: String(p.id), status: p.status ?? null, statusDetail: p.status_detail ?? null, valor: cent(p.transaction_amount),
    freteComprador: c(p.shipping_amount ?? p.shipping_cost), reembolsado: c(p.transaction_amount_refunded),
    liberado: p.money_release_status ? p.money_release_status === "released" : null, liberacao: sqlData(p.money_release_date),
    cobrancas: cd.map((x) => ({
      nome: String(x?.name ?? ""), tipo: String(x?.type ?? ""), de: String(x?.accounts?.from ?? "collector").toLowerCase(),
      valor: c(x?.amounts?.original), estornado: c(x?.amounts?.refunded),
    })),
  };
}

type Tipo = "tarifa" | "envio" | "etiqueta" | "outro";

/** Tipo de uma cobrança do pagamento. Juros do parcelamento (financing_fee, pago pelo comprador no acréscimo e repassado
 *  em financing_transfer) e cupom não entram; cobrança que não é do vendedor também não. */
function tipoCobranca(ch: CobrancaMp): Tipo | null {
  if (ch.de && ch.de !== "collector") return null;
  const nome = ch.nome.toLowerCase(), t = `${nome} ${ch.tipo}`.toLowerCase();
  if (/^financing_(fee|transfer)$/.test(nome) || /coupon|cupom/.test(t)) return null;
  if (/ship|envio|frete/.test(t)) return "envio";
  if (/fee|tarifa|comis/.test(t)) return "tarifa";
  return "outro";
}

/** Tipo de um lançamento do faturamento (cobrança ou cancelamento dela). A taxa de parcelamento é o mesmo juro acima. */
function tipoLancamento(l: { subtipo: string | null; descricao: string; categoria: string; mercado?: string | null }): Tipo | null {
  const sub = String(l.subtipo ?? "").toUpperCase(), d = l.descricao || "";
  if (/FONPN/.test(sub) || /parcelamento/i.test(d)) return null;
  if (l.categoria === "etiqueta_devolucao" || /devolu|return/i.test(d) && /envio|frete|etiqueta|shipping/i.test(d)) return "etiqueta";
  if (l.mercado === "SHIPPING" || /envio|frete|shipping/i.test(d)) return "envio";
  if (/^[CB]VV/.test(sub) || /custo por vender|custo por cobrar|taxa de recebimento|tarifa de venda|comiss/i.test(d)) return "tarifa";
  return "outro";
}

export interface LinhaFat { detail_id: string; tipo: string; subtipo: string | null; descricao: string; valor_centavos: number; categoria: string; debitado: number | null; mercado?: string | null; anula_id?: string | null }

export interface ContaMl {
  preco: number; tarifa: number; envio: number; etiqueta: number | null; outrasCobrancas: number;
  produtoDevolvido: number; freteCompradorDevolvido: number; tarifaCancelada: number; envioCancelado: number;
  cancelamentos: number; total: number; outrosCreditos: number; reembolsoCoberto: number; tarifaRecobrada: number;
  /** v1.30.8: lançamentos do faturamento que a Central não sabe classificar (entram em "outras cobranças" ou "outros créditos") */
  naoReconhecidos: string[];
  liberado: boolean | null; liberacao: string | null; status: string | null;
}

/** A conta do "Recebimento" do ML, só com dados do ML: as cobranças do pagamento (com o que foi estornado de cada uma)
 *  mais o que o faturamento cobrou ou cancelou à parte. Uma cobrança do faturamento que já está no pagamento (mesmo tipo e
 *  valor, ou marcada como descontada do pagamento) não conta de novo, e o cancelamento dela também não (o estorno no
 *  pagamento já mostra). Crédito do faturamento sem cobrança correspondente vai para "outros créditos". Centavos. */
export function contaPeloMl(pags: PagamentoMp[], lanc: LinhaFat[]): ContaMl {
  let reembolsoCoberto = 0;
  let preco = 0, tarifa = 0, envioPag = 0, tarifaEst = 0, envioEst = 0, freteComp = 0, reemb = 0, outras = 0, outrasEst = 0;
  const naPag: { tipo: Tipo; valor: number; usado: boolean }[] = [];
  for (const p of pags) {
    // v1.26.2: reembolso coberto pelo ML (status_detail "bpp_covered"): o comprador recebe do ML, não sai da venda
    // (ex.: venda 2000015779280939, produto descartado no Full: total 100,22 no ML)
    const coberto = /covered/i.test(String(p.statusDetail ?? ""));
    if (coberto) reembolsoCoberto += p.reembolsado;
    preco += p.valor ?? 0; freteComp += p.freteComprador; reemb += coberto ? 0 : p.reembolsado;
    for (const ch of p.cobrancas) {
      const k = tipoCobranca(ch);
      if (!k) continue;
      // v1.30.7: no reembolso coberto pelo ML, o estorno das cobranças faz parte do reembolso que o ML pagou ao comprador:
      // não volta para a MCS (ex.: venda 2000019302236556: tarifa 6,97 "estornada" no pagamento e total 23,63 no ML)
      const est = coberto ? 0 : ch.estornado;
      if (k === "envio") { envioPag += ch.valor; envioEst += est; }
      else if (k === "tarifa") { tarifa += ch.valor; tarifaEst += est; }
      else { outras += ch.valor; outrasEst += est; }
      naPag.push({ tipo: k, valor: ch.valor, usado: false });
    }
  }
  // O frete pago pelo comprador entra na cobrança de envio do pagamento; a parte da MCS é o resto. Quando o reembolso passa
  // do preço, o ML devolveu esse frete ao comprador (linha "Cancelamento do pagamento do frete").
  const freteCompradorDevolvido = Math.min(freteComp, Math.max(0, reemb - preco));
  const envioMcs = Math.max(0, envioPag - freteComp);
  const envioCanceladoPag = Math.min(envioMcs + freteCompradorDevolvido, envioEst);
  const produtoDevolvido = reemb - freteCompradorDevolvido;

  const cobertas = new Set<string>();
  const extras = new Map<string, { tipo: Tipo; valor: number; cancelado: boolean; recobranca?: boolean }>();
  // v1.30.7: cobrança do pagamento que o faturamento cancelou depois (lançamento de cancelamento ligado a ela)
  const anuladas = new Set(lanc.filter((l) => l.valor_centavos < 0 && l.anula_id).map((l) => String(l.anula_id)));
  const canceladasNaPag: { tipo: Tipo; valor: number; usada: boolean }[] = [];
  for (const l of lanc) {
    if (l.valor_centavos <= 0) continue;
    const k = tipoLancamento(l);
    if (!k) { cobertas.add(l.detail_id); continue; }
    const kp: Tipo = k === "etiqueta" ? "envio" : k;
    const m = naPag.find((x) => !x.usado && x.tipo === kp && Math.abs(x.valor - l.valor_centavos) <= 1);
    if (m) {
      m.usado = true; cobertas.add(l.detail_id);
      if (anuladas.has(l.detail_id)) canceladasNaPag.push({ tipo: k, valor: l.valor_centavos, usada: false });
      continue;
    }
    if (l.debitado === 1 && k !== "etiqueta") {
      // v1.30.7: a mesma cobrança de novo, depois de o faturamento ter cancelado a do pagamento, é cobrança nova
      // (ex.: venda 2000019302236556: tarifa cancelada em 30/11 e cobrada de novo em 04/12, quando o ML cobriu o reembolso)
      const r = canceladasNaPag.find((x) => !x.usada && x.tipo === k && Math.abs(x.valor - l.valor_centavos) <= 1);
      if (r) { r.usada = true; extras.set(l.detail_id, { tipo: k, valor: l.valor_centavos, cancelado: false, recobranca: true }); continue; }
      cobertas.add(l.detail_id); continue;
    }
    extras.set(l.detail_id, { tipo: k, valor: l.valor_centavos, cancelado: false });
  }
  const soma = (k: Tipo) => [...extras.values()].filter((e) => e.tipo === k && !e.recobranca).reduce((t, e) => t + e.valor, 0);
  const tarifaRecobrada = [...extras.values()].filter((e) => e.recobranca && !e.cancelado).reduce((t, e) => t + e.valor, 0);
  let cancTarifa = 0, cancEnvio = 0, cancOutras = 0, outrosCreditos = 0;
  const naoReconhecidos: string[] = [];
  for (const l of lanc) {
    if (l.valor_centavos >= 0) continue;
    const v = -l.valor_centavos;
    if (l.anula_id && cobertas.has(l.anula_id)) continue;
    let alvo = l.anula_id ? extras.get(l.anula_id) : undefined;
    if (!l.anula_id || (!alvo && !cobertas.has(l.anula_id))) {
      const k = tipoLancamento(l);
      alvo = [...extras.values()].find((e) => !e.cancelado && (e.tipo === k || (k === "envio" && e.tipo === "etiqueta")) && Math.abs(e.valor - v) <= 1);
      // Sem ligação: cancelamento de algo que já veio estornado no pagamento não conta de novo
      if (!alvo && k && k !== "outro" && naPag.some((x) => x.usado && (x.tipo === k || (k === "etiqueta" && x.tipo === "envio")) && Math.abs(x.valor - v) <= 1)) continue;
    }
    if (alvo && !alvo.cancelado) {
      alvo.cancelado = true;
      if (alvo.tipo === "tarifa") cancTarifa += v; else if (alvo.tipo === "outro") cancOutras += v; else cancEnvio += v;
    } else { outrosCreditos += v; naoReconhecidos.push(`${l.descricao || "crédito"} (+${(v / 100).toFixed(2).replace(".", ",")})`); }
  }
  for (const [id, e] of extras) if (e.tipo === "outro" && !e.cancelado) {
    const l = lanc.find((x) => x.detail_id === id);
    naoReconhecidos.push(`${l?.descricao || "cobrança"} (-${(e.valor / 100).toFixed(2).replace(".", ",")})`);
  }
  const etiquetaFat = soma("etiqueta");
  const tarifaTotal = tarifa + soma("tarifa");
  const envioTotal = envioMcs + soma("envio");
  const outrasTotal = outras + soma("outro");
  const tarifaCancelada = tarifaEst + cancTarifa + outrasEst + cancOutras;
  const envioCancelado = envioCanceladoPag + cancEnvio;
  // A tarifa cobrada de novo aparece no ML dentro de "Cancelamentos" (negativa)
  const cancelamentos = -produtoDevolvido - freteCompradorDevolvido + tarifaCancelada + envioCancelado - tarifaRecobrada;
  const total = preco - tarifaTotal - envioTotal - etiquetaFat - outrasTotal + cancelamentos;
  const lib = pags.map((p) => p.liberado);
  return {
    preco, tarifa: tarifaTotal, envio: envioTotal, etiqueta: [...extras.values()].some((e) => e.tipo === "etiqueta") ? etiquetaFat : null, outrasCobrancas: outrasTotal,
    produtoDevolvido, freteCompradorDevolvido, tarifaCancelada, envioCancelado, cancelamentos, total, outrosCreditos, reembolsoCoberto, tarifaRecobrada, naoReconhecidos,
    liberado: lib.length ? (lib.every((x) => x === true) ? true : lib.some((x) => x === false) ? false : null) : null,
    liberacao: pags.map((p) => p.liberacao).filter(Boolean).sort().pop() ?? null,
    status: pags[0]?.status ?? null,
  };
}

/** Quanto o vendedor paga de um envio (ida ou volta), em centavos. */
export function custoDoVendedor(custos: any, vendedor: string): number | null {
  if (!custos || typeof custos !== "object") return null;
  let total = 0, achou = false;
  for (const s of Array.isArray(custos.senders) ? custos.senders : []) {
    if (String(s?.user_id) === String(vendedor) && typeof s?.cost === "number") { total += s.cost; achou = true; }
  }
  if (custos.receiver && String(custos.receiver.user_id) === String(vendedor) && typeof custos.receiver.cost === "number") { total += custos.receiver.cost; achou = true; }
  return achou ? Math.round(total * 100) : null;
}

/** Lê, da mensagem do mediador, a etiqueta prevista ("custo da etiqueta de devolução será de R$ 9,79") e a reputação. */
export function lerMensagemMediador(textos: string[]): { etiquetaPrevista: number | null; reputacaoAfetada: boolean | null } {
  let etiqueta: number | null = null;
  let reputacao: boolean | null = null;
  for (const t of textos) {
    const m = /etiqueta de devolu[çc][ãa]o.{0,60}?R\$\s*([\d.]+,\d{2}|\d+(?:[.,]\d+)?)/i.exec(t);
    if (m && etiqueta == null) {
      const n = Number(m[1].replace(/\./g, "").replace(",", "."));
      if (Number.isFinite(n)) etiqueta = Math.round(n * 100);
    }
    if (/reputa[çc][ãa]o (ser[áa]|foi|será) (impactada|afetada)/i.test(t)) reputacao = true;
    else if (/reputa[çc][ãa]o n[ãa]o (ser[áa]|foi) (impactada|afetada)/i.test(t)) reputacao = reputacao ?? false;
  }
  return { etiquetaPrevista: etiqueta, reputacaoAfetada: reputacao };
}

// ---------- Faturamento do ML (lançamentos por pedido) ----------
export interface Lancamento {
  detailId: string; periodo: string; pedido: string | null; envioId: string | null;
  tipo: string; subtipo: string | null; descricao: string; valor: number; bruto: number | null;
  data: string | null; mercado: string | null; categoria: Categoria;
  /** 1 = já descontado do pagamento da venda; 0 = cobrado à parte (fatura); null = o ML não informou */
  debitado: number | null;
  /** v1.26.0: cobrança que este lançamento cancela (charge_bonified_id) */
  anulaId: string | null;
}
export type Categoria = "etiqueta_devolucao" | "frete" | "tarifa_venda" | "credito" | "outro";

// Tipo ou descrição de lançamento que devolve dinheiro à MCS (nota de crédito, bonificação, cancelamento/estorno de tarifa)
const TIPO_CREDITO = /credit|bonif|bonus|refund|cancel|reversal|devolu[çc][ãa]o de tarifa|estorno/i;
const DESCRICAO_CREDITO = /^\s*(cancelamento|estorno|devolu[çc][ãa]o|reembolso|anula[çc][ãa]o) d[aeo]s? (tarifa|cobran|comiss|custo|envio|frete)/i;
export const ehCreditoPelaDescricao = (descricao: string) => DESCRICAO_CREDITO.test(descricao || "");

export function classificarLancamento(l: { tipo: string; subtipo: string | null; descricao: string; valor: number; mercado: string | null }): Categoria {
  const d = (l.descricao || "").toLowerCase();
  const credito = l.valor < 0 || TIPO_CREDITO.test(l.tipo + " " + (l.subtipo ?? "")) || ehCreditoPelaDescricao(l.descricao);
  if (credito && !/envio de devolu|etiqueta/.test(d)) return "credito";
  if (/devolu[çc][ãa]o|etiqueta|return/.test(d)) return "etiqueta_devolucao";
  if (l.mercado === "SHIPPING" || /envio|frete|shipping/.test(d)) return "frete";
  if (/tarifa de venda|sale fee|comiss/.test(d)) return "tarifa_venda";
  return credito ? "credito" : "outro";
}

export function lerLancamento(item: any, periodo: string): Lancamento | null {
  const ci = item?.charge_info;
  if (!ci || ci.detail_id == null) return null;
  const venda = Array.isArray(item.sales_info) ? item.sales_info[0] : null;
  const valor = typeof ci.detail_amount === "number" ? ci.detail_amount : Number(ci.detail_amount);
  if (!Number.isFinite(valor)) return null;
  const tipo = String(ci.detail_type ?? "CHARGE");
  // Nota de crédito / bonificação vêm como tipos próprios; guardamos crédito como valor negativo
  const sinal = TIPO_CREDITO.test(tipo) || ehCreditoPelaDescricao(String(ci.transaction_detail ?? "")) ? -1 : 1;
  const base = {
    tipo, subtipo: ci.detail_sub_type ?? null, descricao: String(ci.transaction_detail ?? ""), valor: Math.round(valor * 100) * sinal,
    mercado: item.marketplace_info?.marketplace ?? null,
  };
  return {
    detailId: String(ci.detail_id), periodo,
    pedido: venda?.order_id != null ? String(venda.order_id) : (item.shipping_info?.pack_id != null ? String(item.shipping_info.pack_id) : null),
    envioId: item.shipping_info?.shipping_id != null ? String(item.shipping_info.shipping_id) : null,
    ...base,
    bruto: cent(item.discount_info?.charge_amount_without_discount),
    data: sqlData(ci.creation_date_time) ?? (typeof ci.creation_date_time === "string" ? ci.creation_date_time.replace("T", " ").slice(0, 19) : null),
    categoria: classificarLancamento(base),
    debitado: ci.debited_from_operation === "YES" ? 1 : ci.debited_from_operation === "NO" ? 0 : null,
    anulaId: ci.charge_bonified_id != null ? String(ci.charge_bonified_id) : null,
  };
}

/** v1.10.3: lançamentos gravados antes de reconhecer bonificação/cancelamento de tarifa como crédito são reclassificados,
 *  e o faturamento dos últimos períodos é baixado de novo (uma vez só). */
function reclassificarLancamentosAntigos() {
  const chave = "faturamento_reclassificado_1103";
  if (db.prepare("SELECT 1 FROM rotinas_estado WHERE chave = ?").get(chave)) return;
  const linhas = db.prepare("SELECT detail_id, tipo, subtipo, descricao, valor_centavos, mercado, categoria FROM ml_faturamento").all() as any[];
  const upd = db.prepare("UPDATE ml_faturamento SET valor_centavos = ?, categoria = ? WHERE detail_id = ?");
  db.transaction(() => {
    for (const l of linhas) {
      const ehCredito = TIPO_CREDITO.test(`${l.tipo} ${l.subtipo ?? ""}`) || ehCreditoPelaDescricao(l.descricao);
      const valor = ehCredito ? -Math.abs(l.valor_centavos) : l.valor_centavos;
      const categoria = classificarLancamento({ tipo: l.tipo, subtipo: l.subtipo, descricao: l.descricao, valor, mercado: l.mercado });
      if (valor !== l.valor_centavos || categoria !== l.categoria) upd.run(valor, categoria, l.detail_id);
    }
    db.prepare("DELETE FROM rotinas_estado WHERE chave LIKE 'faturamento_completo:%' OR chave LIKE 'faturamento_dia:%' OR chave = 'faturamento_data'").run();
    db.prepare("INSERT INTO rotinas_estado (chave, valor) VALUES (?, '1')").run(chave);
  })();
}
reclassificarLancamentosAntigos();

/** v1.10.6: baixa o faturamento de novo (uma vez só) para gravar se cada lançamento foi descontado do pagamento ou cobrado à parte. */
function rebaixarParaDebitado() {
  const chave = "faturamento_debitado_1106";
  if (db.prepare("SELECT 1 FROM rotinas_estado WHERE chave = ?").get(chave)) return;
  db.transaction(() => {
    db.prepare("DELETE FROM rotinas_estado WHERE chave LIKE 'faturamento_completo:%' OR chave LIKE 'faturamento_dia:%' OR chave = 'faturamento_data'").run();
    db.prepare("INSERT INTO rotinas_estado (chave, valor) VALUES (?, '1')").run(chave);
  })();
}
rebaixarParaDebitado();

const insLanc = () => db.prepare(
  `INSERT INTO ml_faturamento (detail_id, periodo, pedido, envio_id, tipo, subtipo, descricao, valor_centavos, bruto_centavos, data, mercado, categoria, debitado, anula_id)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
   ON CONFLICT(detail_id) DO UPDATE SET pedido = COALESCE(excluded.pedido, ml_faturamento.pedido), envio_id = COALESCE(excluded.envio_id, ml_faturamento.envio_id), valor_centavos = excluded.valor_centavos,
     categoria = excluded.categoria, periodo = CASE WHEN excluded.periodo = 'venda' THEN ml_faturamento.periodo ELSE excluded.periodo END,
     debitado = COALESCE(excluded.debitado, ml_faturamento.debitado), anula_id = COALESCE(excluded.anula_id, ml_faturamento.anula_id)`,
);

export function gravarLancamentos(itens: any[], periodo: string): number {
  const ins = insLanc();
  let n = 0;
  db.transaction(() => {
    for (const it of itens) {
      const l = lerLancamento(it, periodo);
      if (!l) continue;
      ins.run(l.detailId, l.periodo, l.pedido, l.envioId, l.tipo, l.subtipo, l.descricao, l.valor, l.bruto, l.data, l.mercado, l.categoria, l.debitado, l.anulaId);
      n++;
    }
  })();
  return n;
}

const estado = (k: string) => (db.prepare("SELECT valor FROM rotinas_estado WHERE chave = ?").get(k) as { valor: string } | undefined)?.valor;
const gravarEstado = (k: string, v: string) =>
  db.prepare("INSERT INTO rotinas_estado (chave, valor) VALUES (?,?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor").run(k, v);

const INTERVALO_MS = 13_000;
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));
let ultimaChamada = 0;
/** Espaça as chamadas ao faturamento e, se o ML devolver 429, espera um minuto e tenta de novo (até 3 vezes). */
async function comLimite<T>(fn: () => Promise<T>): Promise<T> {
  for (let tentativa = 0; ; tentativa++) {
    const falta = ultimaChamada + INTERVALO_MS - Date.now();
    if (falta > 0) await dormir(falta);
    ultimaChamada = Date.now();
    try {
      return await fn();
    } catch (e: any) {
      const limite = e instanceof MlErro && (e.status === 429 || /rate limit/i.test(e.message));
      if (!limite || tentativa >= 3) throw e;
      await dormir(65_000);
    }
  }
}

export interface ResultadoFat { periodos: number; paginas: number; lancamentos: number; completo: boolean; erro?: string }
let sincronizandoFat: Promise<ResultadoFat> | null = null;

/** Baixa o faturamento (período aberto + último fechado), página a página, e guarda por pedido.
 *  Períodos fechados já completos não são baixados de novo. Limita páginas por rodada para não pesar. */
export function sincronizarFaturamento(maxPaginas = config.faturamentoPaginas): Promise<ResultadoFat> {
  sincronizandoFat ??= sincronizarFaturamentoAgora(maxPaginas).finally(() => { sincronizandoFat = null; });
  return sincronizandoFat;
}

async function sincronizarFaturamentoAgora(maxPaginas: number): Promise<ResultadoFat> {
  const res: ResultadoFat = { periodos: 0, paginas: 0, lancamentos: 0, completo: true };
  const POR_PAGINA = 1000;
  try {
    const per: any = await comLimite(() => ml(`/billing/integration/monthly/periods?group=ML&document_type=BILL&limit=2`));
    const lista: any[] = Array.isArray(per?.results) ? per.results : [];
    for (const p of lista) {
      const chave = p?.key ?? p?.period?.key;
      if (!chave) continue;
      const fechado = p?.period_status === "CLOSED";
      if (fechado && estado(`faturamento_completo:${chave}`) === "1") continue;
      res.periodos++;
      // Retoma de onde parou (período aberto cresce; recomeça do zero a cada dia para pegar alterações)
      const hoje = new Date().toISOString().slice(0, 10);
      const chaveOffset = `faturamento_offset:${chave}`;
      let offset = estado(`faturamento_dia:${chave}`) === hoje ? Number(estado(chaveOffset) ?? 0) : 0;
      let terminou = false;
      while (res.paginas < maxPaginas) {
        // O ML permite 5 chamadas por minuto nesta API: uma página a cada 13 s, e espera quando ele pedir
        const det: any = await comLimite(() => ml(`/billing/integration/periods/key/${encodeURIComponent(String(chave))}/group/ML/details?document_type=BILL&limit=${POR_PAGINA}&offset=${offset}`));
        const itens: any[] = Array.isArray(det?.results) ? det.results : [];
        res.paginas++;
        res.lancamentos += gravarLancamentos(itens, String(chave));
        offset += itens.length;
        gravarEstado(`faturamento_dia:${chave}`, hoje);
        gravarEstado(chaveOffset, String(offset));
        gravarEstado("faturamento_sync", new Date().toISOString().slice(0, 19).replace("T", " "));
        const total = typeof det?.total === "number" ? det.total : null;
        if (itens.length < POR_PAGINA || (total != null && offset >= total)) { terminou = true; break; }
      }
      if (!terminou) { res.completo = false; break; }
      if (fechado) gravarEstado(`faturamento_completo:${chave}`, "1");
    }
    gravarEstado("faturamento_sync", new Date().toISOString().slice(0, 19).replace("T", " "));
    gravarEstado("faturamento_erro", "");
  } catch (e: any) {
    res.erro = e instanceof MlErro ? e.message : `Falha no faturamento: ${e?.message}`;
    res.completo = false;
    gravarEstado("faturamento_erro", res.erro.slice(0, 300));
    console.error(`[faturamento] ${res.erro}`);
  }
  return res;
}

export function statusFaturamento() {
  const n = (db.prepare("SELECT COUNT(*) n, COUNT(DISTINCT pedido) p FROM ml_faturamento").get() as { n: number; p: number });
  return { lancamentos: n.n, pedidos: n.p, ultimaSync: estado("faturamento_sync") || null, ultimoErro: estado("faturamento_erro") || null, emAndamento: Boolean(sincronizandoFat) };
}

/** Lançamentos do faturamento ligados ao pedido, ou aos envios dele (ida e devolução) quando o ML não traz o pedido na linha. */
export function lancamentosDoPedido(pedido: string, envios: (string | null | undefined)[] = [], carrinho: string | null = null) {
  const ids = [...new Set(envios.filter((e): e is string => Boolean(e)))];
  const porEnvio = ids.length ? ` OR envio_id IN (${ids.map(() => "?").join(",")})` : "";
  // v1.30.2: lançamento sem a venda vem com o carrinho (shipping_info.pack_id) no lugar dela
  // (só a etiqueta de devolução: outras linhas do carrinho podem ser de outra venda dele)
  const porCarrinho = carrinho && carrinho !== pedido ? " OR (pedido = ? AND categoria = 'etiqueta_devolucao')" : "";
  return db.prepare(
    `SELECT detail_id, periodo, categoria, tipo, subtipo, descricao, valor_centavos, bruto_centavos, data, envio_id, pedido, debitado, mercado, anula_id
     FROM ml_faturamento WHERE pedido = ?${porEnvio}${porCarrinho} ORDER BY data, detail_id`,
  ).all(pedido, ...ids, ...(porCarrinho ? [carrinho] : [])) as any[];
}

// ---------- Conta da venda (gravada por ocorrência) ----------
export async function atualizarContaVenda(ocId: number, pedidoMl: any, vendedor: string): Promise<void> {
  try {
    let r = resumirPedido(pedidoMl);
    // Pagamento detalhado: traz líquido e liberação quando o pedido não traz
    if (r.pagamentoIds.length && (r.liquido == null || r.liberado == null)) {
      try { r = aplicarPagamento(r, await ml(`/collections/${encodeURIComponent(r.pagamentoIds[0])}`)); }
      catch (e: any) { console.error(`[conta] pagamento ${r.pagamentoIds[0]}: ${e?.message}`); }
    }
    const atual = db.prepare("SELECT * FROM conta_venda WHERE ocorrencia_id = ?").get(ocId) as any | undefined;
    // v1.21.4: com reembolso, o pagamento no Mercado Pago diz o que o ML estornou de tarifa e de envio
    // v1.26.0: o pagamento no Mercado Pago é lido sempre (cobranças e estornos de cada uma): é a base da conta pelo ML
    let est: { tarifa: number | null; envio: number | null } = { tarifa: null, envio: null };
    let mpJson: string | null = null;
    if (r.pagamentoIds.length) {
      const lidos: PagamentoMp[] = [];
      let falhou = false;
      for (const [i, id] of r.pagamentoIds.slice(0, 3).entries()) {
        try {
          const bruto = await pagamentoMp(id);
          if (i === 0 && (r.reembolso ?? 0) > 0) est = estornosDoPagamento(bruto);
          const rp = resumoPagamentoMp(bruto);
          if (rp) lidos.push(rp); else falhou = true;
        } catch (e: any) { falhou = true; console.error(`[conta] pagamento no Mercado Pago ${id}: ${e?.message}`); }
      }
      if (lidos.length && !falhou) mpJson = JSON.stringify(lidos);
    }
    // Frete de ida: consulta uma vez (não muda depois de entregue)
    let freteIda: number | null = atual?.frete_ida_centavos ?? null;
    if (freteIda == null && r.envioIdaId) {
      try { freteIda = custoDoVendedor(await ml(`/shipments/${encodeURIComponent(r.envioIdaId)}/costs`), vendedor); }
      catch (e: any) { console.error(`[conta] custo do envio ${r.envioIdaId}: ${e?.message}`); }
    }
    const textos = (db.prepare("SELECT texto FROM ml_mensagens WHERE ocorrencia_id = ? AND remetente = 'mediator'").all(ocId) as { texto: string }[]).map((x) => x.texto);
    const med = lerMensagemMediador(textos);
    const reputacao = atual?.reputacao_origem === "manual" ? atual.reputacao_afetada : (med.reputacaoAfetada == null ? atual?.reputacao_afetada ?? null : med.reputacaoAfetada ? 1 : 0);
    const reputacaoOrigem = atual?.reputacao_origem === "manual" ? "manual" : med.reputacaoAfetada == null ? atual?.reputacao_origem ?? null : "mediador";
    db.prepare(
      `INSERT INTO conta_venda (ocorrencia_id, preco_centavos, tarifa_centavos, frete_ida_centavos, etiqueta_prevista_centavos, reembolso_centavos, liquido_centavos,
         pagamento_status, liberado, liberacao_em, reputacao_afetada, reputacao_origem, pedido_status, cancelado_em, estorno_tarifa_pag_centavos, estorno_envio_pag_centavos, envio_ida_id, pagamento_mp_json, carrinho, ml_atualizado_em)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, datetime('now'))
       ON CONFLICT(ocorrencia_id) DO UPDATE SET preco_centavos = excluded.preco_centavos, tarifa_centavos = excluded.tarifa_centavos,
         frete_ida_centavos = COALESCE(excluded.frete_ida_centavos, conta_venda.frete_ida_centavos),
         etiqueta_prevista_centavos = COALESCE(excluded.etiqueta_prevista_centavos, conta_venda.etiqueta_prevista_centavos),
         reembolso_centavos = COALESCE(excluded.reembolso_centavos, conta_venda.reembolso_centavos),
         liquido_centavos = COALESCE(excluded.liquido_centavos, conta_venda.liquido_centavos),
         pagamento_status = COALESCE(excluded.pagamento_status, conta_venda.pagamento_status),
         liberado = COALESCE(excluded.liberado, conta_venda.liberado), liberacao_em = COALESCE(excluded.liberacao_em, conta_venda.liberacao_em),
         reputacao_afetada = excluded.reputacao_afetada, reputacao_origem = excluded.reputacao_origem,
         pedido_status = COALESCE(excluded.pedido_status, conta_venda.pedido_status), cancelado_em = COALESCE(excluded.cancelado_em, conta_venda.cancelado_em),
         estorno_tarifa_pag_centavos = COALESCE(excluded.estorno_tarifa_pag_centavos, conta_venda.estorno_tarifa_pag_centavos),
         estorno_envio_pag_centavos = COALESCE(excluded.estorno_envio_pag_centavos, conta_venda.estorno_envio_pag_centavos),
         envio_ida_id = COALESCE(excluded.envio_ida_id, conta_venda.envio_ida_id),
         pagamento_mp_json = COALESCE(excluded.pagamento_mp_json, conta_venda.pagamento_mp_json),
         carrinho = COALESCE(excluded.carrinho, conta_venda.carrinho),
         ml_atualizado_em = datetime('now')`,
    ).run(ocId, r.preco, r.tarifa, freteIda, med.etiquetaPrevista, r.reembolso, r.liquido, r.pagamentoStatus,
      r.liberado == null ? null : r.liberado ? 1 : 0, r.liberacaoEm, reputacao, reputacaoOrigem, r.pedidoStatus, r.canceladoEm, est.tarifa, est.envio, r.envioIdaId, mpJson, r.carrinho);
    db.prepare("UPDATE conta_venda SET ml_erro = NULL WHERE ocorrencia_id = ?").run(ocId);
  } catch (e: any) {
    console.error(`[conta] ocorrência ${ocId}: ${e?.message}`);
    registrarErroConta(ocId, `Falha ao montar a conta: ${String(e?.message ?? e).slice(0, 200)}`);
  }
}

/** v1.26.0: faturamento de uma venda (cobranças e cancelamentos ligados ao pedido, inclusive os cobrados à parte, como
 *  frete extra e etiqueta de devolução). O ML limita esta API a 5 chamadas por minuto: passa pelo mesmo espaçamento. */
export async function atualizarFaturamentoDaVenda(ocId: number, pedido: string): Promise<number> {
  const r: any = await comLimite(() => ml(`/billing/integration/group/ML/order/details?order_ids=${encodeURIComponent(pedido)}`));
  let n = 0;
  for (const res of Array.isArray(r?.results) ? r.results : []) n += gravarLancamentos(Array.isArray(res?.details) ? res.details : [], "venda");
  db.prepare("INSERT OR IGNORE INTO conta_venda (ocorrencia_id) VALUES (?)").run(ocId);
  db.prepare("UPDATE conta_venda SET fat_venda_em = datetime('now') WHERE ocorrencia_id = ?").run(ocId);
  return n;
}

/** Vendas cujo faturamento ainda vale consultar: nunca consultado, ou conta ainda provisória (dinheiro retido ou devolução
 *  em andamento) e consulta com mais de um dia. As mais recentes primeiro. */
export function faturamentosPendentes(limite = 4): { id: number; pedido: string }[] {
  return db.prepare(
    `SELECT o.id, o.pedido FROM ocorrencias o JOIN conta_venda c ON c.ocorrencia_id = o.id
     LEFT JOIN devolucoes d ON d.ocorrencia_id = o.id
     WHERE o.pedido IS NOT NULL AND o.pedido != '' AND o.anonimizada = 0 AND c.preco_centavos IS NOT NULL
       AND (c.fat_venda_em IS NULL OR (c.fat_venda_em < datetime('now','-1 day')
         AND (c.liberado IS NOT 1 OR d.status IN ('aguardando_liberacao','liberada','em_transito','recebida','conferida','nao_entregue','em_contestacao') OR c.fat_venda_em < datetime('now','-7 days'))
         AND o.criado_em > datetime('now','-120 days')))
     ORDER BY c.fat_venda_em IS NOT NULL, o.criado_em DESC LIMIT ?`,
  ).all(limite) as { id: number; pedido: string }[];
}

/** Falha ao montar a conta: fica gravada (aparece no painel) e marca a tentativa, para a rotina não insistir em seguida. */
export function registrarErroConta(ocId: number, erro: string) {
  db.prepare("INSERT OR IGNORE INTO conta_venda (ocorrencia_id) VALUES (?)").run(ocId);
  db.prepare("UPDATE conta_venda SET ml_erro = ?, ml_atualizado_em = datetime('now') WHERE ocorrencia_id = ?").run(erro, ocId);
}

/** Ocorrências do ML que ainda não têm conta ou cujo dinheiro ainda não foi liberado: vale reconsultar. */
export function contasPendentes(limite = 20): { id: number; pedido: string }[] {
  return db.prepare(
    `SELECT o.id, o.pedido FROM ocorrencias o LEFT JOIN conta_venda c ON c.ocorrencia_id = o.id
     WHERE (o.origem = 'ml' OR o.ml_claim_id IS NOT NULL) AND o.pedido IS NOT NULL AND o.pedido != '' AND o.anonimizada = 0 AND (c.ocorrencia_id IS NULL OR c.liberado IS NOT 1 OR c.ml_atualizado_em < datetime('now','-1 day'))
       AND (c.ml_atualizado_em IS NULL OR c.ml_atualizado_em < datetime('now','-6 hours'))
     ORDER BY o.criado_em DESC LIMIT ?`,
  ).all(limite) as { id: number; pedido: string }[];
}

// ---------- Venda desfeita e custo do produto que entra no resultado (v1.10.1) ----------
const PAGAMENTO_DESFEITO = new Set(["refunded", "charged_back", "cancelled"]);
const CONFERENCIA_COM_PERDA = new Set(["defeito_funcionamento", "danificado", "incompleto", "diferente", "sem_produto", "outro"]);

export interface EntradaSituacao {
  preco: number | null; reembolso: number | null; pagamentoStatus: string | null;
  devolucao: { status: string; conferencia: string | null } | null;
  custo: number | null; custoOrigem: string | null;
}

/** A venda foi desfeita (devolução ou reembolso total)? E o custo do produto entra no resultado?
 *  O custo só é prejuízo quando o produto não volta, ou volta com problema; o valor digitado pela equipe sempre entra. */
export function situacaoDaVenda(e: EntradaSituacao): { desfeita: boolean; motivo: string | null; custoConta: number | null; custoNota: string | null } {
  const dev = e.devolucao && e.devolucao.status !== "cancelada" ? e.devolucao : null;
  const reembolsoTotal = e.preco != null && e.preco > 0 && (e.reembolso ?? 0) >= e.preco;
  const motivo = dev ? "Produto em devolução" : PAGAMENTO_DESFEITO.has(String(e.pagamentoStatus)) || reembolsoTotal ? "Dinheiro devolvido ao comprador" : null;
  const desfeita = motivo != null;
  if (e.custo == null) return { desfeita, motivo, custoConta: null, custoNota: null };
  if (e.custoOrigem === "manual") return { desfeita, motivo, custoConta: e.custo, custoNota: "digitado pela equipe" };
  if (!desfeita) return { desfeita, motivo, custoConta: e.custo, custoNota: "custo do cadastro no Tiny" };
  if (!dev) return { desfeita, motivo, custoConta: e.custo, custoNota: "o comprador ficou com o produto" };
  if (dev.status === "nao_entregue") return { desfeita, motivo, custoConta: e.custo, custoNota: "a devolução não chegou" };
  if (dev.conferencia && CONFERENCIA_COM_PERDA.has(dev.conferencia)) return { desfeita, motivo, custoConta: e.custo, custoNota: "o produto voltou com problema" };
  if (dev.conferencia === "ok") return { desfeita, motivo, custoConta: null, custoNota: "não entra: o produto voltou em bom estado" };
  return { desfeita, motivo, custoConta: null, custoNota: "não entra por enquanto: só conta se o produto não voltar ou voltar com problema" };
}

/** Lançamento do faturamento que é tarifa de venda (comissão), e não envio. */
export function ehTarifaDeVenda(descricao: string, tipo = "", subtipo: string | null = ""): boolean {
  const t = `${descricao} ${tipo} ${subtipo ?? ""}`.toLowerCase();
  return /tarifa de venda|tarifa por venda|sale.?fee|comiss/.test(t) && !/envio|frete|shipping/.test(t);
}

/** v1.29.0: custo (centavos) das unidades marcadas "não fazia parte da devolução". null se não há nenhuma ou falta custo. */
export function custoQueFicou(ocId: number, itensJson: string | null): { centavos: number; qtd: number } | null {
  if (!itensJson) return null;
  const est = estadosDe(itensJson);
  const ficaram = unidadesDoPedido(ocId).filter((u) => est[u.chave] === "nao_devolvida");
  if (!ficaram.length || ficaram.some((u) => u.custo == null)) return null;
  return { centavos: ficaram.reduce((t, u) => t + Math.round((u.custo ?? 0) * 100), 0), qtd: ficaram.length };
}

/** v1.30.8: "Conferir conta": o que pede um olho humano nesta conta, sem mudar nenhum valor. Vazio = nada a conferir. */
export function motivosParaConferir(conta: any, criadoEm: string | null, agora = Date.now()): string[] {
  const m: string[] = [];
  if (!conta || conta.totalMl == null) return m;
  const dias = criadoEm ? (agora - Date.parse(criadoEm.replace(" ", "T") + "Z")) / 86400_000 : 0;
  if (Array.isArray(conta.naoReconhecidos) && conta.naoReconhecidos.length)
    m.push(`lançamento do Mercado Livre que a Central não reconhece: ${conta.naoReconhecidos.join("; ")}`);
  if (conta.oficial === false && dias > 7) m.push("conta estimada: o pagamento no Mercado Pago ainda não foi lido");
  if (conta.oficial && conta.provisorio && dias > 45) m.push("conta ainda provisória mais de 45 dias depois da reclamação");
  if (typeof conta.etiquetaDigitada === "number" && typeof conta.etiquetaCobrada === "number" && Math.abs(conta.etiquetaDigitada - conta.etiquetaCobrada) >= 0.01)
    m.push(`etiqueta digitada (${conta.etiquetaDigitada.toFixed(2).replace(".", ",")}) diferente da cobrada pelo ML (${conta.etiquetaCobrada.toFixed(2).replace(".", ",")})`);
  if (conta.custoTinyErro && conta.custoConta == null && conta.vendaDesfeita) m.push(`custo do produto no Tiny: ${conta.custoTinyErro}`);
  return m;
}

export function contaDa(ocId: number): any | null {
  const r = montarConta(ocId);
  if (!r) return r;
  const o = db.prepare("SELECT criado_em FROM ocorrencias WHERE id = ?").get(ocId) as { criado_em: string } | undefined;
  return { ...r, conferir: motivosParaConferir(r, o?.criado_em ?? null) };
}

/** v1.30.8: casos do ML (últimos 120 dias) cuja conta pede conferência. Guardado por 1 minuto (a lista refaz cada conta). */
let cacheConferir: { em: number; ids: number[] } | null = null;
export function casosParaConferir(): number[] {
  if (cacheConferir && Date.now() - cacheConferir.em < 60_000) return cacheConferir.ids;
  const ids = (db.prepare(`SELECT o.id FROM ocorrencias o JOIN conta_venda c ON c.ocorrencia_id = o.id
    WHERE o.anonimizada = 0 AND c.preco_centavos IS NOT NULL AND o.criado_em > datetime('now','-120 days')`).all() as { id: number }[])
    .map((r) => r.id).filter((id) => { try { return (contaDa(id)?.conferir ?? []).length > 0; } catch { return false; } });
  cacheConferir = { em: Date.now(), ids };
  return ids;
}
export function limparCacheConferir() { cacheConferir = null; }

function montarConta(ocId: number): any | null {
  const c = db.prepare("SELECT c.*, o.pedido FROM conta_venda c JOIN ocorrencias o ON o.id = c.ocorrencia_id WHERE c.ocorrencia_id = ?").get(ocId) as any | undefined;
  if (!c) return null;
  const envioVolta = (db.prepare("SELECT envio_id FROM devolucoes WHERE ocorrencia_id = ?").get(ocId) as { envio_id: string | null } | undefined)?.envio_id ?? null;
  const lanc = lancamentosDoPedido(c.pedido, [c.envio_ida_id, envioVolta], c.carrinho ?? null);
  const soma = (cat: Categoria) => lanc.filter((l) => l.categoria === cat).reduce((t, l) => t + l.valor_centavos, 0);
  // Custos lançados na devolução (v1.10.2): entram aqui, para a conta ter tudo num lugar só
  const dev = db.prepare("SELECT status, origem, conferencia, frete_centavos, frete_origem, frete_ml_centavos, perda_centavos, outros_centavos, recuperado_centavos, itens_json FROM devolucoes WHERE ocorrencia_id = ?").get(ocId) as
    { status: string; origem: string | null; conferencia: string | null; frete_centavos: number | null; frete_origem: string | null; frete_ml_centavos: number | null; perda_centavos: number | null; outros_centavos: number | null; recuperado_centavos: number | null; itens_json: string | null } | undefined;
  const etiquetaConfirmada = lanc.some((l) => l.categoria === "etiqueta_devolucao") ? soma("etiqueta_devolucao") : null;
  const freteDevolucao = dev && dev.status !== "cancelada" ? dev.frete_centavos ?? null : null;
  const etiqueta = etiquetaConfirmada ?? freteDevolucao ?? c.etiqueta_prevista_centavos ?? null;
  const etiquetaOrigem = etiquetaConfirmada != null ? "faturamento" : freteDevolucao != null ? (dev?.frete_origem === "manual" ? "devolucao_manual" : "devolucao") : c.etiqueta_prevista_centavos != null ? "mediador" : null;
  // A conta segue o "Recebimento" do ML linha a linha, só com dados reais (sem regra sobre o que o ML devolve):
  // preço − tarifa de venda − envios + cancelamentos. Cancelamentos = produto devolvido ao comprador (reembolso) +
  // tarifas canceladas (de venda e de envio).
  const creditoDe = (f: (l: any) => boolean) => -lanc.filter((l) => l.categoria === "credito" && f(l)).reduce((t, l) => t + l.valor_centavos, 0);
  const ehCancelEnvio = (l: any) => /envio|frete|shipping/i.test(l.descricao) && !/devolu/i.test(l.descricao) && /^\s*(cancelamento|estorno|anula|devolu)/i.test(l.descricao);
  const tarifaFat = creditoDe((l) => ehTarifaDeVenda(l.descricao, l.tipo, l.subtipo));
  const envioFat = creditoDe(ehCancelEnvio);
  // v1.10.5: no reembolso total, a diferença entre o reembolso e o líquido do pagamento (net_received_amount) mostra
  // que o ML cancelou tarifas. v1.21.4: essa diferença sempre inclui o frete de ida (ele sai do líquido), mas o ML
  // nem sempre devolve o frete (ex.: venda 187517559705: cancelou só a tarifa de venda e cobrou o frete de ida).
  // Então pelo pagamento só se deduz o cancelamento da tarifa de venda; o do envio só entra se o faturamento mostrar.
  const reembolsoTotal = c.pagamento_status === "refunded" && c.preco_centavos > 0 && (c.reembolso_centavos ?? 0) >= c.preco_centavos;
  const tarifasPeloPagamento = reembolsoTotal && c.liquido_centavos != null ? Math.max(0, (c.reembolso_centavos ?? 0) - c.liquido_centavos) : 0;
  const tarifaPeloPagamento = Math.min(tarifasPeloPagamento, c.tarifa_centavos ?? 0);
  // Melhor dado: o estorno de cada cobrança lido no Mercado Pago (charges_details). Sem ele, a dedução acima.
  const temMp = c.estorno_tarifa_pag_centavos != null || c.estorno_envio_pag_centavos != null;
  const tarifaPag = temMp ? c.estorno_tarifa_pag_centavos ?? 0 : tarifaPeloPagamento;
  const pagMaior = tarifaPag > tarifaFat || (temMp && (c.estorno_envio_pag_centavos ?? 0) > envioFat);
  // Pagamento cobre a tarifa inteira: linha "Cancelamento da tarifa de venda"; só parte dela: "Tarifas canceladas"
  const cobreTarifa = temMp || tarifaPag === (c.tarifa_centavos ?? 0);
  const tarifaCancelada = tarifaPag > tarifaFat ? (cobreTarifa ? tarifaPag : 0) : tarifaFat;
  // v1.22.3: a cobrança de envio no Mercado Pago inclui o frete pago pelo comprador, que volta para ele e não entra no
  // reembolso do produto. Do estorno, só a parte do vendedor (o frete de ida) é crédito da MCS (ex.: MCS-20261121-MCNTCZ:
  // estorno de 26,64, dos quais 8,65 eram da MCS e 17,99 do comprador).
  // v1.24.1: quando o reembolso passa do preço, o ML devolveu ao comprador também o frete que ele pagou
  // ("Cancelamento de pagamento do frete (por conta do comprador)") e, em troca, cancela a tarifa de envio inteira,
  // inclusive a parte do comprador. Ex.: venda 2000019521434538: reembolso 72,99 = 55 + 17,99; estorno do envio 26,64
  // = 8,65 da MCS + 17,99 do comprador; total no ML 0,00 (antes a Central dava -17,99).
  const freteCompradorDevolvido = c.preco_centavos != null && (c.reembolso_centavos ?? 0) > c.preco_centavos ? c.reembolso_centavos - c.preco_centavos : 0;
  const envioPagMcs = c.frete_ida_centavos != null
    ? Math.min(c.estorno_envio_pag_centavos ?? 0, c.frete_ida_centavos + freteCompradorDevolvido)
    : c.estorno_envio_pag_centavos ?? 0;
  // v1.24.8: venda cancelada (pedido "cancelled") com reembolso total: o ML desfaz a venda inteira e cancela também o frete
  // de ida, mesmo quando ele não saiu do pagamento e o estorno ainda não aparece no faturamento (ex.: venda
  // 2000019473474248, cancelada pelo ML: total 0,00 no ML; a Central dava -6,85).
  // v1.24.9: só quando o pacote não chegou ao comprador (entrega não realizada). Venda entregue e devolvida por reclamação
  // também fica "cancelled", mas aí o ML cobra os dois fretes (ex.: venda 2000015841452749: envios -81,15 = ida 27,05 +
  // volta 54,10, sem cancelamento de envio; a v1.24.8 dava -54,10).
  const vendaCancelada = c.pedido_status === "cancelled" && reembolsoTotal && dev?.origem === "entrega";
  const envioPelaVenda = vendaCancelada ? c.frete_ida_centavos ?? 0 : 0;
  const envioCancelado = Math.max(temMp ? Math.max(envioFat, envioPagMcs) : envioFat, envioPelaVenda);
  const tarifasCanceladas = tarifaPag > tarifaFat && !cobreTarifa ? tarifaPag : 0;
  const envioOrigem = envioPelaVenda > Math.max(envioFat, temMp ? envioPagMcs : 0) ? "venda_cancelada"
    : temMp && envioPagMcs > envioFat ? "pagamento" : "faturamento";
  const origemTarifas = tarifaPag > tarifaFat ? "pagamento" : "faturamento";
  const creditosFat = lanc.some((l) => l.categoria === "credito") ? -soma("credito") : 0; // crédito guardado negativo
  // Outros créditos (coberturas, bonificações): os do faturamento ou o "recuperado com o ML" digitado na devolução (o maior)
  const outrosCreditos = Math.max(creditosFat - tarifaFat - envioFat, dev?.recuperado_centavos ?? 0);
  const creditos = tarifaCancelada + envioCancelado + tarifasCanceladas + outrosCreditos;
  const outrosDevolucao = dev?.outros_centavos ?? 0;
  // v1.10.6: envio cobrado à parte no faturamento (não saiu do pagamento da venda) também é custo de envio desta venda
  const freteCobrado = lanc.filter((l) => l.categoria === "frete" && l.debitado === 0 && l.valor_centavos > 0).reduce((t, l) => t + l.valor_centavos, 0);
  const envios = (c.frete_ida_centavos ?? 0) + (etiqueta ?? 0) + freteCobrado;
  const temBase = c.preco_centavos != null;
  const perdaLancada = dev?.perda_centavos ?? null;
  const sv = situacaoDaVenda({
    preco: c.preco_centavos, reembolso: c.reembolso_centavos, pagamentoStatus: c.pagamento_status,
    devolucao: dev ?? null, custo: c.custo_produto_centavos, custoOrigem: c.custo_produto_centavos == null ? null : c.custo_origem ?? "manual",
  });
  // "Produto perdido ou danificado" lançado na devolução vale como custo do produto
  // v1.29.0: devolução parcial. As unidades que ficaram com o comprador continuam vendidas: o custo delas entra,
  // somado à perda nas que voltaram (defeito ou não voltou). As que voltaram boas não entram.
  const ficou = dev && dev.status !== "cancelada" && dev.status !== "nao_entregue" && c.custo_origem !== "manual"
    ? custoQueFicou(ocId, dev.itens_json) : null;
  const perdaDev = ficou == null ? null
    : perdaLancada ?? (dev?.conferencia && CONFERENCIA_COM_PERDA.has(dev.conferencia) && c.custo_produto_centavos != null ? Math.max(0, c.custo_produto_centavos - ficou.centavos) : 0);
  // v1.30.5: a unidade que ficou com o comprador e foi paga (o ML só devolveu o dinheiro das que voltaram) é venda concluída:
  // não é custo da devolução. Só entra quando o reembolso cobriu o preço inteiro (o comprador ficou com ela sem pagar).
  // Ex.: pedido 342387 no Tiny, 5 ASW-05, 4 voltaram e 1 ficou paga: a Central descontava 2,02 e o resultado não batia.
  const ficouSemPagar = ficou != null && (c.preco_centavos ?? 0) > 0 && (c.reembolso_centavos ?? 0) >= c.preco_centavos;
  const custoFicouConta = ficou == null ? 0 : ficouSemPagar ? ficou.centavos : 0;
  const v = ficou != null
    ? { ...sv, custoConta: custoFicouConta + (perdaDev ?? 0),
        custoNota: `${ficou.qtd} un. ficaram com o comprador${ficouSemPagar ? " sem pagar" : " (venda paga)"}${perdaDev ? " + perda na devolução" : ""}` }
    : perdaLancada != null ? { ...sv, custoConta: perdaLancada, custoNota: "lançado na devolução" } : sv;
  const cancelamentos = -(c.reembolso_centavos ?? 0) + tarifaCancelada + envioCancelado + tarifasCanceladas;
  const totalMl = !temBase ? null : (c.preco_centavos ?? 0) - (c.tarifa_centavos ?? 0) - envios + cancelamentos;
  const resultado = totalMl == null ? null : totalMl + outrosCreditos - (v.custoConta ?? 0) - outrosDevolucao;
  const out: any = {
    vendaDesfeita: v.desfeita, motivoDesfeita: v.motivo,
    pedidoCancelado: c.pedido_status === "cancelled", canceladoEm: c.cancelado_em ?? null,
    cancelamentos: temBase ? reais(cancelamentos) : null,
    cancelProduto: c.reembolso_centavos ? reais(c.reembolso_centavos - freteCompradorDevolvido) : null,
    freteCompradorDevolvido: freteCompradorDevolvido ? reais(freteCompradorDevolvido) : null,
    tarifaCancelada: tarifaCancelada ? reais(tarifaCancelada) : null, envioCancelado: envioCancelado ? reais(envioCancelado) : null,
    tarifasCanceladas: tarifasCanceladas ? reais(tarifasCanceladas) : null,
    tarifaCanceladaOrigem: tarifaCancelada ? origemTarifas : null, envioCanceladoOrigem: envioCancelado ? envioOrigem : null,
    custoConta: reais(v.custoConta), custoNota: v.custoNota,
    custoFicou: ficou ? reais(custoFicouConta) : null, custoFicouProduto: ficou ? reais(ficou.centavos) : null, ficouPago: ficou ? !ficouSemPagar : null,
    ficouQtd: ficou?.qtd ?? null, perdaParcial: ficou ? reais(perdaDev) : null,
    preco: reais(c.preco_centavos), tarifa: reais(c.tarifa_centavos),
    freteIda: reais(c.frete_ida_centavos), freteCobrado: freteCobrado ? reais(freteCobrado) : null,
    etiqueta: reais(etiqueta), etiquetaOrigem,
    outrosCreditos: reais(outrosCreditos), recuperadoDevolucao: reais(dev?.recuperado_centavos ?? null),
    outrosDevolucao: reais(dev?.outros_centavos ?? null), perdaDevolucao: reais(perdaLancada),
    envios: reais(envios),
    reembolso: reais(c.reembolso_centavos),
    creditos: reais(creditos),
    custoProduto: reais(c.custo_produto_centavos),
    custoOrigem: c.custo_produto_centavos == null ? null : c.custo_origem ?? "manual",
    custoTiny: reais(c.custo_tiny_centavos), custoTinyEm: c.custo_tiny_em ?? null, custoTinyErro: c.custo_tiny_erro ?? null,
    custoTinyItens: (() => { try { return c.custo_tiny_json ? JSON.parse(c.custo_tiny_json) : []; } catch { return []; } })(),
    liquidoHoje: reais(c.liquido_centavos),
    totalMl: reais(totalMl), resultado: reais(resultado),
    etiquetaPrevista: reais(c.etiqueta_prevista_centavos ?? null),
    // v1.23.3: custo do envio de volta informado pelo ML (previsão, não entra no total)
    etiquetaMl: dev && dev.status !== "cancelada" ? reais(dev.frete_ml_centavos ?? null) : null,
    pagamentoStatus: c.pagamento_status, liberado: c.liberado == null ? null : Boolean(c.liberado), liberacaoEm: c.liberacao_em,
    pendencia: c.pendencia_ml ?? "nenhuma", pendenciaRotulo: PENDENCIAS_ML[(c.pendencia_ml ?? "nenhuma") as PendenciaMl], pendenciaObs: c.pendencia_obs, pendenciaEm: c.pendencia_em,
    reputacaoAfetada: c.reputacao_afetada == null ? null : Boolean(c.reputacao_afetada), reputacaoOrigem: c.reputacao_origem,
    atualizadoEm: c.ml_atualizado_em, erroMl: c.ml_erro ?? null,
    lancamentos: lanc.map((l) => ({ categoria: l.categoria, descricao: l.descricao, valor: l.valor_centavos / 100, data: l.data, periodo: l.periodo, debitado: l.debitado == null ? null : Boolean(l.debitado) })),
  };
  return aplicarContaPeloMl(out, c, lanc, dev ?? null, freteDevolucao, v, outrosDevolucao);
}

// v1.26.2: devolução que já chegou ao destino ("recebida", inclusive no Full) não deixa a conta provisória: só a que ainda está a caminho ou em contestação
const DEVOLUCAO_ABERTA = new Set(["aguardando_liberacao", "liberada", "em_transito", "em_contestacao"]);

/** v1.26.0: com o pagamento no Mercado Pago guardado, a conta passa a ser a do ML (contaPeloMl), sem regras deduzidas.
 *  Fica marcada como provisória enquanto o ML ainda pode mudar algo: dinheiro retido, faturamento da venda ainda não lido,
 *  devolução em andamento. Sem o pagamento, fica a conta calculada (v1.25), marcada como estimativa. */
function aplicarContaPeloMl(out: any, c: any, lanc: any[], dev: { status: string; frete_origem: string | null; recuperado_centavos: number | null; frete_ml_centavos?: number | null } | null,
  freteDevolucao: number | null, v: { custoConta: number | null }, outrosDevolucao: number): any {
  let pags: PagamentoMp[] = [];
  try { pags = c.pagamento_mp_json ? JSON.parse(c.pagamento_mp_json) : []; } catch { pags = []; }
  if (!pags.some((p) => p.valor != null)) {
    return { ...out, oficial: false, provisorio: out.totalMl != null, provisorioMotivos: out.totalMl != null ? ["conta estimada: o pagamento no Mercado Pago ainda não foi lido"] : [] };
  }
  const k = contaPeloMl(pags, lanc);
  // Etiqueta de devolução: a cobrada no faturamento; enquanto não aparece, a digitada pela equipe na devolução.
  // v1.30.6: sem previsão. A v1.30.2 colocava na conta a etiqueta prevista (mediador ou custo do envio de volta no ML), e
  // isso criou cobrança que o ML não fez (ex.: venda cancelada pelo ML em 19/11, preço 436,94: -123,30 de etiqueta
  // "prevista" e total 0,00 no ML). A conta usa só o que o ML cobrou; o faturamento é relido na conferência e todo dia.
  const etiqueta = k.etiqueta ?? freteDevolucao;
  const etiquetaOrigem = k.etiqueta != null ? "faturamento" : freteDevolucao != null ? "devolucao_manual" : null;
  const totalMl = k.total - (k.etiqueta == null ? freteDevolucao ?? 0 : 0);
  const outrosCreditos = Math.max(k.outrosCreditos, dev?.recuperado_centavos ?? 0);
  const resultado = totalMl + outrosCreditos - (v.custoConta ?? 0) - outrosDevolucao;
  const motivos: string[] = [];
  if (k.liberado !== true) motivos.push("o dinheiro da venda ainda não foi liberado pelo ML");
  if (!c.fat_venda_em) motivos.push("o faturamento desta venda ainda não foi lido");
  const devAberta = dev != null && DEVOLUCAO_ABERTA.has(dev.status);
  if (devAberta) motivos.push("devolução em andamento: o ML ainda pode cobrar a etiqueta ou devolver tarifas");
  if (k.etiqueta == null && freteDevolucao != null) motivos.push("etiqueta de devolução digitada pela equipe, ainda não cobrada no faturamento");
  return {
    ...out,
    oficial: true, provisorio: motivos.length > 0, provisorioMotivos: motivos, faturamentoVendaEm: c.fat_venda_em ?? null,
    preco: reais(k.preco), tarifa: reais(k.tarifa + k.outrasCobrancas),
    freteIda: reais(k.envio), freteCobrado: null,
    etiqueta: reais(etiqueta), etiquetaOrigem,
    envios: reais(k.envio + (etiqueta ?? 0)),
    cancelamentos: reais(k.cancelamentos),
    cancelProduto: k.produtoDevolvido ? reais(k.produtoDevolvido) : null,
    freteCompradorDevolvido: k.freteCompradorDevolvido ? reais(k.freteCompradorDevolvido) : null,
    tarifaCancelada: k.tarifaCancelada ? reais(k.tarifaCancelada) : null, tarifaCanceladaOrigem: k.tarifaCancelada ? "mercado_livre" : null,
    envioCancelado: k.envioCancelado ? reais(k.envioCancelado) : null, envioCanceladoOrigem: k.envioCancelado ? "mercado_livre" : null,
    tarifasCanceladas: null,
    creditos: reais(k.tarifaCancelada + k.envioCancelado + outrosCreditos),
    outrosCreditos: reais(outrosCreditos), outrosCreditosOrigem: k.outrosCreditos >= (dev?.recuperado_centavos ?? 0) ? "faturamento" : "devolucao",
    reembolso: reais(k.produtoDevolvido + k.freteCompradorDevolvido),
    reembolsoCobertoMl: k.reembolsoCoberto ? reais(k.reembolsoCoberto) : null,
    tarifaRecobrada: k.tarifaRecobrada ? reais(k.tarifaRecobrada) : null,
    naoReconhecidos: k.naoReconhecidos, etiquetaDigitada: reais(freteDevolucao), etiquetaCobrada: reais(k.etiqueta),
    totalMl: reais(totalMl), resultado: reais(resultado),
    pagamentoStatus: k.status ?? out.pagamentoStatus,
    liberado: k.liberado ?? out.liberado, liberacaoEm: k.liberacao ?? out.liberacaoEm,
  };
}

export interface EdicaoConta {
  custoProduto?: number | null;
  pendencia?: PendenciaMl;
  pendenciaObs?: string | null;
  reputacaoAfetada?: boolean | null;
  etiquetaPrevista?: number | null;
}

export function editarConta(ocId: number, e: EdicaoConta, autor: string): any {
  const existe = db.prepare("SELECT 1 FROM conta_venda WHERE ocorrencia_id = ?").get(ocId);
  if (!existe) db.prepare("INSERT INTO conta_venda (ocorrencia_id) VALUES (?)").run(ocId);
  const sets: string[] = []; const args: unknown[] = []; const notas: string[] = [];
  const c = (v: number | null | undefined) => (v == null ? null : Math.round(v * 100));
  if (e.custoProduto !== undefined) {
    if (e.custoProduto == null) {
      // Apagar o valor digitado volta a usar o custo do Tiny (quando houver)
      sets.push("custo_produto_centavos = custo_tiny_centavos", "custo_origem = CASE WHEN custo_tiny_centavos IS NULL THEN NULL ELSE 'tiny' END");
      notas.push("Custo do produto digitado foi removido; a conta volta a usar o custo do Tiny, quando houver.");
    } else {
      sets.push("custo_produto_centavos = ?", "custo_origem = 'manual'"); args.push(c(e.custoProduto));
      notas.push(`Custo do produto na conta da venda: R$ ${e.custoProduto.toFixed(2).replace(".", ",")} (digitado pela equipe).`);
    }
  }
  if (e.etiquetaPrevista !== undefined) { sets.push("etiqueta_prevista_centavos = ?"); args.push(c(e.etiquetaPrevista)); notas.push("Etiqueta de devolução prevista ajustada."); }
  if (e.pendencia !== undefined) { sets.push("pendencia_ml = ?", "pendencia_em = datetime('now')"); args.push(e.pendencia); notas.push(`Pendência com o ML: ${PENDENCIAS_ML[e.pendencia]}.`); }
  if (e.pendenciaObs !== undefined) { sets.push("pendencia_obs = ?"); args.push(e.pendenciaObs?.trim() || null); }
  if (e.reputacaoAfetada !== undefined) { sets.push("reputacao_afetada = ?", "reputacao_origem = 'manual'"); args.push(e.reputacaoAfetada == null ? null : e.reputacaoAfetada ? 1 : 0); notas.push(e.reputacaoAfetada ? "Reputação afetada." : "Reputação não afetada."); }
  if (!sets.length) return contaDa(ocId);
  args.push(ocId);
  db.transaction(() => {
    db.prepare(`UPDATE conta_venda SET ${sets.join(", ")} WHERE ocorrencia_id = ?`).run(...args);
    for (const t of notas) db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)").run(ocId, t, autor);
    db.prepare("UPDATE ocorrencias SET atualizado_em = datetime('now') WHERE id = ?").run(ocId);
  })();
  return contaDa(ocId);
}

/** v1.21.4: diagnóstico. Para cada venda do ML com reembolso, lê no Mercado Pago o que foi estornado de tarifa e de
 *  envio e conta em quantas o frete de ida voltou. Grava o que achou na conta da venda. */
export async function diagnosticoEstornos(max = 60) {
  const linhas = db.prepare(
    `SELECT o.id, o.protocolo, o.pedido, c.tarifa_centavos, c.frete_ida_centavos, c.reembolso_centavos, c.preco_centavos
     FROM conta_venda c JOIN ocorrencias o ON o.id = c.ocorrencia_id
     WHERE c.reembolso_centavos > 0 AND o.pedido IS NOT NULL ORDER BY o.id DESC LIMIT ?`,
  ).all(max) as any[];
  const casos: any[] = [];
  const resumo = { vendas: linhas.length, frete_estornado: 0, frete_nao_estornado: 0, tarifa_estornada: 0, sem_dado: 0 };
  for (const l of linhas) {
    const caso: any = { protocolo: l.protocolo, pedido: l.pedido, tarifa: reais(l.tarifa_centavos), frete_ida: reais(l.frete_ida_centavos), reembolso: reais(l.reembolso_centavos) };
    try {
      const ped = await ml(`/orders/${encodeURIComponent(l.pedido)}`);
      const pagId = (Array.isArray(ped?.payments) ? ped.payments : []).find((p: any) => p?.id)?.id;
      if (!pagId) throw new Error("pedido sem pagamento");
      const pag = await pagamentoMp(String(pagId));
      const est = estornosDoPagamento(pag);
      caso.cobrancas = (Array.isArray(pag?.charges_details) ? pag.charges_details : []).map((ch: any) => ({
        nome: ch?.name ?? null, tipo: ch?.type ?? null, de: ch?.accounts?.from ?? null, valor: ch?.amounts?.original ?? null, estornado: ch?.amounts?.refunded ?? null,
      }));
      caso.tarifa_estornada = reais(est.tarifa); caso.envio_estornado = reais(est.envio);
      if (!est.cobrancas) { resumo.sem_dado++; caso.situacao = "Mercado Pago sem cobranças de tarifa/envio"; }
      else {
        if ((est.tarifa ?? 0) > 0) resumo.tarifa_estornada++;
        if ((est.envio ?? 0) > 0) { resumo.frete_estornado++; caso.situacao = "frete de ida estornado"; }
        else { resumo.frete_nao_estornado++; caso.situacao = "frete de ida não estornado"; }
        db.prepare("UPDATE conta_venda SET estorno_tarifa_pag_centavos = ?, estorno_envio_pag_centavos = ? WHERE ocorrencia_id = ?").run(est.tarifa, est.envio, l.id);
      }
    } catch (e: any) {
      resumo.sem_dado++;
      caso.situacao = "erro"; caso.erro = e?.message ?? String(e); caso.status = e?.status ?? null;
    }
    casos.push(caso);
  }
  return { versao: config.version, consultado_em: new Date().toISOString(), resumo, casos };
}
