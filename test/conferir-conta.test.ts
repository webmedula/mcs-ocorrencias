import { describe, expect, it } from "vitest";
import { contaPeloMl, motivosParaConferir, type LinhaFat } from "../src/conta.js";

// v1.30.8: aviso "Conferir conta"
const pag = [{ id: "1", status: "approved", statusDetail: "accredited", valor: 10000, freteComprador: 0, reembolsado: 0, liberado: true, liberacao: null,
  cobrancas: [{ nome: "ml_sale_fee", tipo: "fee", de: "collector", valor: 1200, estornado: 0 }] }] as any;
const linha = (id: string, descricao: string, valor: number, extra: Partial<LinhaFat> = {}): LinhaFat =>
  ({ detail_id: id, tipo: valor < 0 ? "BONUS" : "CHARGE", subtipo: null, descricao, valor_centavos: valor, categoria: valor < 0 ? "credito" : "outro", debitado: 0, mercado: "CORE", anula_id: null, ...extra });

describe("Conferir conta", () => {
  it("lista o lançamento do ML que a Central não reconhece, sem mudar o total", () => {
    const k = contaPeloMl(pag, [linha("1", "Custo por vender no Mercado Livre", 1200), linha("2", "Ajuste misterioso", 300), linha("3", "Crédito sem ligação", -150)]);
    expect(k.naoReconhecidos).toEqual(["Crédito sem ligação (+1,50)", "Ajuste misterioso (-3,00)"]);
    expect(k.total).toBe(10000 - 1200 - 300);
  });

  it("monta os motivos: não reconhecido, estimada, provisória antiga, etiqueta digitada diferente", () => {
    const agora = Date.parse("2026-12-04T12:00:00Z");
    expect(motivosParaConferir({ totalMl: 10, oficial: true, provisorio: false, naoReconhecidos: [] }, "2026-12-01 10:00:00", agora)).toEqual([]);
    const m = motivosParaConferir({ totalMl: 10, oficial: true, provisorio: true, naoReconhecidos: ["X (-1,00)"], etiquetaDigitada: 20, etiquetaCobrada: 19.58 }, "2026-10-01 10:00:00", agora);
    expect(m.join(" | ")).toMatch(/não reconhece: X/);
    expect(m.join(" | ")).toMatch(/provisória mais de 45 dias/);
    expect(m.join(" | ")).toMatch(/etiqueta digitada \(20,00\) diferente da cobrada pelo ML \(19,58\)/);
    expect(motivosParaConferir({ totalMl: 10, oficial: false }, "2026-11-01 10:00:00", agora)).toEqual(["conta estimada: o pagamento no Mercado Pago ainda não foi lido"]);
    expect(motivosParaConferir({ totalMl: null }, "2026-01-01 10:00:00", agora)).toEqual([]);
  });
});
