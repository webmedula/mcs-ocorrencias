import { afterAll, beforeAll, describe, expect, it } from "vitest";

// v1.22.0: "Para tratar" x "Acompanhando no ML"
const { db } = await import("../src/db.js");
const { novaOcorrencia, subir } = await import("./ajuda.js");
type Servidor = Awaited<ReturnType<typeof subir>>;

let s: Servidor;
beforeAll(async () => { s = await subir(); });
afterAll(async () => { await s.fechar(); });

let n = 0;
function casoMl(statusDev: string | null = "em_transito") {
  n++;
  const id = Number(db.prepare(
    `INSERT INTO ocorrencias (protocolo, canal, pedido, tipo, descricao, nome, email, origem, ml_claim_id)
     VALUES (?, 'mercado_livre', ?, 'defeito', 'x', 'Comprador', '', 'ml', ?)`,
  ).run(`MCS-TRAT-${n}`, `20009900000${n}`, `TR${n}`).lastInsertRowid);
  if (statusDev) db.prepare("INSERT INTO devolucoes (ocorrencia_id, status, rastreio) VALUES (?,?,?)").run(id, statusDev, `RASTRO${n}X`);
  return { id, protocolo: `MCS-TRAT-${n}`, rastreio: `RASTRO${n}X` };
}
const lista = async (vista: string) => (await (await s.painel("GET", `/ocorrencias?vista=${vista}`)).json());
const protocolos = (d: any) => d.itens.map((i: any) => i.protocolo);

describe("Para tratar x Acompanhando no ML", () => {
  it("caso do ML sem ninguém mexer fica em Acompanhando; formulário fica em Para tratar; a busca acha tudo", async () => {
    const ml = casoMl();
    const site = await novaOcorrencia(s.url);
    const tratar = await lista("tratar");
    expect(protocolos(tratar)).toContain(site);
    expect(protocolos(tratar)).not.toContain(ml.protocolo);
    expect(protocolos(await lista("acompanhando"))).toContain(ml.protocolo);
    expect(tratar.acompanhando).toBeGreaterThan(0);
    const busca = await (await s.painel("GET", `/ocorrencias?q=${ml.protocolo}`)).json();
    expect(protocolos(busca)).toContain(ml.protocolo);
    const det = await (await s.painel("GET", `/ocorrencias/${ml.protocolo}`)).json();
    expect(det.paraTratar).toBe(false);
  });

  it("bipar o pacote traz para tratar e marca a devolução como recebida, a conferir", async () => {
    const ml = casoMl("em_transito");
    const r = await (await s.painel("GET", `/bipar?codigo=${ml.rastreio}`)).json();
    expect(r.itens[0]).toMatchObject({ protocolo: ml.protocolo, devolucao: "recebida" });
    expect(protocolos(await lista("tratar"))).toContain(ml.protocolo);
    expect((db.prepare("SELECT status FROM devolucoes WHERE ocorrencia_id = ?").get(ml.id) as any).status).toBe("recebida");
    // v1.22.1: e aparece em "Para tratar" na aba Devoluções
    const dev = await (await s.painel("GET", "/devolucoes")).json();
    expect(dev.itens.map((i: any) => i.protocolo)).toContain(ml.protocolo);
    expect(dev.contagem.recebida).toBeGreaterThan(0);
  });

  it("botão Trazer para tratar e qualquer ação de alguém da equipe também trazem", async () => {
    const a = casoMl(null);
    await s.painel("POST", `/ocorrencias/${a.protocolo}/tratar`);
    expect(protocolos(await lista("tratar"))).toContain(a.protocolo);
    const b = casoMl(null);
    await s.painel("PATCH", `/ocorrencias/${b.protocolo}/status`, { status: "em_analise" });
    expect(protocolos(await lista("tratar"))).toContain(b.protocolo);
  });
});
