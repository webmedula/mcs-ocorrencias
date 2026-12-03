import { config } from "./config.js";
import { chaveSku, custosDaFicha } from "./analytics.js";

export type TinyResultado =
  | { status: "desligado" }
  | { status: "nao_encontrado" }
  | { status: "erro"; detalhe: string }
  | {
      status: "encontrado";
      pedido: {
        id: string;
        numero: string;
        numeroEcommerce: string;
        data: string;
        cliente: string;
        valor: string;
        situacao: string;
      };
    };

/** Chamada à API v2. Devolve `retorno`, ou null quando o Tiny diz que não há registros. */
async function chamar(endpoint: string, params: Record<string, string>, metodo: "GET" | "POST" = "GET"): Promise<any | null> {
  const url = new URL(`${config.tinyBaseUrl}/${endpoint}`);
  const corpo = new URLSearchParams({ token: config.tinyToken, formato: "json", ...params });
  if (metodo === "GET") for (const [k, v] of corpo) url.searchParams.set(k, v);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    // v1.29.0: POST para gravar (entrada de estoque), com os parâmetros no corpo
    const res = metodo === "POST"
      ? await fetch(url, { method: "POST", body: corpo, headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: ctrl.signal })
      : await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json: any = await res.json();
    const retorno = json?.retorno;
    if (retorno?.status !== "OK") {
      // Tiny devolve erro "A consulta não retornou registros" quando não há resultado.
      const erros = JSON.stringify(retorno?.erros ?? "");
      if (/n[aã]o retornou registros/i.test(erros)) return null;
      throw new Error(erros || "resposta inesperada do Tiny");
    }
    return retorno;
  } finally {
    clearTimeout(timer);
  }
}

async function pesquisar(param: "numeroEcommerce" | "numero", valor: string) {
  const retorno = await chamar("pedidos.pesquisa.php", { [param]: valor });
  const lista: any[] = retorno?.pedidos ?? [];
  return lista.length ? lista[0].pedido : null;
}

/** Busca o pedido no Tiny. Nunca lança: qualquer falha vira status "erro". */
export async function buscarPedido(numeroPedido: string): Promise<TinyResultado> {
  if (!config.tinyToken) return { status: "desligado" };
  try {
    // Pedidos de marketplace costumam ficar em "numero_ecommerce"; tenta ele primeiro.
    const p =
      (await pesquisar("numeroEcommerce", numeroPedido)) ??
      (await pesquisar("numero", numeroPedido));
    if (!p) return { status: "nao_encontrado" };
    return {
      status: "encontrado",
      pedido: {
        id: String(p.id ?? ""),
        numero: String(p.numero ?? ""),
        numeroEcommerce: String(p.numero_ecommerce ?? ""),
        data: String(p.data_pedido ?? ""),
        cliente: String(p.nome ?? ""),
        valor: String(p.valor ?? ""),
        situacao: String(p.situacao ?? ""),
      },
    };
  } catch (e: any) {
    return { status: "erro", detalhe: String(e?.message ?? e) };
  }
}

/** v1.26.3: pedido do Mercado Livre no Tiny. O Tiny guarda em numero_ecommerce o número da venda, o do carrinho (pack)
 *  quando a compra é de carrinho, ou "S" + o número do envio em alguns pedidos (visto no tiny-pedidos-nf). Tenta os três. */
export async function buscarPedidoMl(pedido: string, carrinho?: string | null, envio?: string | null): Promise<TinyResultado> {
  return (await buscarPedidoMlDetalhado(pedido, carrinho, envio)).resultado;
}

/** v1.27.1: a mesma busca, dizendo por quais números procurou (para o botão "Procurar de novo no Tiny"). */
export async function buscarPedidoMlDetalhado(pedido: string, carrinho?: string | null, envio?: string | null): Promise<{ resultado: TinyResultado; tentativas: string[] }> {
  const tentativas = [pedido];
  const t = await buscarPedido(pedido);
  if (t.status !== "nao_encontrado") return { resultado: t, tentativas };
  for (const alt of [carrinho, envio ? `S${envio}` : null]) {
    if (!alt || tentativas.includes(alt)) continue;
    tentativas.push(alt);
    const t2 = await buscarPedido(alt);
    if (t2.status !== "nao_encontrado") return { resultado: t2, tentativas };
  }
  return { resultado: t, tentativas };
}

// ---------- Produtos do pedido (v1.7.0) ----------
const MAX_ITENS = 5;
const num = (v: unknown) => {
  const n = Number(String(v ?? "").replace(",", "."));
  return Number.isFinite(n) && String(v ?? "").trim() !== "" ? n : null;
};

/** Primeira imagem do cadastro do produto: anexo (guardado no próprio Tiny) ou imagem externa. */
function primeiraImagem(produto: any): string | null {
  const anexos: any[] = Array.isArray(produto?.anexos) ? produto.anexos : [];
  const externas: any[] = Array.isArray(produto?.imagens_externas) ? produto.imagens_externas : [];
  const url = anexos.map((a) => a?.anexo).find((u) => typeof u === "string" && u)
    ?? externas.map((e) => e?.imagem_externa?.url).find((u) => typeof u === "string" && u);
  return url ?? null;
}

async function obterProduto(id: string): Promise<any | null> {
  const r = await chamar("produto.obter.php", { id });
  return r?.produto ?? null;
}

export interface ItemTiny {
  id_produto: string | null; titulo: string | null; sku: string | null; qtd: number | null; preco: number | null;
  variacao: string | null; imagem: string | null;
}

/**
 * Itens do pedido com a imagem do cadastro do produto (a variação sem foto usa a do produto pai).
 * Lança em caso de falha (quem chama tenta de novo depois); pedido sem itens devolve [].
 */
export async function itensDoPedido(idPedido: string): Promise<ItemTiny[]> {
  if (!config.tinyToken || !idPedido) return [];
  const r = await chamar("pedido.obter.php", { id: idPedido });
  const itens: any[] = (r?.pedido?.itens ?? []).map((x: any) => x?.item ?? x).slice(0, MAX_ITENS);
  const out: ItemTiny[] = [];
  for (const it of itens) {
    const idProduto = it?.id_produto != null && String(it.id_produto) !== "" ? String(it.id_produto) : null;
    let imagem: string | null = null;
    let variacao: string | null = null;
    if (idProduto) {
      try {
        const p = await obterProduto(idProduto);
        imagem = primeiraImagem(p);
        const grade = p?.grade && typeof p.grade === "object" ? Object.values(p.grade).filter((v) => typeof v === "string" && v).join(" / ") : "";
        variacao = grade || null;
        const pai = p?.idProdutoPai ?? p?.id_produto_pai;
        if (!imagem && pai && String(pai) !== "0") imagem = primeiraImagem(await obterProduto(String(pai)));
      } catch (e: any) {
        console.error(`[tiny] produto ${idProduto}: ${e?.message}`);
      }
    }
    out.push({
      id_produto: idProduto,
      titulo: it?.descricao ? String(it.descricao) : null,
      sku: it?.codigo ? String(it.codigo) : null,
      qtd: num(it?.quantidade),
      preco: num(it?.valor_unitario),
      variacao,
      imagem,
    });
  }
  return out;
}

// ---------- Custo dos produtos do pedido (v1.10.0) ----------
// O mesmo "Custo produtos" do relatório de custos do e-commerce do Tiny: custo do cadastro × quantidade.
const CACHE_CUSTO_MS = 6 * 60 * 60 * 1000;
const cacheProduto = new Map<string, { em: number; p: any }>();
async function produtoComCache(id: string): Promise<any | null> {
  const c = cacheProduto.get(id);
  if (c && Date.now() - c.em < CACHE_CUSTO_MS) return c.p;
  const p = await obterProduto(id);
  cacheProduto.set(id, { em: Date.now(), p });
  return p;
}
export const limparCacheCusto = () => cacheProduto.clear();

/** Custo unitário lido do cadastro: preço de custo (ou custo médio, com TINY_CUSTO=medio), com o outro de reserva. */
export function custoDoCadastro(p: any, preferir: "custo" | "medio" = config.tinyCusto): number | null {
  const custo = num(p?.preco_custo), medio = num(p?.preco_custo_medio);
  const ordem = preferir === "medio" ? [medio, custo] : [custo, medio];
  return ordem.find((v) => v != null && v > 0) ?? null;
}

/** Custo unitário de um produto: kit soma os componentes; variação sem custo usa o do produto pai. */
async function custoUnitario(id: string, nivel = 0): Promise<number | null> {
  const p = await produtoComCache(id);
  if (!p) return null;
  const kit: any[] = Array.isArray(p.kit) ? p.kit.map((k: any) => k?.item ?? k) : [];
  if (String(p.classe_produto ?? "").toUpperCase() === "K" && kit.length && nivel < 2) {
    let total = 0;
    for (const k of kit) {
      const idc = k?.id_produto != null ? String(k.id_produto) : "";
      const qtd = num(k?.quantidade) ?? 1;
      const cu = idc ? await custoUnitario(idc, nivel + 1) : null;
      if (cu == null) return custoDoCadastro(p); // componente sem custo: tenta o custo do próprio kit
      total += cu * qtd;
    }
    return total;
  }
  const proprio = custoDoCadastro(p);
  if (proprio != null) return proprio;
  const pai = p.idProdutoPai ?? p.id_produto_pai;
  return pai && String(pai) !== "0" && nivel < 2 ? custoUnitario(String(pai), nivel + 1) : null;
}

/** Componente de um kit, já multiplicado pela quantidade do item no pedido (v1.20.0). */
export interface ComponenteKit { sku: string | null; titulo: string | null; qtd: number; unitario: number | null; id?: string | null }
/** `origem: "ficha"` quando o custo veio da ficha de lucro do ml-analytics (sem o campo, veio do Tiny). */
export interface CustoItem {
  sku: string | null; titulo: string | null; qtd: number; unitario: number | null; total: number | null; origem?: "ficha";
  componentes?: ComponenteKit[];
  /** v1.29.0: id do produto no Tiny, para lançar a entrada no estoque quando a unidade volta boa */
  id?: string | null;
}

/** Componentes do kit no cadastro do Tiny (v1.20.0), para conferir a devolução unidade por unidade. Kit sem componentes devolve []. */
async function componentesDoKit(id: string, qtdItem: number): Promise<ComponenteKit[]> {
  const p = await produtoComCache(id);
  if (!p || String(p.classe_produto ?? "").toUpperCase() !== "K") return [];
  const kit: any[] = Array.isArray(p.kit) ? p.kit.map((k: any) => k?.item ?? k) : [];
  const out: ComponenteKit[] = [];
  for (const k of kit.slice(0, 10)) {
    const idc = k?.id_produto != null && String(k.id_produto) !== "" ? String(k.id_produto) : null;
    const comp = idc ? await produtoComCache(idc).catch(() => null) : null;
    const cu = idc ? await custoUnitario(idc, 1).catch(() => null) : null;
    out.push({
      sku: comp?.codigo ? String(comp.codigo) : k?.codigo ? String(k.codigo) : null,
      titulo: comp?.nome ? String(comp.nome) : k?.descricao ? String(k.descricao) : null,
      qtd: (num(k?.quantidade) ?? 1) * qtdItem,
      unitario: cu == null ? null : Math.round(cu * 100) / 100,
      id: idc,
    });
  }
  return out;
}
export interface CustoPedido { itens: CustoItem[]; total: number | null; faltando: string[] }

/** Custo dos itens do pedido no Tiny, em reais. `total` fica null se algum item não tem custo no cadastro. Lança se o Tiny falhar. */
export async function custosDoPedido(idPedido: string): Promise<CustoPedido> {
  const r = await chamar("pedido.obter.php", { id: idPedido });
  const itens: any[] = (r?.pedido?.itens ?? []).map((x: any) => x?.item ?? x).slice(0, 20);
  const out: CustoItem[] = [];
  const faltando: string[] = [];
  // v1.13.0: o custo da ficha de lucro do ml-analytics vale primeiro (mesmo número das promoções e do Gerente IA)
  const daFicha = await custosDaFicha(itens.map((it) => (it?.codigo ? String(it.codigo) : null)));
  for (const it of itens) {
    const id = it?.id_produto != null && String(it.id_produto) !== "" && String(it.id_produto) !== "0" ? String(it.id_produto) : null;
    const qtd = num(it?.quantidade) ?? 1;
    const ficha = it?.codigo ? daFicha.get(chaveSku(String(it.codigo))) : undefined;
    const unitario = ficha ?? (id ? await custoUnitario(id) : null);
    const nome = it?.codigo ? String(it.codigo) : it?.descricao ? String(it.descricao) : "item sem código";
    if (unitario == null) faltando.push(nome);
    out.push({
      sku: it?.codigo ? String(it.codigo) : null, titulo: it?.descricao ? String(it.descricao) : null, qtd,
      unitario: unitario == null ? null : Math.round(unitario * 100) / 100,
      total: unitario == null ? null : Math.round(unitario * qtd * 100) / 100,
      ...(ficha != null ? { origem: "ficha" as const } : {}),
      id,
    });
    if (id) {
      const comps = await componentesDoKit(id, qtd).catch(() => []);
      if (comps.length) out[out.length - 1].componentes = comps;
    }
  }
  const total = out.length && !faltando.length ? Math.round(out.reduce((t, i) => t + (i.total ?? 0), 0) * 100) / 100 : null;
  return { itens: out, total, faltando };
}

// ---------- Entrada no estoque (v1.29.0) ----------
/** Id do produto no Tiny pelo código (SKU), com o código exato. null se não achar. */
export async function idProdutoPorSku(sku: string): Promise<string | null> {
  const r = await chamar("produtos.pesquisa.php", { pesquisa: sku });
  const lista: any[] = (r?.produtos ?? []).map((x: any) => x?.produto ?? x);
  const alvo = sku.trim().toUpperCase();
  const p = lista.find((x) => String(x?.codigo ?? "").trim().toUpperCase() === alvo);
  return p?.id != null && String(p.id) !== "" ? String(p.id) : null;
}

/** Lança uma entrada (tipo "E") no estoque do produto. Lança erro com a mensagem do Tiny se não gravar. */
export async function lancarEntradaEstoque(idProduto: string, quantidade: number, observacoes: string): Promise<{ saldo: number | null }> {
  const estoque = { estoque: { idProduto, tipo: "E", quantidade: String(quantidade), observacoes: observacoes.slice(0, 200) } };
  const r = await chamar("produto.atualizar.estoque.php", { estoque: JSON.stringify(estoque) }, "POST");
  const reg = (r?.registros ?? []).map((x: any) => x?.registro ?? x)[0];
  if (reg && reg.status && String(reg.status).toUpperCase() !== "OK") throw new Error(JSON.stringify(reg.erros ?? reg));
  return { saldo: num(reg?.saldoEstoque) };
}

// ---------- Nota fiscal de entrada da devolução (v1.30.0) ----------
export interface ItemNota { id_produto: string | null; codigo: string | null; descricao: string; unidade: string; quantidade: number; valor_unitario: number; ncm: string | null; origem: string | null }
export interface NotaVenda { id: string; numero: string | null; chave: string | null; cliente: Record<string, string>; itens: ItemNota[] }

/** Id da nota fiscal (de saída) do pedido no Tiny, ou null se o pedido ainda não tem nota. */
export async function idNotaDoPedido(idPedido: string): Promise<string | null> {
  const r = await chamar("pedido.obter.php", { id: idPedido });
  const id = r?.pedido?.id_nota_fiscal;
  return id != null && String(id) !== "" && String(id) !== "0" ? String(id) : null;
}

const CAMPOS_CLIENTE = ["nome", "tipo_pessoa", "cpf_cnpj", "ie", "rg", "endereco", "numero", "complemento", "bairro", "cep", "cidade", "uf", "pais", "fone", "email"];

/** Nota fiscal no Tiny: chave de acesso, cliente e itens (para montar a devolução). */
export async function obterNotaFiscal(id: string): Promise<NotaVenda | null> {
  const r = await chamar("nota.fiscal.obter.php", { id });
  const n = r?.nota_fiscal;
  if (!n) return null;
  const c = n.cliente ?? {};
  const cliente: Record<string, string> = {};
  for (const k of CAMPOS_CLIENTE) if (c[k] != null && String(c[k]).trim() !== "") cliente[k] = String(c[k]);
  const itens: ItemNota[] = (Array.isArray(n.itens) ? n.itens : []).map((x: any) => x?.item ?? x).map((it: any) => ({
    id_produto: it?.id_produto != null && String(it.id_produto) !== "" && String(it.id_produto) !== "0" ? String(it.id_produto) : null,
    codigo: it?.codigo ? String(it.codigo) : null,
    descricao: String(it?.descricao ?? "Item"),
    unidade: String(it?.unidade || "UN"),
    quantidade: num(it?.quantidade) ?? 0,
    valor_unitario: num(it?.valor_unitario) ?? 0,
    ncm: it?.ncm ? String(it.ncm) : null,
    origem: it?.origem != null && String(it.origem) !== "" ? String(it.origem) : null,
  }));
  const chave = n.chave_acesso ? String(n.chave_acesso).replace(/\D/g, "") : "";
  return { id: String(n.id ?? id), numero: n.numero != null ? String(n.numero) : null, chave: chave.length === 44 ? chave : null, cliente, itens };
}

/** Inclui a nota no Tiny (sem emitir na SEFAZ). Devolve id e número. Lança com a mensagem do Tiny se não incluir. */
export async function incluirNotaFiscal(nota: unknown): Promise<{ id: string; numero: string | null }> {
  const r = await chamar("nota.fiscal.incluir.php", { nota: JSON.stringify(nota) }, "POST");
  const reg = (r?.registros ?? []).map((x: any) => x?.registro ?? x)[0];
  if (!reg || String(reg.status ?? "").toUpperCase() !== "OK" || !reg.id) throw new Error(JSON.stringify(reg?.erros ?? reg ?? "resposta inesperada do Tiny"));
  return { id: String(reg.id), numero: reg.numero != null ? String(reg.numero) : null };
}
