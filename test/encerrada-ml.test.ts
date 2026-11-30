import { describe, expect, it, vi, type Mock } from "vitest";

// v1.21.3: o ML encerra a reclamação quando a devolução anda; o caso só é resolvido depois da conferência
vi.mock("../src/ml-api.js", async (orig) => ({
  ...(await orig<typeof import("../src/ml-api.js")>()),
  ml: vi.fn(),
  conexao: () => ({ user_id: "99" }),
}));

import { ml } from "../src/ml-api.js";
import { db } from "../src/db.js";
import { sincronizar, TEXTO_ENCERRADA_COM_DEVOLUCAO } from "../src/ml.js";

const mlMock = ml as unknown as Mock;
mlMock.mockImplementation(async (caminho: string) => {
  if (caminho.startsWith("/post-purchase/v1/claims/search")) return { data: [] };
  const m = caminho.match(/^\/post-purchase\/v1\/claims\/(\d+)$/);
  if (m) return { id: Number(m[1]), type: "mediations", status: "closed", stage: "claim", resource: "order", resource_id: 2000019000000777,
    last_updated: "2026-11-29T10:00:00.000-03:00", players: [{ role: "respondent", user_id: 99, available_actions: [] }] };
  return {};
});

function caso(claim: string, conferencia: string | null, statusDev = "recebida") {
  const id = Number(db.prepare(
    `INSERT INTO ocorrencias (protocolo, canal, pedido, tipo, descricao, nome, email, origem, ml_claim_id, status, ml_json)
     VALUES (?, 'mercado_livre', '2000019000000777', 'defeito', 'x', 'Comprador', '', 'ml', ?, 'em_analise', ?)`,
  ).run(`MCS-ENC-${claim}`, claim, JSON.stringify({ id: claim, status: "opened", last_updated: "2026-11-28T10:00:00.000-03:00" })).lastInsertRowid);
  db.prepare("INSERT INTO devolucoes (ocorrencia_id, claim_id, status, conferencia) VALUES (?,?,?,?)").run(id, claim, statusDev, conferencia);
  return id;
}
const statusDe = (id: number) => (db.prepare("SELECT status FROM ocorrencias WHERE id = ?").get(id) as any).status;
const avisos = (id: number) => (db.prepare("SELECT COUNT(*) n FROM eventos WHERE ocorrencia_id = ? AND texto = ?").get(id, TEXTO_ENCERRADA_COM_DEVOLUCAO) as any).n;

describe("reclamação encerrada no ML com devolução", () => {
  it("não marca como resolvida enquanto a devolução não foi conferida, e avisa uma vez só", async () => {
    const id = caso("950", null);
    await sincronizar();
    expect(statusDe(id)).toBe("em_analise");
    expect(avisos(id)).toBe(1);
    await sincronizar();
    expect(avisos(id)).toBe(1);
  });

  it("resolve como antes quando a devolução já foi conferida", async () => {
    const id = caso("951", "ok");
    await sincronizar();
    expect(statusDe(id)).toBe("resolvida");
  });

  it("resolve como antes quando a devolução foi cancelada", async () => {
    const id = caso("952", null, "cancelada");
    await sincronizar();
    expect(statusDe(id)).toBe("resolvida");
  });

  it("reabre ao iniciar os casos que a versão anterior resolveu sozinha", async () => {
    const auto = caso("953", null);
    const manual = caso("954", null);
    for (const [id, quando] of [[auto, "2026-11-29 10:00:00"], [manual, "2026-11-29 15:00:00"]] as const) {
      db.prepare("UPDATE ocorrencias SET status = 'resolvida', resolvida_em = ? WHERE id = ?").run(quando, id);
      db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor, criado_em) VALUES (?, 'Reclamação encerrada no Mercado Livre.', 0, 'Sistema', '2026-11-29 10:00:00')").run(id);
    }
    vi.resetModules();
    await import("../src/db.js");
    expect(statusDe(auto)).toBe("em_analise");
    expect(statusDe(manual)).toBe("resolvida"); // resolvida por alguém da equipe depois: fica como está
  });
});
