import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db.js";
import { novaOcorrencia, subir, type Servidor } from "./ajuda.js";

// v1.33.0: análise de qualidade quando o produto volta com defeito de funcionamento (registro para o Inmetro)
let s: Servidor;
let caso = "";
beforeAll(async () => {
  s = await subir();
  caso = await novaOcorrencia(s.url, { pedido: "QUAL-1" });
  const oc = db.prepare("SELECT id FROM ocorrencias WHERE protocolo = ?").get(caso) as { id: number };
  db.prepare("INSERT INTO devolucoes (ocorrencia_id, origem, status) VALUES (?, 'site', 'recebida')").run(oc.id);
});
afterAll(async () => { await s.fechar(); });

describe("análise de qualidade da devolução", () => {
  it("grava a conferência 'defeito de funcionamento' com a análise e registra no histórico", async () => {
    const r = await s.painel("PATCH", `/ocorrencias/${caso}/devolucao`, {
      conferencia: "defeito_funcionamento", motivoReal: "Produto não liga",
      qualidade: { lote: "L-2026-11", risco: "em_analise", solucao: "reembolso", analise: "Placa queimada.", fabricante: "aguardando", acaoCorretiva: "Pedido laudo à fábrica." },
    });
    expect(r.status).toBe(200);
    const d = await r.json();
    expect(d.conferenciaRotulo).toBe("Voltou com defeito de funcionamento");
    expect(d.qualidade).toMatchObject({ lote: "L-2026-11", risco: "em_analise", solucao: "reembolso", fabricante: "aguardando" });
    expect(d.qualidade.por).toBeTruthy();
    const det = await (await s.painel("GET", `/ocorrencias/${caso}`)).json();
    const hist = JSON.stringify(det.eventos);
    expect(hist).toContain("Risco à segurança: Em análise.");
    expect(hist).toContain("Tratativa com o fabricante: Aguardando retorno.");
  });

  it("muda só o campo enviado e mantém os outros", async () => {
    const r = await s.painel("PATCH", `/ocorrencias/${caso}/devolucao`, { qualidade: { risco: "nao", fabricante: "reconheceu" } });
    const d = await r.json();
    expect(d.qualidade).toMatchObject({ lote: "L-2026-11", risco: "nao", solucao: "reembolso", fabricante: "reconheceu", analise: "Placa queimada." });
  });

  it("recusa valor fora da lista", async () => {
    const r = await s.painel("PATCH", `/ocorrencias/${caso}/devolucao`, { qualidade: { risco: "talvez" } });
    expect(r.status).toBe(400);
  });

  it("o relatório de qualidade em CSV traz o caso com a análise", async () => {
    const r = await s.painel("GET", "/qualidade.csv");
    expect(r.status).toBe(200);
    const csv = await r.text();
    expect(csv).toContain("Risco à segurança");
    expect(csv).toContain(caso);
    expect(csv).toContain("L-2026-11");
    expect(csv).toContain("Fabricante reconheceu o defeito");
  });
});
