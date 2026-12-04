import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// v1.29.0: devolução parcial (o comprador fica com parte das unidades)
process.env.TINY_TOKEN = "token-de-teste";
const fetchReal = globalThis.fetch;
const json = (retorno: unknown) => new Response(JSON.stringify({ retorno }), { headers: { "content-type": "application/json" } });
const lancamentos: any[] = [];
vi.stubGlobal("fetch", async (entrada: any, init?: any) => {
  const url = new URL(String(entrada instanceof URL ? entrada.href : entrada?.url ?? entrada));
  if (url.hostname === "api.tiny.com.br") {
    const ep = url.pathname.split("/").pop()!;
    if (ep === "produto.atualizar.estoque.php") {
      expect(init?.method).toBe("POST");
      const corpo = new URLSearchParams(String(init.body));
      lancamentos.push(JSON.parse(corpo.get("estoque")!).estoque);
      return json({ status: "OK", registros: [{ registro: { sequencia: "1", status: "OK", id: "1", saldoEstoque: 9 } }] });
    }
    if (ep === "produtos.pesquisa.php" && url.searchParams.get("pesquisa") === "SEM-ID")
      return json({ status: "OK", produtos: [{ produto: { id: "88", codigo: "SEM-ID-2" } }, { produto: { id: "99", codigo: "sem-id" } }] });
    return json({ status: "Erro", erros: [{ erro: "A consulta não retornou registros" }] });
  }
  if (url.hostname !== "127.0.0.1") throw new Error("fetch inesperado: " + url.href);
  return fetchReal(entrada, init);
});

const { db } = await import("../src/db.js");
const { contaDa } = await import("../src/conta.js");
const { quantidades, sugestaoDeItens, devolucaoDa, atualizarDevolucao, unidadesDoPedido } = await import("../src/devolucoes.js");
const { subir } = await import("./ajuda.js");
type Servidor = Awaited<ReturnType<typeof subir>>;

let s: Servidor;
beforeAll(async () => { s = await subir(); });
afterAll(async () => { await s.fechar(); vi.unstubAllGlobals(); });

let n = 0;
function caso(itens: any[], dev: { qtd?: number; total?: number; subtype?: string } = {}) {
  const p = `MCS-PARC-${++n}`;
  const id = Number(db.prepare(
    `INSERT INTO ocorrencias (protocolo, canal, pedido, tipo, descricao, nome, email, origem, ml_claim_id)
     VALUES (?, 'mercado_livre', ?, 'defeito', 'x', 'Comprador', '', 'ml', ?)`,
  ).run(p, `2000888${n}`, `PA${n}`).lastInsertRowid);
  const custo = Math.round(itens.reduce((t, i) => t + (i.unitario ?? 0) * i.qtd, 0) * 100);
  db.prepare("INSERT INTO conta_venda (ocorrencia_id, preco_centavos, tarifa_centavos, custo_tiny_json, custo_produto_centavos, custo_origem) VALUES (?, 10797, 1500, ?, ?, 'tiny')")
    .run(id, JSON.stringify(itens), custo);
  db.prepare("INSERT INTO devolucoes (ocorrencia_id, status, ml_subtype, qtd_ml, qtd_ml_total) VALUES (?, 'recebida', ?, ?, ?)")
    .run(id, dev.subtype ?? "return_partial", dev.qtd ?? null, dev.total ?? null);
  return { id, protocolo: p };
}
const SENSOR = [{ sku: "13598773-S", titulo: "Sensor TPMS GM 1359", qtd: 3, unitario: 12.18, total: 36.54, id: "77" }];

describe("devolução parcial", () => {
  it("lê do ML quantas unidades voltam e de quantas", () => {
    expect(quantidades({ orders: [{ order_id: 1, return_quantity: 2, total_quantity: 3 }] })).toEqual({ qtdDevolvida: 2, qtdTotal: 3 });
    expect(quantidades({})).toEqual({ qtdDevolvida: null, qtdTotal: null });
  });

  it("sugere as unidades: parcial de um produto só, total, entrega, e nada quando não dá para saber", () => {
    const un = [1, 2, 3].map((i) => ({ chave: `S#${i}`, sku: "S", titulo: null, kit: null, custo: 1 }));
    expect(Object.values(sugestaoDeItens(un, { qtd_ml: 2, qtd_ml_total: 3 })!.estados)).toEqual(["devolvida", "devolvida", "nao_devolvida"]);
    expect(Object.values(sugestaoDeItens(un, { ml_subtype: "return_total" })!.estados)).toEqual(["devolvida", "devolvida", "devolvida"]);
    expect(Object.values(sugestaoDeItens(un, { origem: "entrega" })!.estados)).toEqual(["devolvida", "devolvida", "devolvida"]);
    expect(sugestaoDeItens(un, { ml_subtype: "return_partial" })).toBeNull();
    const kit = un.map((u) => ({ ...u, kit: "KIT" }));
    expect(sugestaoDeItens(kit, { qtd_ml: 1, qtd_ml_total: 2 })).toBeNull();
  });

  it("pré-marca os itens uma vez pela quantidade do ML, e a equipe pode mudar", () => {
    const o = caso(SENSOR, { qtd: 2, total: 3 });
    let d = devolucaoDa(o.id);
    expect(d.unidades.map((u: any) => u.estado)).toEqual(["devolvida", "devolvida", "nao_devolvida"]);
    expect(d.preMarcado).toBe("o comprador devolve 2 de 3 un.");
    const ev = db.prepare("SELECT texto FROM eventos WHERE ocorrencia_id = ? ORDER BY id DESC").get(o.id) as { texto: string };
    expect(ev.texto).toMatch(/pré-marcados/);
    atualizarDevolucao(o.id, { unidades: { "13598773-S#1": "devolvida", "13598773-S#2": "nao_devolvida", "13598773-S#3": "nao_devolvida" } }, "Ana");
    d = devolucaoDa(o.id);
    expect(d.unidades.map((u: any) => u.estado)).toEqual(["devolvida", "nao_devolvida", "nao_devolvida"]);
  });

  it("unidade que ficou com o comprador e foi paga não é custo da devolução (v1.30.5); as que voltaram boas também não", () => {
    const o = caso(SENSOR, { qtd: 2, total: 3 });
    devolucaoDa(o.id);
    atualizarDevolucao(o.id, { unidades: { "13598773-S#1": "ok", "13598773-S#2": "ok", "13598773-S#3": "nao_devolvida" } }, "Ana");
    expect(contaDa(o.id)).toMatchObject({ custoConta: 0, custoFicou: 0, custoFicouProduto: 12.18, ficouPago: true, ficouQtd: 1, perdaParcial: 0, custoNota: "1 un. ficaram com o comprador (venda paga)" });
    // uma das devolvidas com defeito: só a perda
    atualizarDevolucao(o.id, { unidades: { "13598773-S#1": "defeito", "13598773-S#2": "ok", "13598773-S#3": "nao_devolvida" } }, "Ana");
    expect(contaDa(o.id)).toMatchObject({ custoConta: 12.18, custoFicou: 0, perdaParcial: 12.18 });
  });

  it("unidade que ficou com o comprador entra como custo quando o ML devolveu o preço inteiro (ficou sem pagar)", () => {
    const o = caso(SENSOR, { qtd: 2, total: 3 });
    devolucaoDa(o.id);
    db.prepare("UPDATE conta_venda SET reembolso_centavos = 10797, pagamento_status = 'refunded' WHERE ocorrencia_id = ?").run(o.id);
    atualizarDevolucao(o.id, { unidades: { "13598773-S#1": "ok", "13598773-S#2": "ok", "13598773-S#3": "nao_devolvida" } }, "Ana");
    expect(contaDa(o.id)).toMatchObject({ custoConta: 12.18, custoFicou: 12.18, ficouPago: false, custoNota: "1 un. ficaram com o comprador sem pagar" });
  });

  it("lança no Tiny a entrada das unidades boas, uma vez só", async () => {
    const o = caso(SENSOR, { qtd: 2, total: 3 });
    devolucaoDa(o.id);
    atualizarDevolucao(o.id, { unidades: { "13598773-S#1": "ok", "13598773-S#2": "defeito", "13598773-S#3": "nao_devolvida" } }, "Ana");
    expect(devolucaoDa(o.id).paraEstoque).toBe(1);
    lancamentos.length = 0;
    const r = await s.painel("POST", `/ocorrencias/${o.protocolo}/devolucao/estoque`);
    expect(r.status).toBe(200);
    expect(lancamentos).toEqual([expect.objectContaining({ idProduto: "77", tipo: "E", quantidade: "1" })]);
    const d = devolucaoDa(o.id);
    expect(d).toMatchObject({ paraEstoque: 0, estoqueLancado: 1 });
    expect(d.unidades[0].estoqueEm).toBeTruthy();
    expect((await s.painel("POST", `/ocorrencias/${o.protocolo}/devolucao/estoque`)).status).toBe(400);
    expect(lancamentos).toHaveLength(1);
  });

  it("sem id gravado, acha o produto no Tiny pelo código exato; pedido de uma unidade usa a conferência do produto", async () => {
    const o = caso([{ sku: "SEM-ID", titulo: "Peça", qtd: 1, unitario: 5, total: 5 }], { subtype: "return_total" });
    atualizarDevolucao(o.id, { conferencia: "ok" }, "Ana");
    expect(unidadesDoPedido(o.id)).toHaveLength(1);
    expect(devolucaoDa(o.id).paraEstoque).toBe(1);
    lancamentos.length = 0;
    expect((await s.painel("POST", `/ocorrencias/${o.protocolo}/devolucao/estoque`)).status).toBe(200);
    expect(lancamentos[0]).toMatchObject({ idProduto: "99", quantidade: "1" });
  });
});
