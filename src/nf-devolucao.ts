// v1.30.0: nota fiscal de entrada da devolução, montada pela Central no Tiny e deixada para revisão (não emite na SEFAZ).
// Só as unidades que voltaram fisicamente (boas, com defeito ou ainda a conferir), com o valor da nota de venda.
import { config } from "./config.js";
import { db } from "./db.js";
import { idPedidoTiny } from "./custo.js";
import { estadosDe, unidadesDoPedido, type Unidade } from "./devolucoes.js";
import { MlErro } from "./ml-api.js";
import { idNotaDoPedido, incluirNotaFiscal, obterNotaFiscal, type NotaVenda } from "./tiny.js";

export interface NotaEntrada { id: string; numero: string | null; em: string; por: string; qtd: number; unidades: string[] }

export function notaEntradaDe(json: string | null): NotaEntrada | null {
  try { const v = json ? JSON.parse(json) : null; return v && typeof v === "object" && v.id ? v : null; } catch { return null; }
}

/** Unidades que voltaram fisicamente: todas menos as que ficaram com o comprador e as que não voltaram. */
export function unidadesQueVoltaram(unidades: Unidade[], estados: Record<string, string>): Unidade[] {
  return unidades.filter((u) => estados[u.chave] !== "nao_devolvida" && estados[u.chave] !== "nao_voltou");
}

const hoje = () => new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });

/** Monta a nota de entrada a partir da nota de venda. Lança se alguma unidade não está na nota de venda (ex.: kit). */
export function montarNotaDevolucao(venda: NotaVenda, voltaram: Unidade[], ref: { protocolo: string; pedido: string }): any {
  const porCodigo = new Map<string, number>();
  for (const u of voltaram) { const k = (u.sku ?? "").trim().toUpperCase(); porCodigo.set(k, (porCodigo.get(k) ?? 0) + 1); }
  const itens: any[] = [];
  const fora: string[] = [];
  for (const [codigo, qtd] of porCodigo) {
    const it = venda.itens.find((i) => (i.codigo ?? "").trim().toUpperCase() === codigo && codigo !== "");
    if (!it) { fora.push(codigo || "item sem código"); continue; }
    if (qtd > it.quantidade) throw new MlErro(409, `Voltaram ${qtd} un. de ${codigo}, mas a nota de venda tem ${it.quantidade}. Confira as unidades.`);
    itens.push({ item: {
      ...(it.id_produto ? { id_produto: it.id_produto } : {}), codigo: it.codigo, descricao: it.descricao, unidade: it.unidade,
      quantidade: String(qtd), valor_unitario: it.valor_unitario.toFixed(2), tipo: "P",
      ...(it.ncm ? { ncm: it.ncm } : {}), ...(it.origem ? { origem: it.origem } : {}),
    } });
  }
  if (fora.length) throw new MlErro(409, `Não achei na nota de venda: ${fora.join(", ")} (kit ou código diferente). Faça esta nota direto no Tiny.`);
  if (!itens.length) throw new MlErro(400, "Nenhuma unidade voltou. Marque os itens da devolução primeiro.");
  if (!venda.cliente.nome) throw new MlErro(409, "A nota de venda não tem o nome do cliente.");
  return { nota_fiscal: {
    tipo: "E",
    ...(config.tinyNaturezaDevolucaoId ? { id_natureza_operacao: config.tinyNaturezaDevolucaoId } : { natureza_operacao: config.tinyNaturezaDevolucao }),
    finalidade: "4", // devolução de mercadoria
    ...(venda.chave ? { refNFe: venda.chave } : {}),
    data_emissao: hoje(), data_entrada_saida: hoje(),
    frete_por_conta: "R",
    cliente: { ...venda.cliente, atualizar_cliente: "N" },
    itens,
    numero_pedido_ecommerce: ref.pedido,
    obs: `Devolução ML ${ref.protocolo}, ref. NF ${venda.numero ?? venda.id}`.slice(0, 100),
  } };
}

/** Cria a nota de entrada no Tiny (fica para revisão e emissão lá). Uma por devolução. */
export async function criarNotaDevolucao(ocId: number, autor: string): Promise<NotaEntrada> {
  if (!config.tinyToken) throw new MlErro(409, "Integração com o Tiny desligada (falta TINY_TOKEN).");
  const d = db.prepare("SELECT id, itens_json, nf_entrada_json FROM devolucoes WHERE ocorrencia_id = ?").get(ocId) as any | undefined;
  if (!d) throw new MlErro(404, "Esta ocorrência não tem devolução.");
  const ja = notaEntradaDe(d.nf_entrada_json);
  if (ja) throw new MlErro(409, `A nota de entrada já foi criada no Tiny (nº ${ja.numero ?? ja.id}).`);
  const o = db.prepare("SELECT protocolo, pedido FROM ocorrencias WHERE id = ?").get(ocId) as { protocolo: string; pedido: string };
  const voltaram = unidadesQueVoltaram(unidadesDoPedido(ocId), estadosDe(d.itens_json));
  if (!voltaram.length) throw new MlErro(400, "Sem itens do Tiny ou nenhuma unidade voltou. Busque o custo no Tiny e marque os itens da devolução.");
  const idPedido = await idPedidoTiny(ocId);
  if (!idPedido) throw new MlErro(409, "Pedido não encontrado no Tiny.");
  const idNota = await idNotaDoPedido(idPedido);
  if (!idNota) throw new MlErro(409, "O pedido no Tiny ainda não tem nota fiscal de venda.");
  const venda = await obterNotaFiscal(idNota);
  if (!venda) throw new MlErro(409, "Não consegui ler a nota de venda no Tiny.");
  if (!venda.chave) throw new MlErro(409, `A nota de venda nº ${venda.numero ?? idNota} não tem chave de acesso (não foi autorizada?).`);
  const nota = montarNotaDevolucao(venda, voltaram, o);
  const r = await incluirNotaFiscal(nota);
  const reg: NotaEntrada = { id: r.id, numero: r.numero, em: new Date().toISOString(), por: autor, qtd: voltaram.length, unidades: voltaram.map((u) => u.chave) };
  db.prepare("UPDATE devolucoes SET nf_entrada_json = ? WHERE id = ?").run(JSON.stringify(reg), d.id);
  db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?,?,0,?)")
    .run(ocId, `Nota fiscal de entrada (devolução) criada no Tiny: nº ${r.numero ?? r.id}, ${voltaram.length} un., referente à NF ${venda.numero ?? idNota}. Falta revisar e emitir no Tiny.`, autor);
  return reg;
}
