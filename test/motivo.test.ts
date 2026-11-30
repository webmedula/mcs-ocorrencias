import { describe, expect, it, vi, type Mock } from "vitest";

// v1.21.5: o assunto segue o motivo que o ML dá, não só o prefixo do código (PDD virava sempre "defeito")
vi.mock("../src/ml-api.js", async (orig) => ({
  ...(await orig<typeof import("../src/ml-api.js")>()),
  ml: vi.fn(),
  conexao: () => ({ user_id: "99" }),
}));

import { ml } from "../src/ml-api.js";
import { db } from "../src/db.js";
import { reclassificarMotivos, tipoDoMotivo } from "../src/ml.js";

describe("assunto pelo motivo do Mercado Livre", () => {
  it("classifica pelo nome e detalhe do motivo", () => {
    expect(tipoDoMotivo("PDD9949", "mediations", "repentant_buyer O comprador disse que chegou em boas condições, mas não quer mais o produto")).toBe("arrependimento");
    expect(tipoDoMotivo("PDD9939", "mediations", "defective_item Produto com defeito")).toBe("defeito");
    expect(tipoDoMotivo("PDD9944", "mediations", "different_item O produto é diferente do anunciado")).toBe("diferente_anuncio");
    expect(tipoDoMotivo("PDD9950", "mediations", "incomplete_item Faltam peças")).toBe("diferente_anuncio");
    expect(tipoDoMotivo("PNR3430", "mediations", "")).toBe("nao_recebido");
    expect(tipoDoMotivo("PDD1", "mediations", "")).toBe("defeito"); // sem texto, como antes
  });

  it("corrige o assunto dos casos já importados e grava o motivo completo", async () => {
    (ml as unknown as Mock).mockImplementation(async (caminho: string) => {
      if (caminho === "/post-purchase/v1/claims/reasons/PDD9949")
        return { id: "PDD9949", name: "repentant_buyer", detail: "O comprador disse que chegou em boas condições, mas não quer mais o produto" };
      return {};
    });
    const id = Number(db.prepare(
      `INSERT INTO ocorrencias (protocolo, canal, pedido, tipo, descricao, nome, email, origem, ml_claim_id, ml_json)
       VALUES ('MCS-MOTIVO-1', 'mercado_livre', '2000019656838876', 'defeito', 'x', 'Comprador', '', 'ml', '7001', ?)`,
    ).run(JSON.stringify({ id: "7001", type: "mediations", reason_id: "PDD9949", motivo: null })).lastInsertRowid);
    expect(await reclassificarMotivos()).toBe(1);
    const o = db.prepare("SELECT tipo, ml_json FROM ocorrencias WHERE id = ?").get(id) as any;
    expect(o.tipo).toBe("arrependimento");
    expect(JSON.parse(o.ml_json)).toMatchObject({ motivo: "repentant_buyer", motivo_lido: true });
    expect(await reclassificarMotivos()).toBe(0); // já lido: não repete
  });
});
