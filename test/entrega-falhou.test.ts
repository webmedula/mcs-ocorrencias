import { describe, expect, it, vi, type Mock } from "vitest";

// v1.23.0: pacote devolvido pelo Mercado Envios sem reclamação (comprador não encontrado no endereço)
vi.mock("../src/ml-api.js", async (orig) => ({
  ...(await orig<typeof import("../src/ml-api.js")>()),
  ml: vi.fn(),
  conexao: () => ({ user_id: "99" }),
}));

import { ml } from "../src/ml-api.js";
import { db } from "../src/db.js";
import { envioVoltou, importarEnvioDevolvido, motivoEntregaFalhou } from "../src/ml.js";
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

  it("envio entregue ou de outro vendedor não abre caso", async () => {
    const entregue = await importarEnvioDevolvido(["46000000002"], "Func");
    expect(entregue.id).toBeNull();
    expect(entregue.aviso).toMatch(/não mostra devolução/);
    expect((await importarEnvioDevolvido(["46000000003"], "Func")).id).toBeNull();
    expect((await importarEnvioDevolvido(["99999999999"], "Func")).id).toBeNull();
  });

  it("regras", () => {
    expect(envioVoltou({ status: "not_delivered" })).toBe(true);
    expect(envioVoltou({ status: "shipped", substatus: "returning_to_sender" })).toBe(true);
    expect(envioVoltou({ status: "delivered" })).toBe(false);
    expect(motivoEntregaFalhou("receiver_absent")).toBe("comprador ausente no endereço");
    expect(calcularStatus({ mlStatus: "entrega_nao_realizada", envioStatus: "not_delivered", acoes: [], conferencia: null, contestacao: null })).toBe("recebida");
  });
});
