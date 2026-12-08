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

describe("arquivos da tratativa com o fornecedor (v1.34.0)", () => {
  const enviar = (arquivos: [string, string][]) => {
    const f = new FormData();
    for (const [nome, conteudo] of arquivos) f.append("arquivos", new Blob([conteudo]), nome);
    return fetch(s.url + `/api/admin/ocorrencias/${caso}/qualidade/anexos`, { method: "POST", headers: { cookie: s.cookie, "x-requested-with": "painel" }, body: f });
  };

  it("anexa, lista na devolução, baixa como arquivo e entra no relatório", async () => {
    const r = await enviar([["conversa-fornecedor.txt", "Fornecedor: vamos analisar o lote."], ["laudo técnico.pdf", "%PDF-1.4 teste"]]);
    expect(r.status).toBe(201);
    const lista = await r.json();
    expect(lista.map((a: any) => a.original)).toEqual(["conversa-fornecedor.txt", "laudo técnico.pdf"]);
    const d = await (await s.painel("GET", `/ocorrencias/${caso}/devolucao`)).json();
    expect(d.qualidadeAnexos).toHaveLength(2);
    const baixa = await s.painel("GET", `/qualidade/anexos/${lista[0].id}`);
    expect(baixa.status).toBe(200);
    expect(baixa.headers.get("content-disposition")).toContain("attachment");
    expect(await baixa.text()).toContain("vamos analisar");
    const csv = await (await s.painel("GET", "/qualidade.csv")).text();
    expect(csv).toContain("Arquivos da tratativa");
    expect(csv).toContain("laudo técnico.pdf");
    const hist = JSON.stringify((await (await s.painel("GET", `/ocorrencias/${caso}`)).json()).eventos);
    expect(hist).toContain("2 arquivo(s) anexado(s)");
  });

  it("recusa tipo não aceito e remove arquivo", async () => {
    expect((await enviar([["programa.exe", "MZ"]])).status).toBe(400);
    const d = await (await s.painel("GET", `/ocorrencias/${caso}/devolucao`)).json();
    const r = await s.painel("DELETE", `/qualidade/anexos/${d.qualidadeAnexos[0].id}`);
    expect(r.status).toBe(200);
    expect(await r.json()).toHaveLength(1);
  });

  it("aceita a tratativa 'Ação corretiva implementada'", async () => {
    const r = await s.painel("PATCH", `/ocorrencias/${caso}/devolucao`, { qualidade: { fabricante: "acao_implementada" } });
    expect((await r.json()).qualidade.fabricante).toBe("acao_implementada");
  });
});

describe("histórico de qualidade guardado (v1.34.0)", () => {
  it("guarda cada mudança com o texto, mantém o histórico na anonimização e bloqueia a exclusão no prazo", async () => {
    await s.painel("PATCH", `/ocorrencias/${caso}/devolucao`, { qualidade: { acaoCorretiva: "Novo fornecedor do botão desde o lote 12." } });
    const d = await (await s.painel("GET", `/ocorrencias/${caso}/devolucao`)).json();
    const textos = d.qualidadeHistorico.map((x: any) => x.texto).join("\n");
    expect(textos).toContain("Como o produto voltou: Voltou com defeito de funcionamento.");
    expect(textos).toContain("Ação corretiva e verificação de eficácia: Novo fornecedor do botão desde o lote 12.");
    expect(textos).toContain("arquivo(s) anexado(s)");
    expect(textos).toContain("tirado da lista");
    expect(d.qualidadeGuardadaAte).toBeTruthy();

    const ex = await s.painel("POST", `/ocorrencias/${caso}/excluir`, { confirmar: "EXCLUIR" });
    expect(ex.status).toBe(409);
    expect((await ex.json()).erro).toContain("Inmetro");

    const an = await s.painel("POST", `/ocorrencias/${caso}/anonimizar`, { confirmar: "ANONIMIZAR" });
    expect(an.status).toBe(200);
    const depois = await (await s.painel("GET", `/ocorrencias/${caso}/devolucao`)).json();
    expect(depois.qualidadeHistorico.length).toBe(d.qualidadeHistorico.length);
    expect(depois.qualidade.acaoCorretiva).toContain("Novo fornecedor");
    expect(depois.qualidadeAnexos.length).toBeGreaterThan(0);

    const csv = await (await s.painel("GET", "/qualidade-historico.csv")).text();
    expect(csv).toContain("O que mudou");
    expect(csv).toContain("Novo fornecedor do botão");
  });

  it("lista os casos recentes para o Gerente IA, sem dado do cliente", async () => {
    const r = await (await s.painel("GET", "/qualidade/casos?dias=7")).json();
    const c = r.casos.find((x: any) => x.protocolo === caso);
    expect(c).toBeTruthy();
    expect(c.conferenciaChave).toBe("defeito_funcionamento");
    expect(JSON.stringify(c)).not.toContain("cliente@teste.local");
  });
});

describe("backups mensais (v1.34.0)", () => {
  it("guarda os diários mais novos e o primeiro de cada mês", async () => {
    const { backupsParaApagar } = await import("../src/rotinas.js");
    const nomes = ["2026-12-08", "2026-12-07", "2026-12-01", "2026-11-30", "2026-11-02", "2026-11-01", "2026-10-15", "2025-01-01"]
      .map((d) => `ocorrencias-${d}.db`);
    expect(backupsParaApagar(nomes, 2, 3)).toEqual(["ocorrencias-2026-11-30.db", "ocorrencias-2026-11-02.db", "ocorrencias-2025-01-01.db"]);
  });
});
