import { describe, expect, it, vi, type Mock } from "vitest";

// v1.23.0: pacote devolvido pelo Mercado Envios sem reclamação (comprador não encontrado no endereço)
vi.mock("../src/ml-api.js", async (orig) => ({
  ...(await orig<typeof import("../src/ml-api.js")>()),
  ml: vi.fn(),
  conexao: () => ({ user_id: "99" }),
}));

import { ml } from "../src/ml-api.js";
import { db } from "../src/db.js";
import { buscarEntregasNaoRealizadas, codigosDeVolta, ligarEtiquetasDeVolta, envioVoltou, importarEnvioDevolvido, motivoEntregaFalhou } from "../src/ml.js";
import { calcularStatus, atualizarDevolucao } from "../src/devolucoes.js";

const mlMock = ml as unknown as Mock;
mlMock.mockImplementation(async (caminho: string) => {
  if (caminho === "/shipments/46000000001") return { id: 46000000001, status: "not_delivered", substatus: "returned_to_sender", sender_id: 99, order_id: 2000099000000001 };
  if (caminho === "/shipments/46000000002") return { id: 46000000002, status: "delivered", substatus: null, sender_id: 99, order_id: 2000099000000002 };
  if (caminho === "/shipments/46000000003") return { id: 46000000003, status: "not_delivered", substatus: "receiver_absent", sender_id: 12345, order_id: 2000099000000003 };
  if (caminho === "/orders/2000099000000004") return { id: 2000099000000004, shipping: { id: 46000000004 } };
  if (caminho === "/shipments/46000000004") return { id: 46000000004, status: "not_delivered", substatus: "receiver_absent", sender_id: 99, order_id: 2000099000000004 };
  if (caminho === "/shipments/48490674819") return { id: 48490674819, status: "cancelled", substatus: null, sender_id: 99, order_id: 2000019473474248,
    status_history: { date_shipped: "2026-11-12T10:00:00.000-03:00", date_cancelled: "2026-11-20T10:00:00.000-03:00" } };
  if (caminho === "/shipments/46000000005") return { id: 46000000005, status: "cancelled", substatus: null, sender_id: 99, order_id: 2000099000000005, status_history: {} };
  if (caminho === "/shipments/48608227500") return { id: 48608227500, status: "delivered", sender_id: 555, receiver_id: 99, order_id: 2000099000000006 };
  if (caminho === "/orders/2000099000000006") return { id: 2000099000000006, buyer: { nickname: "X" }, order_items: [], shipping: { id: 48490674800 } };
  if (caminho === "/shipments/48490674800") return { id: 48490674800, status: "cancelled", sender_id: 99, order_id: 2000099000000006, status_history: { date_shipped: "2026-11-12T10:00:00.000-03:00" } };
  if (caminho === "/shipments/48605953400") return { id: 48605953400, status: "delivered", sender_id: 777, order_id: 2000099000000007 };
  if (caminho === "/orders/2000099000000007") return { id: 2000099000000007, seller: { id: 99 }, buyer: { nickname: "Y" }, order_items: [], shipping: { id: 48449886900 } };
  if (caminho === "/shipments/48449886900") return { id: 48449886900, status: "not_delivered", substatus: "bad_address", sender_id: 99, order_id: 2000099000000007 };
  if (caminho === "/orders/2000099000000201") return { id: 2000099000000201, mediations: [{ id: 5613713001 }], shipping: { id: 48490674801 } };
  if (caminho === "/post-purchase/v2/claims/5613713001/returns") return { id: 777, status: "delivered",
    shipments: [{ shipment_id: 48608227501, type: "return", tracking_number: null }], related_shipments: [{ id: 48490674801 }] };
  if (caminho.startsWith("/orders/search?")) return { results: [
    { id: 2000099000000101, status: "paid", tags: ["not_delivered"], shipping: { id: 46000000101 } },
    { id: 2000099000000102, status: "paid", tags: ["delivered"], shipping: { id: 46000000102 } },
    { id: 2000099000000103, status: "cancelled", tags: [], shipping: { id: 46000000005 } },
  ] };
  if (caminho === "/shipments/46000000101") return { id: 46000000101, status: "not_delivered", substatus: "bad_address", sender_id: 99, order_id: 2000099000000101 };
  if (caminho.startsWith("/orders/")) return { id: Number(caminho.split("/")[2]), buyer: { nickname: "COMPRADOR TESTE" }, order_items: [] };
  throw Object.assign(new Error("não encontrado"), { status: 404 });
});

describe("pacote devolvido sem reclamação (entrega não realizada)", () => {
  it("bipe da etiqueta de ida abre o caso, já recebido e para tratar", async () => {
    const r = await importarEnvioDevolvido(["46000000001"], "Func");
    expect(r.id).toBeTruthy();
    const o = db.prepare("SELECT * FROM ocorrencias WHERE id = ?").get(r.id) as any;
    expect(o).toMatchObject({ origem: "ml", pedido: "2000099000000001", tipo: "nao_recebido", tratar: 1, ml_claim_id: null });
    expect(JSON.parse(o.ml_json)).toMatchObject({ sem_reclamacao: true });
    const d = db.prepare("SELECT * FROM devolucoes WHERE ocorrencia_id = ?").get(r.id) as any;
    expect(d).toMatchObject({ status: "recebida", envio_id: "46000000001", ml_status: "entrega_nao_realizada", origem: "entrega" });
    // bipar de novo não duplica
    expect((await importarEnvioDevolvido(["46000000001"], "Func")).id).toBe(r.id);
    expect((db.prepare("SELECT COUNT(*) n FROM ocorrencias WHERE pedido = '2000099000000001'").get() as any).n).toBe(1);
  });

  it("conferir não volta o status para 'não chegou'", () => {
    const id = (db.prepare("SELECT id FROM ocorrencias WHERE pedido = '2000099000000001'").get() as any).id;
    const d = atualizarDevolucao(id, { conferencia: "ok" }, "Func");
    expect(d?.status).toBe("conferida");
  });

  it("aceita o número do pedido digitado", async () => {
    const r = await importarEnvioDevolvido(["2000099000000004"], "Func");
    expect(r.id).toBeTruthy();
  });

  it("compra cancelada com o pacote a caminho abre o caso (venda 2000019473474248, v1.23.1)", async () => {
    const r = await importarEnvioDevolvido(["48490674819"], "Func");
    expect(r.id).toBeTruthy();
    const o = db.prepare("SELECT descricao FROM ocorrencias WHERE id = ?").get(r.id) as any;
    expect(o.descricao).toMatch(/compra cancelada com o pacote a caminho/);
    // cancelada antes de sair: o pacote não volta, não abre caso
    expect((await importarEnvioDevolvido(["46000000005"], "Func")).id).toBeNull();
  });

  it("etiqueta do envio de volta (MCS destinatária) acha a venda e o envio de ida (v1.23.2)", async () => {
    const r = await importarEnvioDevolvido(["48608227500"], "Func");
    expect(r.id).toBeTruthy();
    const d = db.prepare("SELECT envio_id, status FROM devolucoes WHERE ocorrencia_id = ?").get(r.id) as any;
    expect(d).toMatchObject({ envio_id: "48608227500", status: "recebida" });
    const o = db.prepare("SELECT pedido, descricao FROM ocorrencias WHERE id = ?").get(r.id) as any;
    expect(o.pedido).toBe("2000099000000006");
    expect(o.descricao).toMatch(/compra cancelada com o pacote a caminho/);
  });

  it("envio de volta sem destinatário: vale pelo pedido da MCS (v1.23.4)", async () => {
    const r = await importarEnvioDevolvido(["48605953400"], "Func");
    expect(r.id).toBeTruthy();
    const o = db.prepare("SELECT descricao FROM ocorrencias WHERE id = ?").get(r.id) as any;
    expect(o.descricao).toMatch(/endereço não encontrado/);
  });

  it("envio entregue ou de outro vendedor não abre caso", async () => {
    const entregue = await importarEnvioDevolvido(["46000000002"], "Func");
    expect(entregue.id).toBeNull();
    expect(entregue.aviso).toMatch(/não mostra devolução/);
    expect((await importarEnvioDevolvido(["46000000003"], "Func")).id).toBeNull();
    const nada = await importarEnvioDevolvido(["99999999999"], "Func");
    expect(nada.id).toBeNull();
    expect(nada.aviso).toMatch(/99999999999: o ML respondeu 404/);
  });

  it("acha nas vendas recentes a entrega não realizada e abre o caso em trânsito, uma vez só (v1.24.0)", async () => {
    expect(await buscarEntregasNaoRealizadas("99")).toBe(1);
    const o = db.prepare("SELECT id, tratar FROM ocorrencias WHERE pedido = '2000099000000101'").get() as any;
    expect(o.tratar).toBe(0);
    const d = db.prepare("SELECT status, ml_status, recebida_em FROM devolucoes WHERE ocorrencia_id = ?").get(o.id) as any;
    expect(d).toMatchObject({ status: "em_transito", ml_status: "entrega_a_caminho", recebida_em: null });
    // venda entregue não é consultada; cancelada antes de sair fica como vista; nada duplica
    expect((db.prepare("SELECT COUNT(*) n FROM ocorrencias WHERE pedido IN ('2000099000000102','2000099000000103')").get() as any).n).toBe(0);
    mlMock.mockClear();
    expect(await buscarEntregasNaoRealizadas("99")).toBe(0);
    expect(mlMock.mock.calls.filter(([c]) => String(c).startsWith("/shipments/")).length).toBe(0);
    expect(calcularStatus({ mlStatus: "entrega_a_caminho", envioStatus: "not_delivered", acoes: [], conferencia: null, contestacao: null })).toBe("em_transito");
  });

  it("lê a etiqueta de volta na devolução da mediação da venda (venda 2000019473474248, v1.24.4)", async () => {
    const r = db.prepare("INSERT INTO ocorrencias (protocolo, canal, pedido, tipo, descricao, nome, email, origem) VALUES ('MCS-T-VOLTA', 'mercado_livre', '2000099000000201', 'nao_recebido', 'x', 'X', '', 'ml')").run();
    const id = Number(r.lastInsertRowid);
    db.prepare("INSERT INTO devolucoes (ocorrencia_id, origem, status, ml_status, envio_id) VALUES (?, 'entrega', 'recebida', 'entrega_nao_realizada', '48490674801')").run(id);
    expect(await ligarEtiquetasDeVolta()).toBeGreaterThanOrEqual(1);
    expect((db.prepare("SELECT codigo_volta FROM devolucoes WHERE ocorrencia_id = ?").get(id) as any).codigo_volta).toBe("48608227501");
    expect(codigosDeVolta({ shipments: [{ shipment_id: 1 }, { id: 48490674801 }] }, "48490674801")).toEqual([]);
  });

  it("regras", () => {
    expect(envioVoltou({ status: "not_delivered" })).toBe(true);
    expect(envioVoltou({ status: "shipped", substatus: "returning_to_sender" })).toBe(true);
    expect(envioVoltou({ status: "delivered" })).toBe(false);
    expect(motivoEntregaFalhou("receiver_absent")).toBe("comprador ausente no endereço");
    expect(calcularStatus({ mlStatus: "entrega_nao_realizada", envioStatus: "not_delivered", acoes: [], conferencia: null, contestacao: null })).toBe("recebida");
  });
});
