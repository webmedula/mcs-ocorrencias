import { describe, expect, it } from "vitest";
import { db } from "../src/db.js";
import { contaDa, estornosDoPagamento, gravarLancamentos, situacaoDaVenda } from "../src/conta.js";

let n = 0;
function caso(conta: Record<string, unknown>, devolucao?: { status: string; conferencia?: string | null; origem?: string }) {
  const p = `MCS-DESF-${++n}`;
  const id = Number(db.prepare(
    `INSERT INTO ocorrencias (protocolo, canal, pedido, tipo, descricao, nome, email, origem, ml_claim_id)
     VALUES (?, 'mercado_livre', ?, 'defeito', 'x', 'Comprador', '', 'ml', ?)`,
  ).run(p, `3000${n}`, `DF${n}`).lastInsertRowid);
  const cols = Object.keys(conta);
  db.prepare(`INSERT INTO conta_venda (ocorrencia_id, ${cols.join(", ")}) VALUES (?, ${cols.map(() => "?").join(", ")})`).run(id, ...Object.values(conta));
  if (devolucao) {
    db.prepare("INSERT INTO devolucoes (ocorrencia_id, status, conferencia) VALUES (?,?,?)").run(id, devolucao.status, devolucao.conferencia ?? null);
    if (devolucao.origem) db.prepare("UPDATE devolucoes SET origem = ? WHERE ocorrencia_id = ?").run(devolucao.origem, id);
  }
  return id;
}

const pedidoDe = (id: number) => (db.prepare("SELECT pedido FROM ocorrencias WHERE id = ?").get(id) as { pedido: string }).pedido;
const item = (pedido: string, detail: number, tipo: string, descricao: string, valor: number) => ({
  charge_info: { detail_id: detail, transaction_detail: descricao, detail_amount: valor, detail_type: tipo, creation_date_time: "2026-11-04T10:00:00" },
  sales_info: [{ order_id: Number(pedido) }], shipping_info: {}, marketplace_info: { marketplace: "ML" },
});
// MCS-20261026-7HCSAD: preço 40,56, tarifa 4,66, frete 7,45, reembolso 40,56
const CASO = { preco_centavos: 4056, tarifa_centavos: 466, frete_ida_centavos: 745, reembolso_centavos: 4056, pagamento_status: "refunded" };

describe("conta da venda igual ao Recebimento do ML (só dados reais)", () => {
  it("sem cancelamento de tarifa e envio nos dados do ML, eles não entram (preço − tarifa − envio − produto)", () => {
    const id = caso(CASO, { status: "encerrada" });
    const c = contaDa(id);
    expect(c).toMatchObject({ cancelamentos: -40.56, tarifaCancelada: null, envioCancelado: null, totalMl: -12.11 });
  });

  it("com o líquido do pagamento, deduz só o cancelamento da tarifa de venda; o frete de ida não (v1.21.4)", () => {
    const id = caso({ ...CASO, liquido_centavos: 2845 }, { status: "encerrada" });
    expect(contaDa(id)).toMatchObject({ cancelamentos: -35.9, tarifaCancelada: 4.66, envioCancelado: null, tarifaCanceladaOrigem: "pagamento", tarifasCanceladas: null, totalMl: -7.45 });
  });

  it("se o pagamento explica só parte da tarifa, mostra numa linha só", () => {
    const id = caso({ ...CASO, liquido_centavos: 3856 }, { status: "encerrada" });
    expect(contaDa(id)).toMatchObject({ cancelamentos: -38.56, tarifaCancelada: null, envioCancelado: null, tarifasCanceladas: 2, totalMl: -10.11 });
  });

  it("venda 187517559705: igual ao Recebimento devolvido do ML (total −16,88)", () => {
    const id = caso({ preco_centavos: 1900, tarifa_centavos: 228, frete_ida_centavos: 695, etiqueta_prevista_centavos: 993, reembolso_centavos: 1900,
      pagamento_status: "refunded", liquido_centavos: 977, custo_produto_centavos: 1129, custo_origem: "tiny" });
    expect(contaDa(id)).toMatchObject({ cancelamentos: -16.72, tarifaCancelada: 2.28, envioCancelado: null, envios: 16.88, totalMl: -16.88, resultado: -28.17 });
  });

  it("reembolso parcial não usa o líquido (só o que o ML informar no faturamento)", () => {
    const id = caso({ ...CASO, reembolso_centavos: 2000, pagamento_status: "partially_refunded", liquido_centavos: 2845 });
    expect(contaDa(id)).toMatchObject({ cancelamentos: -20, tarifaCancelada: null, envioCancelado: null, tarifasCanceladas: null });
  });

  it("os cancelamentos também podem vir do faturamento (bonificação/cancelamento de tarifa), sem contar duas vezes", () => {
    const id = caso(CASO, { status: "encerrada" });
    gravarLancamentos([
      item(pedidoDe(id), 9100 + id, "BONUS", "Cancelamento de tarifa de venda", 4.66),
      item(pedidoDe(id), 9200 + id, "CHARGE", "Cancelamento de tarifa do Mercado Envios", 7.45),
    ], "2026-11");
    expect(contaDa(id)).toMatchObject({ tarifaCancelada: 4.66, tarifaCanceladaOrigem: "faturamento", envioCancelado: 7.45, totalMl: 0, outrosCreditos: 0 });
  });

  it("estorno lido no Mercado Pago vale mais que a dedução: frete de ida estornado aparece (v1.21.4)", () => {
    const pag = { charges_details: [
      { name: "meli_fee", type: "fee", accounts: { from: "collector" }, amounts: { original: 4.66, refunded: 4.66 } },
      { name: "shp_fulfillment", type: "shipping", accounts: { from: "collector" }, amounts: { original: 7.45, refunded: 7.45 } },
      { name: "financing_fee", type: "fee", accounts: { from: "payer" }, amounts: { original: 3, refunded: 3 } },
    ] };
    const est = estornosDoPagamento(pag);
    expect(est).toEqual({ tarifa: 466, envio: 745, cobrancas: 2 });
    const id = caso({ ...CASO, liquido_centavos: 2845, estorno_tarifa_pag_centavos: est.tarifa, estorno_envio_pag_centavos: est.envio }, { status: "encerrada" });
    expect(contaDa(id)).toMatchObject({ tarifaCancelada: 4.66, envioCancelado: 7.45, envioCanceladoOrigem: "pagamento", totalMl: 0 });
  });

  it("Mercado Pago diz que o frete não foi estornado: só a tarifa", () => {
    const id = caso({ ...CASO, liquido_centavos: 2845, estorno_tarifa_pag_centavos: 466, estorno_envio_pag_centavos: 0 }, { status: "encerrada" });
    expect(contaDa(id)).toMatchObject({ tarifaCancelada: 4.66, envioCancelado: null, totalMl: -7.45 });
  });

  it("juros do parcelamento e cupom não contam como tarifa estornada (MCS-20261125-9TZT34, v1.22.3)", () => {
    const est = estornosDoPagamento({ charges_details: [
      { name: "financing_transfer", type: "fee", accounts: { from: "payer" }, amounts: { original: 20.31, refunded: 20.31 } },
      { name: "financing_fee", type: "fee", accounts: { from: "collector" }, amounts: { original: 20.31, refunded: 20.31 } },
      { name: "mp_financing_1x_fee", type: "fee", accounts: { from: "collector" }, amounts: { original: 0.5, refunded: 0.5 } },
      { name: "mp_processing_fee", type: "fee", accounts: { from: "collector" }, amounts: { original: 3.26, refunded: 3.26 } },
      { name: "ml_sale_fee", type: "fee", accounts: { from: "collector" }, amounts: { original: 20, refunded: 20 } },
      { name: "coupon_fee", type: "coupon", accounts: { from: "collector" }, amounts: { original: 5, refunded: 2.53 } },
    ] });
    expect(est).toEqual({ tarifa: 2376, envio: null, cobrancas: 3 });
    // pagamento só com os juros do parcelamento: sem dado do Mercado Pago (MCS-20261124-VK2KHG)
    expect(estornosDoPagamento({ charges_details: [
      { name: "financing_fee", type: "fee", accounts: { from: "collector" }, amounts: { original: 11.59, refunded: 0 } },
    ] })).toEqual({ tarifa: null, envio: null, cobrancas: 0 });
  });

  it("estorno do envio no Mercado Pago com frete do comprador: só a parte da MCS volta (MCS-20261121-MCNTCZ, v1.22.3)", () => {
    // cobrança de envio 26,64 = 8,65 da MCS + 17,99 pagos pelo comprador; reembolso 72,99 é só o produto
    const id = caso({ preco_centavos: 7299, tarifa_centavos: 605, frete_ida_centavos: 865, reembolso_centavos: 7299, pagamento_status: "refunded",
      estorno_tarifa_pag_centavos: 605, estorno_envio_pag_centavos: 2664 }, { status: "encerrada" });
    expect(contaDa(id)).toMatchObject({ tarifaCancelada: 6.05, envioCancelado: 8.65, envioCanceladoOrigem: "pagamento", totalMl: 0 });
  });

  it("reembolso com o frete do comprador: estorno do envio inteiro volta e o total zera (venda 2000019521434538, v1.24.1)", () => {
    const id = caso({ preco_centavos: 5500, tarifa_centavos: 605, frete_ida_centavos: 865, reembolso_centavos: 7299, pagamento_status: "refunded",
      estorno_tarifa_pag_centavos: 605, estorno_envio_pag_centavos: 2664 }, { status: "encerrada" });
    expect(contaDa(id)).toMatchObject({ cancelProduto: 55, freteCompradorDevolvido: 17.99, tarifaCancelada: 6.05, envioCancelado: 26.64,
      cancelamentos: -40.3, totalMl: 0 });
  });

  it("venda cancelada com reembolso total: o frete de ida também é cancelado (venda 2000019473474248, v1.24.8)", () => {
    const id = caso({ preco_centavos: 2228, tarifa_centavos: 256, frete_ida_centavos: 685, reembolso_centavos: 2228, liquido_centavos: 1972,
      pagamento_status: "refunded", pedido_status: "cancelled", estorno_tarifa_pag_centavos: 256, estorno_envio_pag_centavos: 0 }, { status: "recebida", origem: "entrega" });
    expect(contaDa(id)).toMatchObject({ tarifaCancelada: 2.56, envioCancelado: 6.85, envioCanceladoOrigem: "venda_cancelada", cancelamentos: -12.87, totalMl: 0 });
  });

  it("venda entregue e devolvida por reclamação, cancelada: o ML cobra os dois fretes (venda 2000015841452749, v1.24.9)", () => {
    const id = caso({ preco_centavos: 56900, tarifa_centavos: 5913, frete_ida_centavos: 2705, etiqueta_prevista_centavos: 5410, reembolso_centavos: 56900,
      liquido_centavos: 48282, pagamento_status: "refunded", pedido_status: "cancelled", estorno_tarifa_pag_centavos: 5913, estorno_envio_pag_centavos: 0 },
      { status: "encerrada" });
    expect(contaDa(id)).toMatchObject({ envioCancelado: null, cancelamentos: -509.87, totalMl: -81.15 });
  });

  it("venda normal continua como antes", () => {
    const id = caso({ preco_centavos: 10000, tarifa_centavos: 1000, frete_ida_centavos: 500, custo_produto_centavos: 3000, custo_origem: "tiny" });
    const c = contaDa(id);
    expect(c.totalMl).toBe(85);
    expect(c.resultado).toBe(55);
  });

  it("custo do produto só entra quando o produto não volta ou volta com problema", () => {
    const base = { preco: 10000, reembolso: 10000, pagamentoStatus: "refunded", custo: 3000, custoOrigem: "tiny" };
    expect(situacaoDaVenda({ ...base, devolucao: { status: "em_transito", conferencia: null } }).custoConta).toBeNull();
    expect(situacaoDaVenda({ ...base, devolucao: { status: "conferida", conferencia: "ok" } }).custoConta).toBeNull();
    expect(situacaoDaVenda({ ...base, devolucao: { status: "conferida", conferencia: "danificado" } }).custoConta).toBe(3000);
    expect(situacaoDaVenda({ ...base, devolucao: { status: "nao_entregue", conferencia: null } }).custoConta).toBe(3000);
    expect(situacaoDaVenda({ ...base, devolucao: null }).custoConta).toBe(3000);
    expect(situacaoDaVenda({ ...base, custoOrigem: "manual", devolucao: { status: "conferida", conferencia: "ok" } }).custoConta).toBe(3000);
  });

  it("custos lançados na devolução entram na conta", () => {
    const id = caso({ ...CASO, liquido_centavos: 2845, custo_produto_centavos: 3000, custo_origem: "tiny" },
      { status: "conferida", conferencia: "ok" });
    db.prepare("UPDATE devolucoes SET frete_centavos = 2490, frete_origem = 'ml', perda_centavos = 1500, outros_centavos = 200, recuperado_centavos = 1000 WHERE ocorrencia_id = ?").run(id);
    const c = contaDa(id);
    expect(c).toMatchObject({ etiqueta: 24.9, etiquetaOrigem: "devolucao", custoConta: 15, outrosDevolucao: 2, outrosCreditos: 10, totalMl: -32.35 });
    expect(c.resultado).toBe(Math.round((-32.35 + 10 - 15 - 2) * 100) / 100);
  });
});

describe("v1.10.6: faturamento descontado do pagamento ou cobrado à parte", () => {
  const envioItem = (pedido: string | null, envio: string, detail: number, descricao: string, valor: number, debitado: "YES" | "NO") => ({
    charge_info: { detail_id: detail, transaction_detail: descricao, detail_amount: valor, detail_type: "CHARGE", creation_date_time: "2026-11-04T10:00:00", debited_from_operation: debitado },
    sales_info: pedido ? [{ order_id: Number(pedido) }] : null, shipping_info: { shipping_id: envio }, marketplace_info: { marketplace: "SHIPPING" },
  });

  it("envio cobrado à parte entra nos envios; o já descontado do pagamento não conta duas vezes", () => {
    const id = caso({ preco_centavos: 39892, tarifa_centavos: 3192, frete_ida_centavos: 2705, envio_ida_id: `IDA${id0()}` });
    const ida = (db.prepare("SELECT envio_ida_id FROM conta_venda WHERE ocorrencia_id = ?").get(id) as any).envio_ida_id;
    gravarLancamentos([
      envioItem(pedidoDe(id), ida, 9300 + id, "Tarifa de envio", 27.05, "YES"),
      envioItem(null, ida, 9400 + id, "Tarifa de envio extra", 54.1, "NO"), // sem o pedido na linha: acha pelo envio
    ], "2026-11");
    const c = contaDa(id);
    expect(c).toMatchObject({ freteIda: 27.05, freteCobrado: 54.1, envios: 81.15 });
    expect(c.lancamentos.map((l: any) => l.debitado)).toEqual([true, false]);
  });
});

let k = 0;
function id0() { return ++k; }

describe("etiqueta prevista pelo ML (v1.23.3)", () => {
  it("o custo do envio de volta informado pelo ML não entra no total (venda 2000019417381108)", () => {
    const id = caso({ preco_centavos: 5500, tarifa_centavos: 605, frete_ida_centavos: 865, reembolso_centavos: 5500, pagamento_status: "refunded",
      estorno_tarifa_pag_centavos: 605, estorno_envio_pag_centavos: 865 }, { status: "recebida" });
    db.prepare("UPDATE devolucoes SET frete_ml_centavos = 4090 WHERE ocorrencia_id = ?").run(id);
    expect(contaDa(id)).toMatchObject({ etiqueta: null, etiquetaMl: 40.9, totalMl: 0 });
  });
});
