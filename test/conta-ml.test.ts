import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { db } from "../src/db.js";
import { contaDa, contaPeloMl, gravarLancamentos, lerLancamento, resumirPedido, resumoPagamentoMp, type LinhaFat, type PagamentoMp } from "../src/conta.js";

// Dados reais do ML (2026-12-02, /api/admin/ml/fontes): pagamento no Mercado Pago e faturamento por venda.
// "esperado" é o total da tela Recebimento do ML (conferido pelo João Paulo nas vendas reclamadas).
const FIX = JSON.parse(readFileSync(new URL("./fontes-ml.fixture.json", import.meta.url), "utf8")) as Record<string,
  { carrinho: string | null; esperado: { preco: number; tarifa: number; envios: number; cancelamentos: number; total: number }; pagamentos: PagamentoMp[]; faturamento: any[] }>;

const linhas = (fat: any[]): LinhaFat[] => fat.map((it) => lerLancamento(it, "venda")!).map((l) => ({
  detail_id: l.detailId, tipo: l.tipo, subtipo: l.subtipo, descricao: l.descricao, valor_centavos: l.valor, categoria: l.categoria,
  debitado: l.debitado, mercado: l.mercado, anula_id: l.anulaId,
}));

describe("conta pelo ML: pagamento no Mercado Pago + faturamento por venda (v1.26.0)", () => {
  for (const [venda, f] of Object.entries(FIX)) {
    it(`venda ${venda}${f.carrinho ? ` (carrinho ${f.carrinho})` : ""}: total ${f.esperado.total}`, () => {
      const k = contaPeloMl(f.pagamentos, linhas(f.faturamento));
      expect(k.total / 100).toBeCloseTo(f.esperado.total, 2);
      expect(k.preco / 100).toBeCloseTo(f.esperado.preco, 2);
      expect((k.tarifa + k.outrasCobrancas) / 100).toBeCloseTo(f.esperado.tarifa, 2);
      expect((k.envio + (k.etiqueta ?? 0)) / 100).toBeCloseTo(f.esperado.envios, 2);
      expect(k.cancelamentos / 100).toBeCloseTo(f.esperado.cancelamentos, 2);
      // v1.30.8: nas vendas reais conferidas, a Central reconhece todos os lançamentos (nada para "Conferir conta")
      expect(k.naoReconhecidos).toEqual([]);
    });
  }

  it("só com o pagamento (faturamento ainda não lido), a venda devolvida por reclamação não conta a etiqueta ainda", () => {
    const f = FIX["2000019315862678"];
    expect(contaPeloMl(f.pagamentos, []).total).toBe(-2705);
  });

  it("etiqueta de devolução cobrada à parte no faturamento entra como etiqueta", () => {
    const f = FIX["2000019315862678"];
    expect(contaPeloMl(f.pagamentos, linhas(f.faturamento)).etiqueta).toBe(5410);
  });

  it("frete cobrado só no faturamento e cancelado depois (venda cancelada antes do envio) zera", () => {
    const f = FIX["2000019473474248"];
    const k = contaPeloMl(f.pagamentos, linhas(f.faturamento));
    expect(k).toMatchObject({ envio: 685, envioCancelado: 685, outrosCreditos: 0, total: 0 });
  });

  it("cancelamentos sem ligação (lançamentos antigos sem charge_bonified_id) não contam duas vezes", () => {
    const f = FIX["2000019521434538"];
    const semLigacao = linhas(f.faturamento).map((l) => ({ ...l, anula_id: null }));
    expect(contaPeloMl(f.pagamentos, semLigacao)).toMatchObject({ total: 0, outrosCreditos: 0 });
  });

  it("guarda o número do carrinho do pedido (v1.26.1)", () => {
    expect(resumirPedido({ id: 2000019675193686, pack_id: 2000016167264129 }).carrinho).toBe("2000016167264129");
    expect(resumirPedido({ id: 2000019675193686, pack_id: null }).carrinho).toBeNull();
  });

  it("lê o pagamento do Mercado Pago em centavos", () => {
    const p = resumoPagamentoMp({ id: 1, status: "refunded", transaction_amount: 55, shipping_amount: 17.99, transaction_amount_refunded: 72.99, money_release_status: "released",
      charges_details: [{ name: "shp_cross_docking", type: "shipping", accounts: { from: "collector" }, amounts: { original: 26.64, refunded: 26.64 } }] });
    expect(p).toMatchObject({ valor: 5500, freteComprador: 1799, reembolsado: 7299, liberado: true, cobrancas: [{ nome: "shp_cross_docking", valor: 2664, estornado: 2664 }] });
  });
});

describe("contaDa usa a conta do ML quando o pagamento foi lido", () => {
  let n = 0;
  const caso = (venda: string, conta: Record<string, unknown>, dev?: { status: string; frete_centavos?: number }) => {
    const id = Number(db.prepare(
      `INSERT INTO ocorrencias (protocolo, canal, pedido, tipo, descricao, nome, email, origem, ml_claim_id) VALUES (?, 'mercado_livre', ?, 'defeito', 'x', 'C', '', 'ml', ?)`,
    ).run(`MCS-CML-${++n}`, venda, `CML${n}`).lastInsertRowid);
    const cols = Object.keys(conta);
    db.prepare(`INSERT INTO conta_venda (ocorrencia_id, ${cols.join(", ")}) VALUES (?, ${cols.map(() => "?").join(", ")})`).run(id, ...Object.values(conta));
    if (dev) db.prepare("INSERT INTO devolucoes (ocorrencia_id, status, frete_centavos, frete_origem) VALUES (?,?,?,?)").run(id, dev.status, dev.frete_centavos ?? null, dev.frete_centavos != null ? "manual" : null);
    return id;
  };

  it("venda devolvida por reclamação: -81,15 como no ML, conta fechada", () => {
    const f = FIX["2000019315862678"];
    gravarLancamentos(f.faturamento, "venda");
    const id = caso("2000019315862678", { preco_centavos: 56900, tarifa_centavos: 5913, frete_ida_centavos: 2705, reembolso_centavos: 56900, pagamento_status: "refunded",
      liberado: 1, pagamento_mp_json: JSON.stringify(f.pagamentos), fat_venda_em: "2026-12-02 10:00:00" }, { status: "encerrada" });
    expect(contaDa(id)).toMatchObject({ oficial: true, provisorio: false, totalMl: -81.15, etiqueta: 54.1, etiquetaOrigem: "faturamento", freteIda: 27.05, tarifaCancelada: 59.13, envioCancelado: null });
  });

  it("dinheiro ainda retido e devolução em andamento: provisória", () => {
    const f = FIX["2000019720672390"];
    gravarLancamentos(f.faturamento, "venda");
    const id = caso("2000019720672390", { preco_centavos: 14995, pagamento_status: "approved", liberado: 0, pagamento_mp_json: JSON.stringify(f.pagamentos), fat_venda_em: "2026-12-02 10:00:00" }, { status: "em_transito" });
    const c = contaDa(id);
    expect(c).toMatchObject({ oficial: true, provisorio: true, totalMl: 2.98 });
    expect(c.provisorioMotivos.join(" ")).toMatch(/não foi liberado/);
    expect(c.provisorioMotivos.join(" ")).toMatch(/devolução em andamento/);
  });

  it("devolução já recebida (ex.: no Full), dinheiro liberado e faturamento lido: conta fechada (v1.26.2)", () => {
    const f = FIX["2000019315862678"];
    const id = caso("2000019315862678", { preco_centavos: 56900, liberado: 1, pagamento_mp_json: JSON.stringify(f.pagamentos), fat_venda_em: "2026-12-02 10:00:00" }, { status: "recebida" });
    expect(contaDa(id)).toMatchObject({ oficial: true, provisorio: false });
  });

  it("reembolso coberto pelo ML (Full, produto descartado): 100,22 como no ML, sem cancelamento do produto (v1.26.2)", () => {
    const f = FIX["2000019248630402"];
    gravarLancamentos(f.faturamento, "venda");
    const id = caso("2000019248630402", { preco_centavos: 13599, pagamento_status: "refunded", liberado: 1, pagamento_mp_json: JSON.stringify(f.pagamentos), fat_venda_em: "2026-12-02 10:00:00" }, { status: "recebida" });
    expect(contaDa(id)).toMatchObject({ oficial: true, provisorio: false, totalMl: 100.22, cancelProduto: null, reembolsoCobertoMl: 135.99, etiqueta: 38.9, envioCancelado: 38.9 });
  });

  it("sem faturamento da venda ainda: etiqueta digitada pela equipe entra e a conta fica provisória", () => {
    const f = FIX["2000019315862678"];
    const id = caso("9990001", { preco_centavos: 56900, liberado: 1, pagamento_mp_json: JSON.stringify(f.pagamentos) }, { status: "conferida", frete_centavos: 5410 });
    const c = contaDa(id);
    expect(c).toMatchObject({ oficial: true, provisorio: true, totalMl: -81.15, etiquetaOrigem: "devolucao_manual" });
    expect(c.provisorioMotivos.join(" ")).toMatch(/faturamento desta venda ainda não foi lido/);
  });

  it("sem previsão: etiqueta só entra quando o ML cobra ou a equipe digita (v1.30.6)", () => {
    const f = FIX["2000019315862678"];
    // mesmo pagamento da venda de -81,15, sem faturamento da etiqueta: -27,05, mesmo com a prevista do mediador e do ML
    const id = caso("9990003", { preco_centavos: 56900, liberado: 1, pagamento_mp_json: JSON.stringify(f.pagamentos), fat_venda_em: "2026-12-02 10:00:00", etiqueta_prevista_centavos: 5410 }, { status: "conferida" });
    db.prepare("UPDATE devolucoes SET frete_ml_centavos = 12330 WHERE ocorrencia_id = ?").run(id);
    const c = contaDa(id);
    expect(c).toMatchObject({ oficial: true, totalMl: -27.05, etiqueta: null, etiquetaOrigem: null });
    expect(c.provisorioMotivos.join(" ")).not.toMatch(/prevista/);
  });

  it("etiqueta cobrada no faturamento só com o carrinho (sem a venda) também entra (v1.30.2)", () => {
    const f = FIX["2000019315862678"];
    const id = caso("9990004", { preco_centavos: 56900, liberado: 1, pagamento_mp_json: JSON.stringify(f.pagamentos), fat_venda_em: "2026-12-02 10:00:00", carrinho: "2000088887777" }, { status: "encerrada" });
    gravarLancamentos([{ charge_info: { detail_id: 99887766, detail_amount: 19.58, detail_type: "CHARGE", detail_sub_type: "CXDE", transaction_detail: "Tarifa de envio de devolução", creation_date_time: "2026-12-01T10:00:00" },
      shipping_info: { pack_id: 2000088887777, shipping_id: 1 }, sales_info: [] }], "venda");
    expect(contaDa(id)).toMatchObject({ etiqueta: 19.58, etiquetaOrigem: "faturamento" });
  });

  it("sem o pagamento do Mercado Pago: fica a conta calculada, marcada como estimativa", () => {
    const id = caso("9990002", { preco_centavos: 4056, tarifa_centavos: 466, frete_ida_centavos: 745, pagamento_status: "approved", liberado: 1 });
    expect(contaDa(id)).toMatchObject({ oficial: false, provisorio: true, totalMl: 28.45 });
  });
});
