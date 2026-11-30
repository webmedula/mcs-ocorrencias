import { describe, expect, it } from "vitest";
import { db } from "../src/db.js";
import { montarRelatorioDevolucoes, textoRelatorioDevolucoes } from "../src/devolucoes.js";

// v1.21.5: relatório 2x ao dia no lugar de um aviso por devolução
function caso(n: number, status: string) {
  const id = Number(db.prepare(
    `INSERT INTO ocorrencias (protocolo, canal, pedido, tipo, descricao, nome, email, origem, ml_claim_id)
     VALUES (?, 'mercado_livre', ?, 'defeito', 'x', 'Comprador', '', 'ml', ?)`,
  ).run(`MCS-REL-${n}`, `2000${n}`, `REL${n}`).lastInsertRowid);
  db.prepare("INSERT INTO devolucoes (ocorrencia_id, status) VALUES (?,?)").run(id, status);
  return id;
}

describe("relatório de devoluções", () => {
  it("lista o que precisa de ação e conta as novas desde o último relatório", () => {
    caso(1, "aguardando_liberacao");
    const recebida = caso(2, "recebida");
    caso(3, "em_transito");
    db.prepare("INSERT INTO eventos (ocorrencia_id, texto, publico, autor) VALUES (?, 'Devolução: Recebida, a conferir.', 0, 'Sistema')").run(recebida);
    const r = montarRelatorioDevolucoes("2000-01-01 00:00:00");
    expect(r.liberar.map((x) => x.protocolo)).toContain("MCS-REL-1");
    expect(r.conferir.map((x) => x.protocolo)).toContain("MCS-REL-2");
    expect(r.chegaram).toBeGreaterThanOrEqual(1);
    const t = textoRelatorioDevolucoes(r, 9)!;
    expect(t).toContain("relatório das 9h");
    expect(t).toContain("Aguardando liberação");
    expect(t).toContain("MCS-REL-2");
  });

  it("sem nada a dizer, não manda", () => {
    expect(textoRelatorioDevolucoes({ novas: 0, chegaram: 0, liberar: [], conferir: [], naoChegou: [], caminho: 3 }, 17)).toBeNull();
  });
});
