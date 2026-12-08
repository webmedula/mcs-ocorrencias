// Central de Ocorrências v1.13.0 — painel interno
(function () {
  const $ = (s) => document.querySelector(s);
  const DESFECHOS_ML = ["em_analise", "chat_ml", "disputa_ganha", "disputa_perdida", "finalizado_sem_disputa"];
  const STATUS_INT = { nova: "Nova", em_analise: "Em análise", aguardando_cliente: "Aguardando cliente", resolvida: "Resolvida" };
  const PAPEL = { gerente: "Gerente", atendimento: "Atendimento" };
  const CONFERENCIA = {
    ok: "Voltou em bom estado", defeito_funcionamento: "Voltou com defeito de funcionamento", danificado: "Voltou danificado", incompleto: "Voltou incompleto",
    diferente: "Voltou um produto diferente", sem_produto: "A caixa veio sem o produto", outro: "Outro problema",
  };
  // v1.33.0: análise de qualidade quando o produto volta com defeito de funcionamento (registro para o Inmetro)
  const RISCO_SEG = { sim: "Sim", nao: "Não", em_analise: "Em análise" };
  const SOLUCAO_CONS = { reembolso: "Reembolso", troca: "Troca por outro produto", reparo: "Conserto / reparo", credito: "Crédito ou desconto", nenhuma: "Nenhuma (fora da garantia)", pendente: "Ainda não definida" };
  const TRATATIVA_FAB = { nao_acionado: "Ainda não acionado", aguardando: "Aguardando retorno", reconheceu: "Fabricante reconheceu o defeito", nao_reconheceu: "Fabricante não reconheceu o defeito", resolvido: "Resolvido com o fabricante", acao_implementada: "Ação corretiva implementada", nao_se_aplica: "Não se aplica" };
  // v1.20.0: como voltou cada unidade do pedido (itens do Tiny)
  const ESTADO_UNIDADE = { ok: "Voltou em bom estado", defeito: "Voltou com defeito ou danificada", nao_voltou: "Não voltou", nao_devolvida: "Cliente ficou com o item" };
  // Motivos de contestação do ML (SRF2..SRF7); "conf" liga com o resultado da conferência
  const MOTIVOS_CONTESTACAO = [
    { id: "SRF2", nome: "O produto chegou danificado", foto: true, conf: "danificado" },
    { id: "SRF3", nome: "A devolução veio incompleta", foto: false, conf: "incompleto" },
    { id: "SRF4", nome: "O produto devolvido é diferente do enviado", foto: true, conf: "diferente" },
    { id: "SRF5", nome: "A embalagem veio sem o produto", foto: false, conf: "sem_produto" },
    { id: "SRF6", nome: "Outra falha no produto", foto: false, conf: "outro" },
    { id: "SRF7", nome: "A devolução não chegou", foto: false, conf: null },
  ];
  const DINHEIRO = { retained: "Retido pelo Mercado Livre", refunded: "Reembolsado ao comprador", available: "Liberado para você" };

  const estado = { eu: null, meta: null, filtro: { q: "", canal: "", status: "", origem: "", responsavel: "", pendencia: "", vista: "tratar", pagina: 1 }, aberto: null, aba: "ocorrencias", msgResp: "", devFiltro: { q: "", status: "", desfecho: "", vista: "tratar", pagina: 1 }, devMeta: null };

  // ---------- utilidades ----------
  function h(tag, attrs, ...filhos) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v == null) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const f of filhos.flat(Infinity)) if (f != null && f !== false) el.append(f.nodeType ? f : document.createTextNode(String(f)));
    return el;
  }
  const fmt = (iso) => (iso ? new Date(iso.replace(" ", "T") + "Z").toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—");
  const mostrar = (el, sim) => el.classList.toggle("oculto", !sim);
  const erroEm = (el, msg) => { el.textContent = msg || ""; mostrar(el, Boolean(msg)); };

  async function api(metodo, caminho, corpo) {
    const res = await fetch("/api/admin" + caminho, {
      method: metodo,
      credentials: "same-origin",
      headers: { "content-type": "application/json", "x-requested-with": "painel" },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (res.status === 401 && caminho !== "/login") { mostrarLogin(); }
    return { ok: res.ok, status: res.status, json };
  }

  // ---------- navegação ----------
  function mostrarLogin() {
    estado.eu = null;
    mostrar($("#menu"), false);
    for (const v of ["ocorrencias", "devolucoes", "produtos", "equipe", "numeros", "conta", "esqueci", "redefinir"]) mostrar($("#v-" + v), false);
    mostrar($("#v-login"), true);
    $("#l-senha").value = "";
    $("#l-email").focus();
  }

  function entrar(eu) {
    estado.eu = eu;
    for (const v of ["login", "esqueci", "redefinir"]) mostrar($("#v-" + v), false);
    mostrar($("#menu"), true);
    mostrar($("#aba-equipe"), eu.papel === "gerente");
    // v1.11.0: perfil Atendimento vê a própria fila e a busca, sem filtros, números e conta da venda
    document.body.classList.toggle("modo-equipe", eu.papel === "atendimento");
    $("#quem").textContent = `${eu.nome} · ${PAPEL[eu.papel] || ""}`;
    const qml = new URLSearchParams(location.search).get("ml");
    if (qml && eu.papel === "gerente") {
      history.replaceState(null, "", location.pathname + location.hash);
      abrirAba("equipe");
      const av = $("#ml-aviso");
      av.textContent = qml === "ok" ? "Mercado Livre conectado! As reclamações abertas estão sendo importadas." : "Não foi possível conectar ao Mercado Livre. Tente de novo.";
      mostrar(av, true);
      return;
    }
    // v1.22.2: o perfil Atendimento (funcionário das devoluções) trabalha só na aba Devoluções
    if (eu.papel === "atendimento") {
      carregarLista().then(() => { // carrega canais, tipos e equipe usados no quadro do caso
        abrirAba("devolucoes");
        const p = decodeURIComponent(location.hash.slice(1));
        if (/^MCS-/.test(p)) selecionar(p, false);
      });
      return;
    }
    abrirAba("ocorrencias");
  }

  // v1.22.1: um quadro de caso só, que vai para a aba aberta (Ocorrências ou Devoluções), com o mesmo layout
  function posicionarDetalhe(nome) {
    const box = $("#detalhe");
    const destino = nome === "devolucoes" ? $("#dv-duas") : $("#v-ocorrencias .duas");
    if (box && destino && box.parentElement !== destino) destino.append(box);
  }

  function abrirAba(nome) {
    estado.aba = nome;
    if (nome === "devolucoes" || nome === "ocorrencias") posicionarDetalhe(nome);
    for (const b of document.querySelectorAll(".aba")) b.classList.toggle("ativa", b.dataset.aba === nome);
    for (const v of ["ocorrencias", "devolucoes", "produtos", "equipe", "numeros", "conta", "esqueci", "redefinir"]) mostrar($("#v-" + v), v === nome);
    if (nome === "produtos") carregarProdutos();
    if (nome === "ocorrencias") { carregarLista().then(() => abrirDoHash()); }
    if (nome === "devolucoes") { carregarDevolucoes(); setTimeout(() => $("#bp-codigo")?.focus(), 0); }
    if (nome === "equipe") carregarEquipe();
    if (nome === "numeros") carregarNumeros();
    if (nome === "conta") api("GET", "/me").then((r) => { if (r.ok) $("#c-avisos").checked = Boolean(r.json.avisarEmail); });
  }

  // ---------- v1.35.0: dossiê do produto ----------
  let pdTimer = null;
  async function carregarProdutos() {
    const q = $("#pd-busca").value.trim();
    const r = await api("GET", "/produtos/busca?" + new URLSearchParams({ q }));
    if (!r.ok) return;
    const lista = $("#pd-lista");
    lista.replaceChildren(...r.json.produtos.map((p) => {
      const b = h("button", { type: "button", class: "pd-item" },
        p.foto ? h("img", { src: "/api/admin/produto-img/" + p.foto, alt: "", width: "48", height: "48", loading: "lazy" }) : h("span", { class: "pd-sem-foto", "aria-hidden": "true" }),
        h("span", { class: "pd-nome" }, h("strong", {}, p.titulo || p.sku || "Produto"), h("small", {}, (p.sku ? `SKU ${p.sku} · ` : "") + `último caso em ${fmt(p.ultimo).slice(0, 10)}`)),
        h("b", { class: "pd-n" }, `${p.casos} caso${p.casos === 1 ? "" : "s"}`));
      b.addEventListener("click", () => abrirDossie(p.chave));
      return h("li", {}, b);
    }));
    mostrar($("#pd-vazio"), r.json.produtos.length === 0);
  }
  $("#pd-busca").addEventListener("input", () => { clearTimeout(pdTimer); pdTimer = setTimeout(carregarProdutos, 300); });

  async function abrirDossie(chave) {
    const r = await api("GET", "/dossie?" + new URLSearchParams({ chave }));
    if (!r.ok) return;
    const d = r.json;
    const box = $("#pd-dossie");
    const voltar = h("button", { type: "button", class: "sec mini" }, "← Voltar à lista");
    voltar.addEventListener("click", () => { mostrar(box, false); mostrar($("#v-produtos .nao-imprimir"), true); });
    const imprimir = h("button", { type: "button", class: "sec mini" }, "Imprimir / salvar em PDF");
    imprimir.addEventListener("click", () => { for (const x of box.querySelectorAll("details")) x.open = true; window.print(); });
    const zip = h("a", { class: "botao-link", href: "/api/admin/dossie.zip?" + new URLSearchParams({ chave }) }, "Baixar tudo (.zip)");
    const linhasCont = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([k, v]) => h("li", {}, `${k}: `, h("b", {}, String(v))));
    const campo = (rot, v) => (v ? [h("dt", {}, rot), h("dd", {}, v)] : null);
    const caso = (c) => h("article", { class: "pd-caso" + (c.devolucao?.defeitoFuncionamento ? " defeito" : "") },
      h("header", {}, h("h3", {}, c.protocolo), h("span", {}, `${fmt(c.abertaEm)} · ${c.origem} · ${c.canal}`),
        c.devolucao?.defeitoFuncionamento ? h("span", { class: "selo-defeito" }, "Defeito de funcionamento") : null),
      h("dl", {},
        campo("Pedido", c.pedido), campo("Assunto", c.assunto), campo("Status", c.status), campo("Desfecho", c.desfecho),
        campo("Relato", c.relato),
        c.devolucao ? [campo("Devolução", c.devolucao.status), campo("Recebida em", c.devolucao.recebidaEm ? fmt(c.devolucao.recebidaEm) : null),
          campo("Como voltou", c.devolucao.comoVoltou), campo("Motivo real", c.devolucao.motivoReal), campo("Observações", c.devolucao.observacoes),
          campo("Conferido por", c.devolucao.conferidaPor ? `${c.devolucao.conferidaPor} em ${fmt(c.devolucao.conferidaEm)}` : null)] : null,
        c.qualidade ? [campo("Modelo / lote", c.qualidade.lote), campo("Risco à segurança", c.qualidade.risco), campo("Solução ao consumidor", c.qualidade.solucao),
          campo("Análise do defeito", c.qualidade.analise), campo("Tratativa com o fabricante", c.qualidade.fabricante), campo("Ação corretiva", c.qualidade.acaoCorretiva)] : null),
      c.fotos.length ? h("div", { class: "pd-fotos" }, h("h4", {}, `Fotos do cliente (${c.fotos.length})`),
        h("div", { class: "fotos-p" }, c.fotos.map((f) => h("a", { href: `/api/admin/anexos/${f.id}`, target: "_blank", rel: "noopener" },
          h("img", { src: `/api/admin/anexos/${f.id}`, alt: `Foto do cliente: ${f.original}`, loading: "lazy", width: "120", height: "120" }))))) : null,
      c.arquivos.length ? h("div", { class: "pd-arqs" }, h("h4", {}, `Arquivos da tratativa (${c.arquivos.length})`),
        h("div", { class: "fotos-p" }, c.arquivos.filter((a) => /^image\//.test(a.mime)).map((a) => h("a", { href: `/api/admin/qualidade/anexos/${a.id}`, target: "_blank", rel: "noopener" },
          h("img", { src: `/api/admin/qualidade/anexos/${a.id}`, alt: a.original, loading: "lazy", width: "120", height: "120" })))),
        h("ul", {}, c.arquivos.map((a) => h("li", {}, h("a", { href: `/api/admin/qualidade/anexos/${a.id}` }, a.original), h("small", {}, ` · ${a.por || "—"} · ${fmt(a.em)}`))))) : null,
      c.historico.length ? h("details", { class: "pd-hist" }, h("summary", {}, `Histórico da tratativa (${c.historico.length})`),
        h("ol", {}, c.historico.map((x) => h("li", {}, h("small", {}, `${fmt(x.em)} · ${x.autor || "—"}`), " ", x.texto)))) : null);
    box.replaceChildren(
      h("div", { class: "pd-acoes nao-imprimir" }, voltar, imprimir, zip),
      h("div", { class: "pd-cabeca" },
        d.produto.foto ? h("img", { src: "/api/admin/produto-img/" + d.produto.foto, alt: "", width: "96", height: "96" }) : null,
        h("div", {}, h("p", { class: "pd-rot" }, "Dossiê do produto"), h("h1", { class: "menor" }, d.produto.titulo || d.produto.sku || "Produto"),
          h("p", {}, (d.produto.sku ? `SKU ${d.produto.sku} · ` : "") + `${d.total} caso${d.total === 1 ? "" : "s"} · ${d.defeitosFuncionamento} com defeito de funcionamento · gerado em ${new Date().toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}`))),
      h("div", { class: "pd-resumo" },
        h("div", {}, h("h4", {}, "Por assunto"), h("ul", {}, linhasCont(d.porAssunto))),
        Object.keys(d.porComoVoltou).length ? h("div", {}, h("h4", {}, "Como voltou"), h("ul", {}, linhasCont(d.porComoVoltou))) : null),
      ...d.casos.map(caso));
    mostrar($("#v-produtos .nao-imprimir"), false);
    mostrar(box, true);
    window.scrollTo(0, 0);
  }

  // ---------- ocorrências ----------
  async function carregarLista() {
    const f = estado.filtro;
    const q = new URLSearchParams({ q: f.q, canal: f.canal, status: f.status, origem: f.origem, responsavel: f.responsavel, pendencia: f.pendencia, vista: f.vista || "tratar", pagina: String(f.pagina) });
    const r = await api("GET", "/ocorrencias?" + q);
    if (!r.ok) return;
    const d = r.json;
    if (!estado.meta) montarFiltros(d);
    estado.meta = d;
    renderKpis(d.contagem);
    renderVistas(d);
    const corpo = $("#linhas");
    corpo.replaceChildren();
    for (const o of d.itens) {
      const tr = h("tr", { class: "item-oc" + (o.protocolo === estado.aberto ? " sel" : ""), tabindex: "0", "data-p": o.protocolo, role: "button", "aria-label": `Abrir ${o.protocolo}` },
        h("td", {}, o.produto?.foto ? h("img", { class: "mini-prod", src: "/api/admin/produto-img/" + o.produto.foto, alt: "", width: "44", height: "44", loading: "lazy" }) : null,
          h("strong", {}, o.protocolo, o.origem === "ml" ? h("span", { class: "sel-ml" }, "ML") : null, o.devolucao ? h("span", { class: "sel-ml dev", title: "Tem devolução" }, "DEV") : null, o.pendencia_ml === "aguardando" ? h("span", { class: "sel-ml pend", title: "Aguardando retorno do Mercado Livre" }, "ML?") : null), h("small", {}, `${o.nome} · ${fmt(o.criado_em)}`), o.responsavel ? h("small", { class: "resp-lista" }, "Fila: " + o.responsavel) : null, prazoEl(o), h("small", { class: "so-m" }, `${d.canais[o.canal] || o.canal} · ${d.tipos[o.tipo] || o.tipo}`)),
        h("td", { class: "col-m" }, d.canais[o.canal] || o.canal),
        h("td", { class: "col-m" }, d.tipos[o.tipo] || o.tipo),
        h("td", {}, h("span", { class: "etiqueta " + o.status }, STATUS_INT[o.status] || o.status)),
      );
      const abrir = () => selecionar(o.protocolo);
      tr.addEventListener("click", abrir);
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); abrir(); } });
      corpo.append(tr);
    }
    const equipe = estado.eu?.papel === "atendimento";
    const buscando = Boolean(f.q);
    if (equipe) {
      $("#lista-titulo").textContent = buscando ? `Resultado da busca por "${f.q}"` : "Minha fila";
      mostrar($("#lista-ajuda"), !buscando);
    }
    $("#vazio").textContent = equipe && !buscando
      ? "Sua fila está vazia. Busque um caso pelo protocolo, pedido, comprador ou rastreio, ou aguarde o gerente enviar um para você."
      : !buscando && (f.vista || "tratar") === "tratar" ? "Nada para tratar agora. Os casos do Mercado Livre que ninguém mexeu ficam em Acompanhando no ML."
      : "Nenhuma ocorrência encontrada.";
    mostrar($("#vazio"), d.itens.length === 0);
    const paginas = Math.max(1, Math.ceil(d.total / d.porPagina));
    $("#p-info").textContent = `${d.total} ocorrência${d.total === 1 ? "" : "s"} · página ${d.pagina} de ${paginas}`;
    $("#p-ant").disabled = d.pagina <= 1;
    $("#p-prox").disabled = d.pagina >= paginas;
    if (estado.aba === "devolucoes") carregarDevolucoes(); // v1.22.1: o caso aberto ao lado mudou
  }

  // Prazo do Mercado Livre: vermelho quando falta menos de 24 h
  function prazoEl(o) {
    if (o.origem !== "ml" || !o.prazo_em || o.status === "resolvida") return null;
    const t = new Date(o.prazo_em.replace(" ", "T") + (o.prazo_em.includes("Z") ? "" : "Z")).getTime();
    if (Number.isNaN(t)) return null;
    const falta = t - Date.now();
    const urgente = falta < 24 * 3600 * 1000;
    return h("small", { class: "prazo" + (urgente ? " urgente" : "") }, falta < 0 ? "Prazo vencido" : `Responder até ${fmt(o.prazo_em)}`);
  }

  function montarFiltros(d) {
    for (const [k, v] of Object.entries(d.canais)) $("#f-canal").append(h("option", { value: k }, v));
    for (const k of Object.keys(d.status)) $("#f-status").append(h("option", { value: k }, STATUS_INT[k] || k));
    for (const u of d.equipe || []) $("#f-responsavel").append(h("option", { value: String(u.id) }, "Fila de " + u.nome));
  }

  // v1.22.0: caso do ML que ninguém mexeu fica em "Acompanhando no ML"; o botão traz para "Para tratar"
  function faixaAcompanhando(o) {
    if (o.origem !== "ml" || o.paraTratar !== false) return null;
    const b = h("button", { type: "button", class: "sec mini" }, "Trazer para tratar");
    b.addEventListener("click", async () => {
      b.disabled = true;
      const r = await api("POST", `/ocorrencias/${encodeURIComponent(o.protocolo)}/tratar`);
      if (r.ok) { await selecionar(o.protocolo, false); await carregarLista(); } else b.disabled = false;
    });
    return h("div", { class: "faixa neutro acompanhando" },
      h("span", {}, "Acompanhando no ML: ninguém da MCS mexeu neste caso ainda. Bipar o pacote ou qualquer ação traz para tratar."), b);
  }

  // v1.22.0: abas da lista: "Para tratar" (padrão) e "Acompanhando no ML"
  function renderVistas(d, box = $("#vistas"), filtro = estado.filtro, recarregar = carregarLista) {
    if (!box) return;
    const equipe = estado.eu?.papel === "atendimento";
    mostrar(box, !equipe && !filtro.q);
    if (equipe) return;
    box.replaceChildren(...[["tratar", "Para tratar", d.paraTratar], ["acompanhando", "Acompanhando no ML", d.acompanhando]].map(([k, rot, n]) => {
      const sel = (filtro.vista || "tratar") === k;
      const b = h("button", { type: "button", role: "tab", class: "vista" + (sel ? " sel" : ""), "aria-selected": String(sel) },
        rot, h("b", {}, String(n ?? 0)));
      b.addEventListener("click", () => { filtro.vista = k; filtro.pagina = 1; recarregar(); });
      return b;
    }));
  }

  function renderKpis(contagem) {
    const box = $("#kpis");
    box.replaceChildren();
    const pend = estado.meta?.pendencias ?? 0;
    if (pend || estado.filtro.pendencia === "aguardando") {
      const b = h("button", { type: "button", class: `kpi pendml${estado.filtro.pendencia === "aguardando" ? " sel" : ""}`, "aria-pressed": String(estado.filtro.pendencia === "aguardando") },
        "Aguardando retorno do ML", h("b", {}, String(pend)));
      b.addEventListener("click", () => { estado.filtro.pendencia = estado.filtro.pendencia === "aguardando" ? "" : "aguardando"; estado.filtro.pagina = 1; $("#f-pendencia").value = estado.filtro.pendencia; carregarLista(); });
      box.append(b);
    }
    for (const k of ["nova", "em_analise", "aguardando_cliente", "resolvida"]) {
      const b = h("button", { type: "button", class: `kpi ${k}${estado.filtro.status === k ? " sel" : ""}`, "aria-pressed": String(estado.filtro.status === k) },
        STATUS_INT[k], h("b", {}, String(contagem[k] ?? 0)));
      b.addEventListener("click", () => {
        estado.filtro.status = estado.filtro.status === k ? "" : k;
        estado.filtro.pagina = 1;
        $("#f-status").value = estado.filtro.status;
        carregarLista();
      });
      box.append(b);
    }
  }

  function abrirDoHash() {
    const p = decodeURIComponent(location.hash.slice(1));
    if (p && /^[A-Za-z0-9-]{6,40}$/.test(p) && p !== estado.aberto) selecionar(p, false);
  }

  async function selecionar(protocolo, rolar = true) {
    estado.aberto = protocolo;
    history.replaceState(null, "", "#" + encodeURIComponent(protocolo));
    for (const tr of document.querySelectorAll("#linhas tr, #dv-linhas tr")) tr.classList.toggle("sel", tr.dataset.p === protocolo);
    const r = await api("GET", "/ocorrencias/" + encodeURIComponent(protocolo));
    const box = $("#detalhe");
    box.replaceChildren();
    if (!r.ok) { box.append(h("p", { class: "vazio" }, r.json.erro || "Não foi possível abrir.")); return; }
    renderDetalhe(box, r.json);
    if (rolar && window.matchMedia("(max-width: 1100px)").matches) { box.scrollIntoView({ behavior: "smooth", block: "start" }); box.focus({ preventScroll: true }); }
  }

  // Seletor de modelos de resposta: preenche o campo com o texto já personalizado
  function seletorModelo(o, campo) {
    const sel = h("select", { "aria-label": "Inserir modelo de resposta", class: "modelo-sel oculto" }, h("option", { value: "" }, "Inserir modelo de resposta…"));
    api("GET", "/modelos?protocolo=" + encodeURIComponent(o.protocolo)).then((r) => {
      if (!r.ok || !r.json.length) return;
      for (const m of r.json) sel.append(h("option", { value: m.id }, m.titulo));
      sel.addEventListener("change", () => {
        const m = r.json.find((x) => String(x.id) === sel.value);
        if (m) { campo.value = m.texto_pronto; campo.focus(); }
        sel.value = "";
      });
      mostrar(sel, true);
    });
    return sel;
  }

  function botaoLgpd(o, acao, rotulo, aviso) {
    const b = h("button", { type: "button", class: "sec mini perigo" }, rotulo);
    b.addEventListener("click", async () => {
      const palavra = acao === "excluir" ? "EXCLUIR" : "ANONIMIZAR";
      const t = window.prompt(`${aviso}\n\nPara confirmar, digite ${palavra}:`);
      if (!t) return;
      const r = await api("POST", `/ocorrencias/${encodeURIComponent(o.protocolo)}/${acao}`, { confirmar: t });
      if (!r.ok) { window.alert(r.json.erro || "Não foi possível concluir."); return; }
      if (acao === "excluir") { estado.aberto = null; history.replaceState(null, "", location.pathname); $("#detalhe").replaceChildren(h("p", { class: "vazio" }, "Ocorrência excluída.")); }
      else await selecionar(o.protocolo, false);
      carregarLista();
    });
    return b;
  }

  // v1.27.1: "Pedido não encontrado no Tiny" com botão para procurar de novo (venda, carrinho e "S" + envio)
  function faixaTinyNaoAchado(o) {
    const msg = h("span", { class: "oculto", role: "status" });
    const bt = h("button", { type: "button", class: "sec mini" }, "Procurar de novo no Tiny");
    bt.addEventListener("click", async () => {
      bt.disabled = true; bt.textContent = "Procurando…";
      const r = await api("POST", `/ocorrencias/${encodeURIComponent(o.protocolo)}/tiny/buscar`);
      bt.disabled = false; bt.textContent = "Procurar de novo no Tiny";
      if (r.ok && r.json.status === "encontrado") { await selecionar(o.protocolo, false); return; }
      msg.textContent = r.ok
        ? r.json.status === "erro" ? ` Falha ao consultar o Tiny: ${r.json.erro || ""}` : ` Procurei por ${r.json.tentativas.join(", ")} e não achei. Me diga qual número aparece neste pedido no Tiny.`
        : " " + (r.json.erro || "Não foi possível consultar o Tiny.");
      mostrar(msg, true);
    });
    return h("div", { class: "faixa aviso-f" }, o.origem === "ml" ? "Pedido não encontrado no Tiny. " : "Pedido não encontrado no Tiny. Confira o número com o cliente. ",
      o.origem === "ml" ? bt : null, msg);
  }

  function renderDetalhe(box, o) {
    const m = estado.meta;
    const tiny = o.tiny_status === "encontrado" && o.tiny
      ? h("div", { class: "faixa ok" }, h("span", {}, h("strong", {}, `Pedido #${o.tiny.numero} no Tiny. `), `${o.tiny.situacao} · R$ ${o.tiny.valor} · ${o.tiny.cliente}`))
      : o.tiny_status === "nao_encontrado" ? faixaTinyNaoAchado(o)
      : o.tiny_status === "erro" ? h("div", { class: "faixa aviso-f" }, "Falha ao consultar o Tiny no momento do registro.")
      : h("div", { class: "faixa neutro" }, "Integração com o Tiny desligada.");

    const seletor = h("select", { id: "d-status", "aria-label": "Mudar status" },
      Object.keys(m.status).map((k) => h("option", { value: k, selected: k === o.status }, STATUS_INT[k] || k)));
    const msgStatus = h("p", { class: "msg-ok oculto", role: "status" });
    seletor.addEventListener("change", async () => {
      seletor.disabled = true;
      const r = await api("PATCH", `/ocorrencias/${encodeURIComponent(o.protocolo)}/status`, { status: seletor.value });
      if (r.ok) { await selecionar(o.protocolo, false); await carregarLista(); }
      else { seletor.disabled = false; msgStatus.textContent = r.json.erro || "Não foi possível mudar o status."; mostrar(msgStatus, true); }
    });

    const fotos = o.anexos.length
      ? h("div", { class: "fotos-p" }, o.anexos.map((a) =>
          h("a", { href: `/api/admin/anexos/${a.id}`, target: "_blank", rel: "noopener", "aria-label": `Abrir foto ${a.original}` },
            h("img", { src: `/api/admin/anexos/${a.id}`, alt: `Foto enviada pelo cliente: ${a.original}`, loading: "lazy", width: "84", height: "84" }))))
      : h("p", { class: "aviso" }, "O cliente não enviou fotos.");

    const hist = h("ul", { class: "hist-p" }, [...o.eventos].reverse().map((e) => {
      const interna = !e.publico;
      const rotulo = e.do_cliente ? ["Cliente escreveu", "cli"] : interna ? ["Nota interna", ""] : !e.autor ? ["Sistema", "sis"] : ["Cliente vê", "pub"];
      return h("li", {},
        h("span", { class: "tipo " + rotulo[1] }, rotulo[0]), e.texto,
        h("div", {}, h("time", {}, fmt(e.criado_em)), e.autor ? h("span", { class: "autor" }, ` · ${e.autor}`) : null));
    }));

    const notaTxt = h("textarea", { id: "d-nota", rows: "2", maxlength: "3000" });
    const notaMsg = h("p", { class: "msg-ok oculto", role: "status" });
    const formNota = h("form", { class: "acao nota-int", novalidate: true },
      h("label", { for: "d-nota" }, "Nota interna ", h("span", { class: "dica" }, "(só a equipe vê)")), notaTxt, notaMsg,
      h("button", { type: "submit", class: "sec mini" }, "Salvar nota"));
    formNota.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (notaTxt.value.trim().length < 2) return;
      const r = await api("POST", `/ocorrencias/${encodeURIComponent(o.protocolo)}/notas`, { texto: notaTxt.value });
      if (r.ok) { await selecionar(o.protocolo, false); } else { notaMsg.textContent = r.json.erro || "Não foi possível salvar."; mostrar(notaMsg, true); }
    });

    const ehMl = o.origem === "ml" && o.ml;
    const respTxt = h("textarea", { id: "d-resp", rows: "3", maxlength: "3000" });
    const respMsg = h("p", { class: "msg-ok oculto", role: "status" });
    if (estado.msgResp && !ehMl) { respMsg.textContent = estado.msgResp; mostrar(respMsg, true); estado.msgResp = ""; }
    const formResp = h("form", { class: "acao", novalidate: true },
      h("label", { for: "d-resp" }, "Resposta ao cliente ", h("span", { class: "dica" }, "(vai por e-mail e aparece na consulta)")), ehMl ? null : seletorModelo(o, respTxt), respTxt, respMsg,
      h("button", { type: "submit", class: "mini" }, "Enviar resposta"));
    formResp.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (respTxt.value.trim().length < 2) return;
      const btn = formResp.querySelector("button"); btn.disabled = true;
      const r = await api("POST", `/ocorrencias/${encodeURIComponent(o.protocolo)}/resposta`, { texto: respTxt.value });
      btn.disabled = false;
      if (r.ok) {
        const aviso = r.json.emailEnviado ? "" : " (o e-mail não pôde ser enviado; a resposta aparece na consulta do cliente)";
        estado.msgResp = "Resposta registrada" + aviso + ".";
        await selecionar(o.protocolo, false);
      } else { respMsg.textContent = r.json.erro || "Não foi possível enviar."; mostrar(respMsg, true); }
    });

    const lgpd = h("div", { class: "lgpd" },
      h("h3", {}, "Dados pessoais (LGPD)"),
      h("p", { class: "aviso" }, o.anonimizada ? "Os dados pessoais desta ocorrência já foram removidos." : "A pedido do titular: baixe uma cópia dos dados ou remova-os."),
      h("div", { class: "acoes-u" },
        o.anonimizada ? null : h("a", { class: "botao-link", href: `/api/admin/ocorrencias/${encodeURIComponent(o.protocolo)}/exportar` }, "Baixar dados do titular"),
        !o.anonimizada && estado.eu.papel === "gerente" ? botaoLgpd(o, "anonimizar", "Anonimizar", "Remove nome, e-mail, telefone, relato e fotos, mas mantém a ocorrência para as estatísticas.") : null,
        estado.eu.papel === "gerente" ? botaoLgpd(o, "excluir", "Excluir tudo", "Apaga a ocorrência inteira, com histórico e fotos. Não dá para desfazer.") : null));

    const cabecalho = [
      h("div", { class: "cab" }, h("h2", {}, o.protocolo), h("span", { class: "etiqueta " + o.status }, STATUS_INT[o.status] || o.status)),
      h("p", { class: "meta" }, `${m.canais[o.canal] || o.canal} · pedido ${o.pedido} · ${m.tipos[o.tipo] || o.tipo}`),
      ehMl
        ? h("p", { class: "meta" }, `Comprador ${o.nome} (o Mercado Livre não informa o e-mail) · aberta em ${fmt(o.criado_em)}`)
        : h("p", { class: "meta" }, `${o.nome} · `, h("a", { href: "mailto:" + o.email }, o.email), o.telefone ? ` · ${o.telefone}` : "", ` · aberta em ${fmt(o.criado_em)}`),
      faixaAcompanhando(o),
    ];
    const resto = () => [
      h("h3", {}, ehMl ? "Descrição" : "Relato do cliente"), h("p", { class: "relato" }, o.descricao),
      ...(ehMl ? [] : [h("h3", {}, `Fotos (${o.anexos.length})`), fotos]),
      blocoPesquisa(o),
      o.anonimizada ? h("p", { class: "faixa neutro" }, "Dados pessoais removidos: não é possível responder o cliente.") : null,
      formNota, o.anonimizada || ehMl ? null : formResp,
      h("h3", {}, "Histórico"), hist, lgpd,
    ];
    // v1.27.0: com devolução, o desfecho fica na aba Conferência (junto do botão Salvar)
    const acoesCaso = () => h("div", { class: "acoes-caso" },
      h("div", { class: "acao" }, h("label", { for: "d-status" }, "Mudar status"), seletor, msgStatus),
      blocoResponsavel(o),
      o.devolucao ? null : blocoDesfecho(o));
    const plano = (xs) => xs.flat(Infinity).filter((x) => x != null && x !== false);

    // v1.21.0: com devolução, a tela se divide em duas abas. "Conferência" tem só o que o funcionário usa ao abrir o pacote.
    const dev = partesDevolucao(o);
    if (dev) {
      const d = o.devolucao;
      const situacao = h("p", { class: "meta" }, `Devolução: ${d.statusRotulo}${d.envio.rastreio ? ` · rastreio ${d.envio.rastreio}` : ""}`);
      const painelConf = h("div", { class: "painel-aba", role: "tabpanel", id: "aba-conf" },
        ...plano([blocoProdutos(o), tiny, dev.conf, dev.custos, dev.desfecho, dev.salvar]));
      // v1.22.2: na aba Devoluções o caso fica só com o que importa para a devolução (sem conversa do ML, relato e LGPD)
      const modoDev = estado.aba === "devolucoes";
      const linkCompleto = modoDev && estado.eu?.papel === "gerente"
        ? h("p", { class: "aviso" }, h("a", { class: "link", href: "#" + encodeURIComponent(o.protocolo),
            onclick: (ev) => { ev.preventDefault(); estado.aberto = null; abrirAba("ocorrencias"); } }, "Ver o caso completo na aba Ocorrências"))
        : null;
      const painelDet = h("div", { class: "painel-aba", role: "tabpanel", id: "aba-det" },
        ...plano(modoDev
          ? [dev.info, acoesCaso(), blocoConta(o), formNota, h("h3", {}, "Histórico"), hist, linkCompleto]
          : [acoesCaso(), ...(ehMl ? [blocoMl(o), o.anonimizada ? null : formMl(o)] : []), dev.info, blocoConta(o), resto()]));
      const botoes = [["conf", "Conferência"], ["det", modoDev ? "Detalhes da devolução" : "Detalhes do caso"]].map(([k, rot]) =>
        h("button", { type: "button", role: "tab", class: "aba-caso", "aria-controls": `aba-${k}`, "data-aba": k }, rot));
      const mostrarAba = (k) => {
        estado.abaCaso = k;
        for (const b of botoes) b.setAttribute("aria-selected", String(b.dataset.aba === k));
        painelConf.hidden = k !== "conf"; painelDet.hidden = k !== "det";
      };
      for (const b of botoes) b.addEventListener("click", () => mostrarAba(b.dataset.aba));
      mostrarAba(estado.abaCaso === "det" && !dev.conf.classList.contains("bipado") ? "det" : "conf");
      box.append(...plano([cabecalho, situacao, h("div", { class: "abas-caso", role: "tablist" }, botoes), painelConf, painelDet]));
      return;
    }

    const partes = [
      cabecalho,
      blocoProdutos(o),
      tiny,
      acoesCaso(),
      ...(ehMl ? [blocoMl(o), o.anonimizada ? null : formMl(o)] : []),
      blocoConta(o),
      resto(),
    ];
    box.append(...plano(partes));
  }

  // Responsável: seletor com a equipe ativa e atalho "Assumir"
  function blocoResponsavel(o) {
    const equipe = estado.meta?.equipe || [];
    const atual = o.responsavel;
    const opcoes = [...equipe];
    if (atual && !opcoes.some((u) => u.id === atual.id)) opcoes.push({ id: atual.id, nome: atual.nome + " (desativado)" });
    const sel = h("select", { id: "d-resp-pessoa" }, h("option", { value: "" }, "Ninguém (sem fila)"),
      opcoes.map((u) => h("option", { value: String(u.id), selected: atual?.id === u.id }, u.nome)));
    const msg = h("p", { class: "msg-ok oculto", role: "status" });
    async function salvar(usuarioId) {
      sel.disabled = true;
      const r = await api("PATCH", `/ocorrencias/${encodeURIComponent(o.protocolo)}/responsavel`, { usuarioId });
      if (r.ok) { await selecionar(o.protocolo, false); await carregarLista(); }
      else { sel.disabled = false; msg.textContent = r.json.erro || "Não foi possível mudar o responsável."; mostrar(msg, true); }
    }
    sel.addEventListener("change", () => salvar(sel.value ? Number(sel.value) : null));
    const meuId = estado.eu?.id;
    const assumir = meuId && atual?.id !== meuId ? h("button", { type: "button", class: "sec mini", onclick: () => salvar(meuId) }, "Pegar para minha fila") : null;
    // v1.11.0: o gerente envia o caso para a fila de alguém da equipe
    const rotulo = estado.eu?.papel === "gerente" ? "Enviar para a fila de" : "Na fila de";
    return h("div", { class: "acao" }, h("label", { for: "d-resp-pessoa" }, rotulo),
      h("div", { class: "linha-resp" }, sel, assumir), msg);
  }

  // Desfecho e custo da resolução
  function blocoDesfecho(o) {
    const desfechos = estado.meta?.desfechos || {};
    // v1.21.3: no Mercado Livre só os desfechos de DESFECHOS_ML (mantém o que já estava gravado)
    const opcoes = Object.entries(desfechos).filter(([k]) => o.origem !== "ml" || DESFECHOS_ML.includes(k) || k === o.desfecho);
    const sel = h("select", { id: "d-desfecho" }, h("option", { value: "" }, "Não registrado"),
      opcoes.map(([k, v]) => h("option", { value: k, selected: k === o.desfecho }, v)));
    const custo = h("input", { type: "text", id: "d-custo", inputmode: "decimal", placeholder: "0,00", autocomplete: "off",
      value: o.custo_centavos != null ? (o.custo_centavos / 100).toFixed(2).replace(".", ",") : "" });
    const msg = h("p", { class: "msg-ok oculto", role: "status" });
    // v1.17.0: o perfil Atendimento escolhe o desfecho, mas não vê nem lança o custo
    const semCustos = estado.eu?.papel === "atendimento";
    const f = h("form", { class: "acao desfecho", novalidate: true },
      h("div", { class: "campos-desfecho" },
        h("div", {}, h("label", { for: "d-desfecho" }, "Desfecho"), sel),
        semCustos ? null : h("div", {}, h("label", { for: "d-custo" }, "Custo para a empresa ", h("span", { class: "dica" }, "(R$, opcional)")), custo)),
      msg, h("button", { type: "submit", class: "sec mini" }, "Salvar desfecho"));
    f.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const txt = custo.value.trim().replace(/\s|R\$/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".");
      const valor = txt === "" ? null : Number(txt);
      if (valor != null && (!Number.isFinite(valor) || valor < 0)) { msg.textContent = "Custo inválido. Use, por exemplo, 49,90."; mostrar(msg, true); return; }
      const r = await api("PATCH", `/ocorrencias/${encodeURIComponent(o.protocolo)}/desfecho`, semCustos ? { desfecho: sel.value || null } : { desfecho: sel.value || null, custo: valor });
      if (r.ok) await selecionar(o.protocolo, false);
      else { msg.textContent = r.json.erro || "Não foi possível salvar."; mostrar(msg, true); }
    });
    const lembrete = o.status === "resolvida" && !o.desfecho
      ? h("div", { class: "faixa aviso-f" }, "Resolvida sem desfecho: registre como foi resolvida para aparecer nos Números.") : null;
    return [lembrete, f];
  }

  function estrelas(n) { return "★".repeat(n) + "☆".repeat(5 - n); }
  function blocoPesquisa(o) {
    const p = o.pesquisa;
    if (!p) return null;
    if (p.nota == null) return h("div", { class: "faixa neutro" }, `Pesquisa de satisfação enviada em ${fmt(p.enviada_em)}. Ainda sem resposta.`);
    return h("div", { class: "faixa " + (p.nota >= 4 ? "ok" : p.nota <= 2 ? "aviso-f" : "neutro") + " pesquisa" },
      h("span", {}, h("strong", {}, `Satisfação: ${estrelas(p.nota)} ${p.nota}/5`), ` · respondida em ${fmt(p.respondida_em)}`,
        p.comentario ? h("q", {}, p.comentario) : null));
  }

  const ROTULO_REM = { complainant: "Comprador", respondent: "Vendedor", mediator: "Mediador do ML" };
  const TIPO_CLAIM = { mediations: "Mediação", returns: "Devolução", cancel_purchase: "Cancelamento", fulfillment: "Fulfillment" };
  const ACAO = { send_message_to_complainant: "Responder o comprador", send_message_to_mediator: "Responder o mediador", refund: "Reembolsar", allow_return: "Autorizar devolução" };

  // v1.19.0: o ML devolve o motivo como código em inglês (ex.: repentant_buyer)
  const MOTIVOS_ML = {
    repentant_buyer: "Arrependimento do comprador", buyer_regrets: "Arrependimento do comprador", regret: "Arrependimento do comprador",
    not_working: "Produto não funciona", not_working_item: "Produto não funciona", defective: "Produto com defeito", defective_item: "Produto com defeito",
    broken: "Produto quebrado", broken_item: "Produto quebrado", damaged: "Produto danificado", damaged_item: "Produto danificado",
    different: "Produto diferente do anunciado", different_item: "Produto diferente do anunciado", not_as_described: "Produto diferente do anunciado",
    different_size: "Tamanho diferente", wrong_size: "Tamanho errado", wrong_item: "Produto errado", wrong_product: "Produto errado",
    incomplete: "Produto incompleto", incomplete_item: "Produto incompleto", missing_parts: "Faltam peças ou acessórios",
    not_delivered: "Produto não entregue", not_received: "Produto não recebido", didnt_receive: "Produto não recebido", undelivered: "Produto não entregue",
    delayed: "Entrega atrasada", late_delivery: "Entrega atrasada", counterfeit: "Produto falsificado", used_item: "Produto usado",
    expired: "Produto vencido", wrong_quantity: "Quantidade errada", other: "Outro motivo",
  };
  const motivoMl = (m) => (!m ? m : MOTIVOS_ML[String(m).toLowerCase()] || (/^[a-z]+(_[a-z]+)+$/.test(m) ? m.replace(/_/g, " ") : m));

  function blocoMl(o) {
    const c = o.ml.claim || {};
    const linhas = [
      ["Reclamação", c.sem_reclamacao ? "Nenhuma (pacote devolvido pelo Mercado Envios)" : c.id], ["Envio de ida", c.envio?.id], ["Tipo", TIPO_CLAIM[c.type] || c.type], ["Etapa", c.stage === "dispute" ? "Em disputa (mediação do ML)" : c.stage === "claim" ? "Reclamação (você pode resolver)" : c.stage],
      ["Motivo", c.motivo_detalhe || motivoMl(c.motivo || c.reason_id)], ["Situação", c.status === "closed" ? "Encerrada" : "Aberta"],
      ["Prazo", o.prazo_em ? fmt(o.prazo_em) : null],
    ].filter((x) => x[1]);
    const acoes = (c.acoes || []).map((a) => ACAO[a.action] || a.action);
    return h("div", { class: "faixa ml-info" },
      h("dl", {}, linhas.map(([k, v]) => [h("dt", {}, k), h("dd", {}, String(v))])),
      acoes.length ? h("p", { class: "aviso" }, "Ações disponíveis no ML: " + acoes.join(", ") + ".") : null,
      estado.eu?.papel === "gerente"
        ? h("p", { class: "aviso" }, h("a", { class: "link", href: `/api/admin/ocorrencias/${encodeURIComponent(o.protocolo)}/ml/financeiro-bruto`, download: "" }, "Baixar dados financeiros brutos do ML (diagnóstico)"))
        : null);
  }

  const moeda = (v) => (typeof v === "number" ? v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : null);
  // v1.20.0: o pedido como está no Tiny (uma venda do ML pode ser um kit com várias unidades)
  // v1.30.5: com devolução, cada unidade é marcada na Conferência do produto (inclusive "Cliente ficou com o item")
  const rotuloUnidade = (u) => [u.sku ? h("b", {}, u.sku + " ") : null, u.titulo || "Item",
    typeof u.custo === "number" ? h("small", {}, ` · custo ${reaisTxt(u.custo)}`) : null];
  const temUnidades = (d) => !!d && Array.isArray(d.unidades) && (d.unidades.length > 1 || d.unidades.some((u) => u.kit));

  // v1.29.0: entrada no estoque do Tiny das unidades que voltaram em bom estado (a equipe aciona; cada unidade uma vez)
  // v1.30.0: nota fiscal de entrada da devolução, criada no Tiny para revisão (não emite)
  function blocoNotaEntrada(o) {
    const d = o.devolucao;
    if (!d || o.origem !== "ml") return null;
    if (d.notaEntrada) return h("p", { class: "faixa ok" }, `Nota de entrada nº ${d.notaEntrada.numero} criada no Tiny (${d.notaEntrada.qtd} un.) por ${d.notaEntrada.por} em ${fmt(d.notaEntrada.em)}. Revise e emita no Tiny.`);
    if (!(d.unidades || []).length) return null;
    const msg = h("span", { class: "oculto", role: "status" });
    const bt = h("button", { type: "button", class: "sec mini" }, "Criar nota fiscal de entrada no Tiny");
    bt.addEventListener("click", async () => {
      bt.disabled = true;
      const r = await api("POST", `/ocorrencias/${encodeURIComponent(o.protocolo)}/devolucao/nota-entrada`);
      bt.disabled = false;
      if (r.ok) await selecionar(o.protocolo, false);
      else { msg.textContent = " " + (r.json.erro || "Não foi possível criar a nota no Tiny."); mostrar(msg, true); }
    });
    return h("div", { class: "estoque-tiny" }, h("p", {}, bt, msg),
      h("p", { class: "aviso" }, "Devolução de venda com as unidades que voltaram (inclusive com defeito), pelo valor da nota de venda. Fica no Tiny para revisar e emitir."));
  }

  function blocoEstoque(o) {
    const d = o.devolucao;
    if (!d || (!d.paraEstoque && !d.estoqueLancado)) return null;
    const msg = h("span", { class: "oculto", role: "status" });
    const ultimo = estado.msgItens ? h("p", { class: "msg-ok", role: "status" }, estado.msgItens) : null;
    estado.msgItens = "";
    const feitas = d.estoqueLancado || ultimo ? h("div", {}, ultimo, d.estoqueLancado ? h("p", { class: "aviso" }, `Entrada no estoque do Tiny já lançada para ${d.estoqueLancado} un.`) : null) : null;
    if (!d.paraEstoque) return h("div", { class: "estoque-tiny" }, feitas);
    const bt = h("button", { type: "button", class: "sec mini" }, `Lançar entrada no estoque do Tiny (${d.paraEstoque} un. em bom estado)`);
    bt.addEventListener("click", async () => {
      bt.disabled = true;
      const r = await api("POST", `/ocorrencias/${encodeURIComponent(o.protocolo)}/devolucao/estoque`);
      bt.disabled = false;
      if (r.ok) {
        estado.msgItens = `Estoque lançado no Tiny: ${r.json.feitos.join("; ")}.${r.json.erros.length ? " Não lançado: " + r.json.erros.join("; ") : ""}`;
        await selecionar(o.protocolo, false);
      } else { msg.textContent = " " + (r.json.erro || "Não foi possível lançar no Tiny."); mostrar(msg, true); }
    });
    return h("div", { class: "estoque-tiny" }, feitas, h("p", {}, bt, msg), h("p", { class: "aviso" }, "Lança só as unidades conferidas como \"Voltou em bom estado\".",
      d.notaEntrada ? " Atenção: a nota de entrada já foi criada. Se o Tiny lançar o estoque pela nota, não use este botão para as mesmas unidades." : ""));
  }

  function blocoItensTiny(o) {
    // v1.30.5: com unidades, o que voltou e o que ficou com o cliente se marca só na Conferência do produto
    const itens = o.origem === "ml" ? o.itensTiny || [] : [];
    if (!itens.length) return null;
    const custo = (v) => (typeof v === "number" ? ` · custo ${reaisTxt(v)}` : "");
    const linha = (x, sufixo) => h("li", {}, x.sku ? h("b", {}, x.sku + " ") : null, x.titulo || "Item", h("small", {}, ` · ${x.qtd} un.${custo(x.unitario)}${sufixo || ""}`));
    return h("div", { class: "itens-tiny" },
      h("p", { class: "aviso" }, h("strong", {}, "No Tiny"), itens.some((i) => i.componentes) ? " (kit aberto nas unidades):" : ":"),
      h("ul", {}, itens.map((i) => i.componentes
        ? h("li", {}, i.sku ? h("b", {}, i.sku + " ") : null, i.titulo || "Kit", h("small", {}, ` · ${i.qtd} kit${i.qtd > 1 ? "s" : ""}`),
            h("ul", {}, i.componentes.map((c) => linha(c))))
        : linha(i))));
  }

  function blocoProdutos(o) {
    if (!o.produtos || !o.produtos.length) return blocoItensTiny(o) ? h("div", { class: "produtos" }, h("h3", {}, "Produto do pedido"), blocoItensTiny(o)) : null;
    return h("div", { class: "produtos" }, h("h3", {}, o.produtos.length > 1 ? "Produtos do pedido" : "Produto do pedido"),
      o.produtos.map((p) => {
        const url = p.foto ? "/api/admin/produto-img/" + p.foto : null;
        const det = [p.sku ? `SKU ${p.sku}` : null, p.variacao, p.qtd ? `${p.qtd} un.` : null, moeda(p.preco)].filter(Boolean).join(" · ");
        return h("div", { class: "produto" },
          url ? h("a", { href: url, target: "_blank", rel: "noopener", "aria-label": "Ver a foto do produto em tamanho maior" },
            h("img", { src: url, alt: p.titulo ? `Foto do produto: ${p.titulo}` : "Foto do produto", width: "96", height: "96", loading: "lazy" })) : h("div", { class: "sem-foto", "aria-hidden": "true" }, "sem foto"),
          h("div", {}, h("strong", {}, p.titulo || "Produto"), det ? h("small", {}, det) : null,
            p.permalink ? h("a", { href: p.permalink, target: "_blank", rel: "noopener" }, "Ver anúncio no Mercado Livre") : null));
      }), blocoItensTiny(o));
  }

  function formMl(o) {
    const msgs = o.ml.mensagens || [];
    const conversa = msgs.length
      ? h("ul", { class: "conversa" }, msgs.map((m) =>
          h("li", { class: "bolha " + (m.remetente === "respondent" ? "nos" : m.remetente === "complainant" ? "comprador" : "mediador") },
            h("span", { class: "quem-msg" }, (ROTULO_REM[m.remetente] || m.remetente) + (m.autor ? ` (${m.autor})` : "")),
            h("p", {}, m.texto + (m.anexos ? ` [${m.anexos} anexo(s) — veja no Mercado Livre]` : "")),
            h("time", {}, fmt(m.data)))))
      : h("p", { class: "aviso" }, "Ainda não há mensagens nesta reclamação.");
    const caixa = h("div", {}, h("h3", {}, "Conversa no Mercado Livre"), conversa);
    if (o.ml.claim?.sem_reclamacao) return h("div", {}, h("h3", {}, "Conversa no Mercado Livre"),
      h("p", { class: "aviso" }, "Pacote devolvido pelo Mercado Envios (entrega não realizada): não há reclamação nem conversa no Mercado Livre."));
    if (o.ml.encerrada) { caixa.append(h("p", { class: "aviso" }, "Reclamação encerrada: não é possível enviar novas mensagens.")); return caixa; }
    const para = o.ml.destinatario === "mediator" ? "ao mediador do Mercado Livre" : "ao comprador";
    const txt = h("textarea", { id: "d-ml", rows: "4", maxlength: "2000" });
    const msg = h("p", { class: "msg-ok oculto", role: "status" });
    if (estado.msgResp) { msg.textContent = estado.msgResp; mostrar(msg, true); estado.msgResp = ""; }
    const f = h("form", { class: "acao", novalidate: true },
      h("label", { for: "d-ml" }, "Mensagem ", h("span", { class: "dica" }, `(vai ${para}, direto no Mercado Livre; até 2000 caracteres)`)), seletorModelo(o, txt), txt, msg,
      h("button", { type: "submit", class: "mini" }, "Enviar no Mercado Livre"));
    f.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (txt.value.trim().length < 2) return;
      const btn = f.querySelector("button"); btn.disabled = true;
      const r = await api("POST", `/ocorrencias/${encodeURIComponent(o.protocolo)}/ml/mensagem`, { texto: txt.value });
      btn.disabled = false;
      if (r.ok) { estado.msgResp = "Mensagem enviada no Mercado Livre."; await selecionar(o.protocolo, false); await carregarLista(); }
      else { msg.textContent = r.json.erro || "Não foi possível enviar."; mostrar(msg, true); }
    });
    caixa.append(f);
    return caixa;
  }

  // ---------- devoluções (v1.8.0) ----------
  const reaisTxt = (v) => (typeof v === "number" ? v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "—");
  /** "49,90" -> 49.9; vazio -> null; inválido -> NaN */
  function lerReais(t) {
    const x = String(t || "").trim().replace(/\s|R\$/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".");
    if (x === "") return null;
    const n = Number(x);
    return Number.isFinite(n) && n >= 0 ? n : NaN;
  }
  const emReais = (v) => (typeof v === "number" ? v.toFixed(2).replace(".", ",") : "");

  async function carregarDevolucoes() {
    const f = estado.devFiltro;
    const r = await api("GET", "/devolucoes?" + new URLSearchParams({ q: f.q, status: f.status, desfecho: f.desfecho || "", vista: f.vista || "tratar", pagina: String(f.pagina) }));
    if (!r.ok) return;
    const d = r.json;
    if (!estado.devMeta) {
      for (const [k, v] of Object.entries(d.status)) $("#dv-status").append(h("option", { value: k }, v));
    }
    estado.devMeta = d;
    renderVistas(d, $("#dv-vistas"), f, carregarDevolucoes);
    const kp = $("#dv-kpis");
    kp.replaceChildren();
    // v1.28.1: um cartão por desfecho (Sem desfecho e os do Mercado Livre sempre; os outros quando têm casos)
    const pd = d.porDesfecho || {};
    const nomes = { nenhum: "Sem desfecho", ...(d.desfechos || {}) };
    const chaves = ["nenhum", ...DESFECHOS_ML, ...Object.keys(nomes).filter((k) => k !== "nenhum" && !DESFECHOS_ML.includes(k) && ((pd[k] ?? 0) > 0 || f.desfecho === k))];
    for (const k of chaves) {
      const sel = f.desfecho === k;
      const b = h("button", { type: "button", class: `kpi des-${k}${sel ? " sel" : ""}`, "aria-pressed": String(sel) }, nomes[k] || k, h("b", {}, String(pd[k] ?? 0)));
      b.addEventListener("click", () => { f.desfecho = sel ? "" : k; f.pagina = 1; carregarDevolucoes(); });
      kp.append(b);
    }
    // v1.30.8: casos cuja conta pede conferência (só quem vê custos)
    if (d.conferirConta != null) {
      const sel = f.desfecho === "conferir";
      const b = h("button", { type: "button", class: `kpi des-conferir${sel ? " sel" : ""}`, "aria-pressed": String(sel), title: "Contas com algo para conferir com o Mercado Livre" }, "Conferir conta", h("b", {}, String(d.conferirConta)));
      b.addEventListener("click", () => { f.desfecho = sel ? "" : "conferir"; f.pagina = 1; carregarDevolucoes(); });
      kp.append(b);
    }
    const corpo = $("#dv-linhas");
    corpo.replaceChildren();
    for (const o of d.itens) {
      const tr = h("tr", { class: "item-oc" + (o.protocolo === estado.aberto ? " sel" : ""), tabindex: "0", role: "button", "data-p": o.protocolo, "aria-label": `Abrir ${o.protocolo}` },
        h("td", {},
          o.produto?.foto ? h("img", { class: "mini-prod", src: "/api/admin/produto-img/" + o.produto.foto, alt: "", width: "44", height: "44", loading: "lazy" }) : null,
          h("strong", {}, o.protocolo, o.tipo ? h("span", { class: "sel-ml dev" }, o.tipo) : null),
          h("small", {}, `${o.nome} · pedido ${o.pedido}`), o.responsavel ? h("small", { class: "resp-lista" }, "Fila: " + o.responsavel) : null,
          o.status === "aguardando_liberacao" ? prazoEl({ ...o, origem: "ml" }) : null),
        h("td", { class: "col-m" }, o.rastreio || "—"),
        h("td", {}, h("span", { class: "etiqueta dev-" + o.status }, d.status[o.status] || o.status)),
        h("td", { class: "col-m so-gerente" }, o.custo != null ? reaisTxt(o.custo) : "—"));
      const abrir = () => selecionar(o.protocolo); // v1.22.1: abre ao lado, como na aba Ocorrências
      tr.addEventListener("click", abrir);
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); abrir(); } });
      corpo.append(tr);
    }
    $("#dv-vazio").textContent = estado.eu?.papel === "atendimento" && !estado.devFiltro.q
      ? "Nenhuma devolução para tratar agora. Bipe um pacote ou busque pelo protocolo, pedido, comprador ou rastreio."
      : !f.q && (f.vista || "tratar") === "tratar" ? "Nenhuma devolução para tratar agora. Bipe um pacote ou veja Acompanhando no ML."
      : "Nenhuma devolução encontrada.";
    mostrar($("#dv-vazio"), d.itens.length === 0);
    const paginas = Math.max(1, Math.ceil(d.total / d.porPagina));
    $("#dv-info").textContent = `${d.total} devoluç${d.total === 1 ? "ão" : "ões"} · página ${d.pagina} de ${paginas}`;
    $("#dv-ant").disabled = d.pagina <= 1;
    $("#dv-prox").disabled = d.pagina >= paginas;
  }

  // v1.21.0: a devolução em partes, para a aba Conferência (conferência e custos) e a aba Detalhes (situação e contestação)
  function partesDevolucao(o) {
    const d = o.devolucao;
    if (!d) return null;
    const recarregar = async () => { await selecionar(o.protocolo, false); await carregarLista(); };
    const linhas = [
      ["Situação", d.statusRotulo], ["Tipo", d.tipo], ["Rastreio", d.envio.rastreio],
      ["Previsão de chegada", d.envio.previsaoEm ? fmt(d.envio.previsaoEm) : null],
      ["Aberta em", d.datas.aberta ? fmt(d.datas.aberta) : null], ["Enviada em", d.datas.enviada ? fmt(d.datas.enviada) : null],
      ["Recebida em", d.datas.recebida ? fmt(d.datas.recebida) : null], ["Dinheiro", DINHEIRO[d.dinheiro] || d.dinheiro],
    ].filter((x) => x[1]);
    const msgTopo = h("p", { class: "msg-ok oculto", role: "status" });
    const atualizar = h("button", { type: "button", class: "sec mini" }, "Atualizar do Mercado Livre");
    atualizar.addEventListener("click", async () => {
      atualizar.disabled = true; atualizar.textContent = "Atualizando… (até 30 s)";
      const r = await api("POST", `/ocorrencias/${encodeURIComponent(o.protocolo)}/devolucao/atualizar`);
      if (r.ok) await recarregar();
      else { atualizar.disabled = false; atualizar.textContent = "Atualizar do Mercado Livre"; msgTopo.textContent = r.json.erro || "Não foi possível atualizar."; mostrar(msgTopo, true); }
    });
    const links = h("div", { class: "acoes-u" },
      d.linkMl ? h("a", { class: "botao-link", href: d.linkMl, target: "_blank", rel: "noopener" }, d.podeLiberar ? "Liberar no Mercado Livre" : "Abrir pedido no Mercado Livre") : null, atualizar);
    const faixaLiberar = d.podeLiberar
      ? h("div", { class: "faixa aviso-f" }, "O Mercado Livre está esperando você liberar esta devolução. Libere no pedido (botão abaixo); a Central atualiza o status sozinha em poucos minutos.") : null;

    // Conferência do produto e motivo real
    const confSel = h("select", { id: "dv-conf" }, h("option", { value: "" }, "Ainda não conferido"),
      Object.entries(CONFERENCIA).map(([k, v]) => h("option", { value: k, selected: k === d.conferencia }, v)));
    const motivoReal = h("input", { type: "text", id: "dv-motivo", maxlength: "200", placeholder: "Ex.: arrependimento, defeito, produto errado", value: d.motivoReal || "" });
    const confObs = h("textarea", { id: "dv-obs", rows: "2", maxlength: "1000", placeholder: "Estado da caixa e do produto, o que faltou, etc." }, d.conferenciaObs || "");
    const confMsg = h("p", { class: "msg-ok oculto", role: "status" });
    // v1.33.0: análise de qualidade (abre quando "Voltou com defeito de funcionamento")
    const q = d.qualidade || {};
    const qLote = h("input", { type: "text", id: "dv-q-lote", maxlength: "120", placeholder: "Identificação do lote", value: q.lote || "" });
    const qRiscos = Object.entries(RISCO_SEG).map(([k, v]) => {
      const r = h("input", { type: "radio", name: "dv-q-risco", id: `dv-q-risco-${k}`, value: k, checked: q.risco === k });
      return [r, h("label", { for: `dv-q-risco-${k}`, class: "op-radio" }, r, " " + v)];
    });
    const riscoAtual = () => (qRiscos.find(([r]) => r.checked)?.[0].value) || null;
    const qSolucao = h("select", { id: "dv-q-solucao" }, h("option", { value: "" }, "Escolha"),
      Object.entries(SOLUCAO_CONS).map(([k, v]) => h("option", { value: k, selected: k === q.solucao }, v)));
    const qAnalise = h("textarea", { id: "dv-q-analise", rows: "3", maxlength: "3000", placeholder: "Descrever o defeito constatado e sua possível causa." }, q.analise || "");
    const qFab = h("select", { id: "dv-q-fab" }, h("option", { value: "" }, "Escolha"),
      Object.entries(TRATATIVA_FAB).map(([k, v]) => h("option", { value: k, selected: k === q.fabricante }, v)));
    const qAcao = h("textarea", { id: "dv-q-acao", rows: "3", maxlength: "3000", placeholder: "Resposta da fábrica, correção realizada e acompanhamento dos próximos lotes." }, q.acaoCorretiva || "");
    const alertaRisco = h("p", { class: "faixa risco-f oculto", role: "alert" }, "Risco à segurança marcado como Sim: separe o produto, não volte ao estoque e avise o responsável pela qualidade.");
    const atualizaRisco = () => mostrar(alertaRisco, riscoAtual() === "sim");
    for (const [r] of qRiscos) r.addEventListener("change", atualizaRisco);
    atualizaRisco();
    // v1.34.0: arquivos da tratativa com o fornecedor (conversas, e-mails, laudos); envia na hora, sem esperar o Salvar
    const tamanhoTxt = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1).replace(".", ",") + " MB" : Math.max(1, Math.round(b / 1024)) + " KB");
    const listaArq = h("ul", { class: "arquivos-q" });
    const msgArq = h("p", { class: "msg-ok oculto", role: "status" });
    const avisoArq = (t) => { msgArq.textContent = t; mostrar(msgArq, Boolean(t)); };
    const desenharArquivos = (lista) => {
      listaArq.replaceChildren(...(lista.length ? lista.map((a) => {
        const rem = h("button", { type: "button", class: "link perigo-link", "aria-label": `Remover ${a.original}` }, "Remover");
        rem.addEventListener("click", async () => {
          if (!window.confirm(`Tirar "${a.original}" da lista? O arquivo continua guardado no histórico de qualidade.`)) return;
          const r = await api("DELETE", `/qualidade/anexos/${a.id}`);
          if (r.ok) { desenharArquivos(r.json); avisoArq("Arquivo tirado da lista (continua guardado)."); } else avisoArq(r.json.erro || "Não foi possível remover.");
        });
        return h("li", {},
          h("a", { href: `/api/admin/qualidade/anexos/${a.id}`, download: a.original }, a.original),
          h("small", {}, ` ${tamanhoTxt(a.tamanho)} · ${a.por || "—"} · ${fmt(a.em)}`), rem);
      }) : [h("li", { class: "vazio-q" }, "Nenhum arquivo anexado ainda.")]));
    };
    desenharArquivos(d.qualidadeAnexos || []);
    const inpArq = h("input", { type: "file", id: "dv-q-arquivos", multiple: true,
      accept: ".pdf,.jpg,.jpeg,.png,.webp,.txt,.eml,.msg,.doc,.docx,.xls,.xlsx,.zip,.mp3,.ogg,.opus,.m4a,.mp4" });
    const btArq = h("button", { type: "button", class: "sec mini" }, "Anexar arquivos");
    btArq.addEventListener("click", async () => {
      if (!inpArq.files.length) { avisoArq("Escolha os arquivos primeiro."); return; }
      btArq.disabled = true; btArq.textContent = "Enviando…"; avisoArq("");
      const fd = new FormData();
      for (const arq of inpArq.files) fd.append("arquivos", arq);
      const res = await fetch(`/api/admin/ocorrencias/${encodeURIComponent(o.protocolo)}/qualidade/anexos`, {
        method: "POST", credentials: "same-origin", headers: { "x-requested-with": "painel" }, body: fd,
      });
      const j = await res.json().catch(() => ({}));
      btArq.disabled = false; btArq.textContent = "Anexar arquivos";
      if (res.ok) { desenharArquivos(j); inpArq.value = ""; avisoArq("Arquivos anexados."); }
      else avisoArq(j.erro || "Não foi possível anexar.");
    });
    const blocoArquivos = h("div", { class: "anexos-q" },
      h("label", { for: "dv-q-arquivos" }, "Arquivos da tratativa com o fornecedor ",
        h("span", { class: "dica" }, "(conversas, e-mails, laudos; PDF, prints, Word, Excel, ZIP, áudio; até 15 MB cada)")),
      listaArq, h("div", { class: "enviar-q" }, inpArq, btArq), msgArq);
    const blocoQualidade = h("fieldset", { class: "qualidade" },
      h("legend", {}, "Análise de qualidade"),
      h("p", { class: "aviso" }, "Registro do defeito para o controle de qualidade (Inmetro e fabricante)."),
      q.por ? h("p", { class: "aviso" }, `Atualizada por ${q.por} em ${fmt(q.em)}.`) : null,
      h("label", { for: "dv-q-lote" }, "Modelo / lote ", h("span", { class: "dica" }, "(quando disponível)")), qLote,
      h("div", { class: "grupo-radio", role: "radiogroup", "aria-labelledby": "dv-q-risco-rot" },
        h("span", { id: "dv-q-risco-rot", class: "rot" }, "Risco à segurança"),
        h("div", { class: "radios" }, qRiscos.map(([, l]) => l))),
      alertaRisco,
      h("label", { for: "dv-q-solucao" }, "Solução ao consumidor"), qSolucao,
      h("label", { for: "dv-q-analise" }, "Observações e análise do defeito"), qAnalise,
      h("label", { for: "dv-q-fab" }, "Tratativa com o fabricante"), qFab,
      blocoArquivos,
      h("label", { for: "dv-q-acao" }, "Ação corretiva e verificação de eficácia"), qAcao,
      // v1.34.0: histórico da tratativa (só cresce; guardado pelo prazo do Inmetro)
      (d.qualidadeHistorico || []).length
        ? h("details", { class: "hist-q" },
            h("summary", {}, `Histórico da tratativa (${d.qualidadeHistorico.length})`),
            d.qualidadeGuardadaAte ? h("p", { class: "aviso" }, `Guardado pelo menos até ${fmt(d.qualidadeGuardadaAte).slice(0, 10)}: este caso não pode ser excluído antes disso.`) : null,
            h("ol", {}, d.qualidadeHistorico.slice().reverse().map((x) => h("li", {}, h("small", {}, `${fmt(x.em)} · ${x.autor || "—"}`), h("span", {}, x.texto)))))
        : null);
    const mostrarQualidade = () => mostrar(blocoQualidade, confSel.value === "defeito_funcionamento" || Boolean((d.qualidadeAnexos || []).length));
    confSel.addEventListener("change", mostrarQualidade);
    mostrarQualidade();
    // v1.20.0: uma marcação por unidade do pedido no Tiny
    // v1.20.1: só as unidades marcadas como "voltou na devolução" no quadro Produto do pedido
    const todas = d.unidades || [];
    // v1.30.5: todas as unidades, cada uma com a opção "Cliente ficou com o item" (antes, um quadro de marcar à parte)
    const unidades = todas;
    const escolhida = todas.some((u) => u.estado === "nao_devolvida" || u.estado === "devolvida");
    const selUnid = unidades.map((u, i) => h("select", { id: `dv-un-${i}`, "data-chave": u.chave }, h("option", { value: escolhida ? "devolvida" : "" }, "Ainda não conferida"),
      Object.entries(ESTADO_UNIDADE).map(([k, v]) => h("option", { value: k, selected: k === u.estado }, v))));
    const blocoUnid = temUnidades(d)
      ? h("fieldset", { class: "unidades" }, h("legend", {}, "Itens do pedido"),
          d.preMarcado ? h("p", { class: "faixa aviso-f" }, `Pré-marcado pelo Mercado Livre (${d.preMarcado}). Confira e ajuste se precisar.`) : null,
          h("p", { class: "aviso" }, "Marque cada unidade. Se o cliente quis ficar com alguma, escolha \"Cliente ficou com o item\": é venda concluída, não é perda."),
          unidades.map((u, i) => h("div", { class: "unidade" }, h("label", { for: `dv-un-${i}` }, rotuloUnidade(u)), selUnid[i])),
          d.custos ? h("p", { class: "aviso" }, "O custo das unidades com defeito ou que não voltaram entra sozinho em Produto perdido. \"Não voltou\" é para o que deveria ter voltado e não veio.") : null)
      : null;
    const formConf = h("form", { class: "acao conf-produto", novalidate: true },
      h("h3", {}, "Conferência do produto"),
      d.conferidaPor ? h("p", { class: "aviso" }, `Conferido por ${d.conferidaPor} em ${fmt(d.conferidaEm)}.`) : null,
      blocoUnid,
      h("label", { for: "dv-conf" }, blocoUnid ? "Resumo da devolução" : "Como o produto voltou"), confSel,
      h("label", { for: "dv-motivo" }, "Motivo real da devolução ", h("span", { class: "dica" }, "(para os números)")), motivoReal,
      blocoQualidade,
      h("label", { for: "dv-obs" }, "Observações"), confObs, confMsg, blocoNotaEntrada(o), blocoEstoque(o));
    // v1.27.0: um botão só no fim da aba Conferência salva conferência, custos e desfecho
    formConf.addEventListener("submit", (ev) => { ev.preventDefault(); void salvarTudo(); });

    // Custos (v1.17.0: o servidor manda custos = null para o perfil Atendimento, e o quadro some)
    const c = d.custos || {};
    const campo = (id, rot, v, dica) => [h("label", { for: id }, rot, dica ? h("span", { class: "dica" }, " " + dica) : null), h("input", { type: "text", id, inputmode: "decimal", placeholder: "0,00", autocomplete: "off", value: emReais(v) })];
    // v1.21.0: "Custos desta venda", na aba Conferência (o reembolso, informativo, fica só na Conta da venda)
    // v1.21.5: deixa claro que é só a etiqueta de volta (não o Total do ML, que já tem frete de ida e tarifas)
    const [lFrete, iFrete] = campo("dv-frete", "Etiqueta da devolução (R$)", c.frete,
      `(só o frete de volta, não o Total do ML)${c.freteOrigem === "ml" ? " · vindo do Mercado Livre" : c.freteOrigem === "manual" ? " · digitado" : ""}`);
    const cv = o.conta || {};
    const prevista = typeof cv.etiquetaPrevista === "number" ? cv.etiquetaPrevista : null;
    if (prevista != null) iFrete.placeholder = emReais(prevista);
    // v1.23.3: o custo do envio de volta informado pelo ML é só previsão (o ML nem sempre cobra)
    const freteMl = typeof c.freteMl === "number" ? c.freteMl : null;
    const dicaFrete = h("p", { class: "dica-campo" }, prevista != null
      ? `Prevista pela mensagem do mediador: ${reaisTxt(prevista)}. O frete de ida e as tarifas já estão na Conta da venda.`
      : freteMl != null
        ? `O ML informa ${reaisTxt(freteMl)} de custo do envio de volta, mas nem sempre cobra. Só entra na conta quando aparecer cobrado no faturamento ("Tarifa de devolução") ou se você digitar aqui.`
        : "O frete de ida e as tarifas já estão na Conta da venda: aqui vai só a etiqueta da devolução.");
    const alertaFrete = h("p", { class: "faixa aviso-f oculto", role: "alert" });
    const conferirFrete = () => {
      const v = lerReais(iFrete.value);
      const cent = (x) => Math.round(Math.abs(x) * 100);
      const ida = typeof cv.freteIda === "number" ? cv.freteIda : null;
      let txt = "";
      if (typeof v === "number" && !Number.isNaN(v) && v > 0) {
        if (typeof cv.totalMl === "number" && cent(v) === cent(cv.totalMl))
          txt = `Esse é o Total do ML desta venda, que já inclui o frete de ida e as tarifas. Digite só o valor da etiqueta da devolução${prevista != null ? ` (prevista: ${reaisTxt(prevista)})` : ""}.`;
        else if (ida != null && prevista != null && cent(v) === cent(ida + prevista))
          txt = `Esse valor soma o frete de ida (${reaisTxt(ida)}) com a etiqueta. O frete de ida já está na Conta da venda: digite só ${reaisTxt(prevista)}.`;
        else if (ida != null && ida > 0 && cent(v) === cent(ida))
          txt = `Esse é o frete de ida (${reaisTxt(ida)}), que já está na Conta da venda. Aqui vai só a etiqueta da devolução.`;
      }
      alertaFrete.textContent = txt; mostrar(alertaFrete, Boolean(txt));
    };
    iFrete.addEventListener("input", conferirFrete);
    conferirFrete();
    const custoTiny = o.conta && o.conta.custoTiny != null ? o.conta.custoTiny : null;
    const [lPerda, iPerda] = campo("dv-perda", "Custo do produto perdido ou danificado (R$)", c.perda,
      c.perdaOrigem === "unidades" ? "(pelas unidades conferidas; pode mudar)" : custoTiny != null ? `(custo do pedido no Tiny: ${reaisTxt(custoTiny)})` : "");
    const [lOutros, iOutros] = campo("dv-outros", "Outros custos (R$)", c.outros, "(embalagem, frete extra etc.)");
    const [lRec, iRec] = campo("dv-rec", "Recuperado com o Mercado Livre (R$)", c.recuperado, "(desconta do custo)");
    const custoMsg = h("p", { class: "msg-ok oculto", role: "status" });
    const resultado = o.conta && typeof o.conta.resultado === "number" ? o.conta.resultado : null;
    // v1.21.5: mostra de onde vem o resultado (Total do ML + custos da MCS), para não parecer outro número
    const custosMcs = typeof cv.totalMl === "number" && resultado != null ? Math.round((resultado - cv.totalMl) * 100) / 100 : null;
    const resumoCusto = h("div", { class: "resumo-custo" }, [
      h("div", {}, h("span", {}, "Custo desta devolução (campos acima)"), h("b", {}, c.total != null ? reaisTxt(c.total) : "—")),
      typeof cv.totalMl === "number" ? h("div", { class: "linha-sub" }, h("span", {}, "Total no Mercado Livre (preço, tarifas, fretes e cancelamentos)"), h("b", { class: cv.totalMl < 0 ? "neg" : "pos" }, sinal(cv.totalMl))) : null,
      custosMcs != null && custosMcs !== 0 ? h("div", { class: "linha-sub" }, h("span", {}, "Custos da MCS (produto, outros, recuperado)"), h("b", { class: custosMcs < 0 ? "neg" : "pos" }, sinal(custosMcs))) : null,
      resultado != null ? h("div", { class: "total" }, h("span", {}, "Resultado da venda para a MCS"), h("b", { class: resultado < 0 ? "neg" : "pos" }, sinal(resultado))) : null].filter(Boolean));
    const formCusto = h("form", { class: "acao custos-venda", novalidate: true },
      h("h3", {}, "Custos desta venda"),
      h("p", { class: "aviso" }, "Entram na Conta da venda (aba Detalhes do caso)."),
      lFrete, iFrete, dicaFrete, alertaFrete, lPerda, iPerda, lOutros, iOutros, lRec, iRec, resumoCusto, custoMsg);
    formCusto.addEventListener("submit", (ev) => { ev.preventDefault(); void salvarTudo(); });

    // v1.27.0: desfecho do caso na própria aba Conferência
    const desfechos = estado.meta?.desfechos || {};
    const opcoesDesf = Object.entries(desfechos).filter(([k]) => o.origem !== "ml" || DESFECHOS_ML.includes(k) || k === o.desfecho);
    const selDesf = h("select", { id: "cf-desfecho" }, h("option", { value: "" }, "Não registrado"),
      opcoesDesf.map(([k, v]) => h("option", { value: k, selected: k === o.desfecho }, v)));
    const semCustos = estado.eu?.papel === "atendimento";
    const custoDesf = h("input", { type: "text", id: "cf-custo", inputmode: "decimal", placeholder: "0,00", autocomplete: "off",
      value: o.custo_centavos != null ? emReais(o.custo_centavos / 100) : "" });
    const blocoDesf = h("form", { class: "acao conf-produto desfecho", novalidate: true },
      h("h3", {}, "Desfecho do caso"),
      h("div", { class: "campos-desfecho" },
        h("div", {}, h("label", { for: "cf-desfecho" }, "Desfecho"), selDesf),
        semCustos ? null : h("div", {}, h("label", { for: "cf-custo" }, "Custo para a empresa ", h("span", { class: "dica" }, "(R$, opcional)")), custoDesf)));
    blocoDesf.addEventListener("submit", (ev) => { ev.preventDefault(); void salvarTudo(); });

    const salvarMsg = h("p", { class: "msg-ok oculto", role: "status" });
    if (estado.msgConf === o.protocolo) { salvarMsg.textContent = "Salvo."; mostrar(salvarMsg, true); estado.msgConf = null; }
    const btSalvar = h("button", { type: "button", class: "salvar-conf" }, "Salvar");
    const cent = (v) => (v == null ? null : Math.round(v * 100));
    // Só manda o que mudou: assim um campo intocado não vira "digitado" nem refaz a conferência
    async function salvarTudo() {
      const erro = (t) => { salvarMsg.textContent = t; mostrar(salvarMsg, true); };
      const corpo = {};
      if ((confSel.value || null) !== (d.conferencia || null)) corpo.conferencia = confSel.value || null;
      if (confObs.value !== (d.conferenciaObs || "")) corpo.conferenciaObs = confObs.value;
      if (motivoReal.value !== (d.motivoReal || "")) corpo.motivoReal = motivoReal.value;
      // v1.33.0: só os campos da análise de qualidade que mudaram
      const qNovo = {};
      for (const [k, v] of [["lote", qLote.value.trim() || null], ["risco", riscoAtual()], ["solucao", qSolucao.value || null],
        ["analise", qAnalise.value.trim() || null], ["fabricante", qFab.value || null], ["acaoCorretiva", qAcao.value.trim() || null]])
        if (v !== (q[k] || null)) qNovo[k] = v;
      if (Object.keys(qNovo).length) corpo.qualidade = qNovo;
      if (blocoUnid) {
        const un = Object.fromEntries(selUnid.map((sel) => [sel.dataset.chave, sel.value || null]));
        if (todas.some((u) => un[u.chave] !== undefined && (un[u.chave] || null) !== (u.estado || null))) corpo.unidades = un;
      }
      if (d.custos) {
        for (const [k, inp] of [["frete", iFrete], ["perda", iPerda], ["outros", iOutros], ["recuperado", iRec]]) {
          const v = lerReais(inp.value);
          if (Number.isNaN(v)) return erro("Valor inválido. Use, por exemplo, 49,90.");
          if (cent(v) !== cent(typeof c[k] === "number" ? c[k] : null)) corpo[k] = v;
        }
      }
      const vDesf = semCustos ? null : lerReais(custoDesf.value);
      if (Number.isNaN(vDesf)) return erro("Custo do desfecho inválido. Use, por exemplo, 49,90.");
      const mudouDesf = (selDesf.value || null) !== (o.desfecho || null) || (!semCustos && cent(vDesf) !== (o.custo_centavos ?? null));
      if (!Object.keys(corpo).length && !mudouDesf) return erro("Nada mudou.");
      btSalvar.disabled = true;
      if (Object.keys(corpo).length) {
        const r = await api("PATCH", `/ocorrencias/${encodeURIComponent(o.protocolo)}/devolucao`, corpo);
        if (!r.ok) { btSalvar.disabled = false; return erro(r.json.erro || "Não foi possível salvar a conferência."); }
      }
      if (mudouDesf) {
        const r = await api("PATCH", `/ocorrencias/${encodeURIComponent(o.protocolo)}/desfecho`, semCustos ? { desfecho: selDesf.value || null } : { desfecho: selDesf.value || null, custo: vDesf });
        if (!r.ok) { btSalvar.disabled = false; return erro(r.json.erro || "Conferência salva, mas não foi possível salvar o desfecho."); }
      }
      estado.msgConf = o.protocolo;
      await recarregar();
    }
    btSalvar.addEventListener("click", () => void salvarTudo());
    const rodape = h("div", { class: "salvar-rodape" }, salvarMsg, btSalvar);

    // v1.18.0: caso aberto pelo leitor de código de barras: rola até a conferência
    const bipado = estado.bipado === o.protocolo;
    if (bipado) { estado.bipado = null; formConf.classList.add("bipado"); setTimeout(() => formConf.scrollIntoView({ behavior: "smooth", block: "start" }), 50); }

    const info = h("div", { class: "faixa ml-info devolucao" },
      h("h3", {}, "Devolução"), h("dl", {}, linhas.map(([k, v]) => [h("dt", {}, k), h("dd", {}, String(v))])),
      faixaLiberar, links, msgTopo, blocoContestacao(o, recarregar));
    return { info, conf: formConf, custos: d.custos ? formCusto : null, desfecho: blocoDesf, salvar: rodape };
  }

  function blocoContestacao(o, recarregar) {
    const d = o.devolucao;
    const ct = d.contestacao;
    if (ct.status) {
      const resSel = h("select", { id: "dv-res", "aria-label": "Resultado da contestação" },
        h("option", { value: "" }, "Em andamento"), h("option", { value: "ganha", selected: ct.status === "ganha" }, "Ganhamos"), h("option", { value: "perdida", selected: ct.status === "perdida" }, "Perdemos"));
      const msg = h("p", { class: "msg-ok oculto", role: "status" });
      const f = h("form", { class: "acao", novalidate: true },
        h("h3", {}, "Contestação"),
        h("p", { class: "aviso" }, `Enviada em ${fmt(ct.em)} por ${ct.por || "—"}: ${ct.motivo}.`), ct.mensagem ? h("p", { class: "relato" }, ct.mensagem) : null,
        h("label", { for: "dv-res" }, "Resultado ", h("span", { class: "dica" }, "(quando o Mercado Livre decidir; informe o valor recuperado nos custos)")), resSel, msg,
        h("button", { type: "submit", class: "sec mini" }, "Salvar resultado"));
      f.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const r = await api("PATCH", `/ocorrencias/${encodeURIComponent(o.protocolo)}/devolucao`, { contestacaoResultado: resSel.value || null });
        if (r.ok) await recarregar(); else { msg.textContent = r.json.erro || "Não foi possível salvar."; mostrar(msg, true); }
      });
      return f;
    }
    if (!d.podeContestar) {
      return d.status === "recebida" || d.status === "conferida"
        ? h("p", { class: "aviso" }, "Contestação: o Mercado Livre ainda não liberou essa opção para esta devolução. Use \"Atualizar do Mercado Livre\" depois que ele terminar a conferência dele.") : null;
    }
    const sel = h("select", { id: "dv-ct-motivo" }, h("option", { value: "" }, "Escolha o motivo…"),
      MOTIVOS_CONTESTACAO.map((m) => h("option", { value: m.id, selected: m.conf && m.conf === d.conferencia }, m.nome + (m.foto ? " (exige foto)" : ""))));
    const txt = h("textarea", { id: "dv-ct-msg", rows: "3", maxlength: "1000", placeholder: "Explique o que aconteceu com o produto devolvido." });
    const fotos = h("input", { type: "file", id: "dv-ct-fotos", accept: "image/jpeg,image/png,image/webp", multiple: true });
    const msg = h("p", { class: "msg-ok oculto", role: "status" });
    const f = h("form", { class: "acao", novalidate: true },
      h("h3", {}, "Contestar no Mercado Livre"),
      h("p", { class: "aviso" }, "Use quando o produto voltou com problema. Vai direto ao Mercado Livre, com as fotos de prova. Só dá para enviar uma vez."),
      h("label", { for: "dv-ct-motivo" }, "Motivo"), sel,
      h("label", { for: "dv-ct-msg" }, "Mensagem"), txt,
      h("label", { for: "dv-ct-fotos" }, "Fotos de prova ", h("span", { class: "dica" }, "(até 5, JPG, PNG ou WebP, 5 MB cada)")), fotos, msg,
      h("button", { type: "submit", class: "mini" }, "Enviar contestação"));
    f.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (!sel.value) { msg.textContent = "Escolha o motivo."; mostrar(msg, true); return; }
      if (txt.value.trim().length < 5) { msg.textContent = "Explique o problema em poucas palavras."; mostrar(msg, true); return; }
      if (!window.confirm("Enviar a contestação ao Mercado Livre? Não dá para desfazer.")) return;
      const btn = f.querySelector("button[type=submit]"); btn.disabled = true;
      const fd = new FormData();
      fd.append("motivo", sel.value); fd.append("mensagem", txt.value);
      for (const arq of fotos.files) fd.append("fotos", arq);
      const res = await fetch(`/api/admin/ocorrencias/${encodeURIComponent(o.protocolo)}/devolucao/contestar`, {
        method: "POST", credentials: "same-origin", headers: { "x-requested-with": "painel" }, body: fd,
      });
      const j = await res.json().catch(() => ({}));
      btn.disabled = false;
      if (res.ok) await recarregar(); else { msg.textContent = j.erro || "Não foi possível enviar."; mostrar(msg, true); }
    });
    return f;
  }

  // ---------- conta da venda (v1.9.0) ----------
  const PENDENCIA = { nenhuma: "Sem pendência", aguardando: "Aguardando retorno do Mercado Livre", creditou: "Mercado Livre creditou", negou: "Mercado Livre negou" };
  const PAGTO = { in_mediation: "Em mediação (retido)", approved: "Aprovado", refunded: "Reembolsado ao comprador", partially_refunded: "Parcialmente reembolsado", charged_back: "Estornado (chargeback)", cancelled: "Cancelado" };
  const sinal = (v) => (typeof v === "number" ? (v < 0 ? "−" : "") + reaisTxt(Math.abs(v)) : "—");

  function blocoConta(o) {
    const c = o.conta;
    if (!c && estado.eu?.papel === "atendimento") return null; // v1.11.0: conta da venda só para o gerente
    if (!c) return o.origem === "ml" ? h("p", { class: "aviso" }, "Conta da venda ainda não consultada no Mercado Livre. Ela é montada sozinha na próxima sincronização.") : null;
    const recarregar = async () => { await selecionar(o.protocolo, false); await carregarLista(); };
    const etiquetaNota = c.etiquetaOrigem === "faturamento" ? " (confirmada no faturamento)" : c.etiquetaOrigem === "devolucao" ? " (custo do envio da devolução no ML)"
      : c.etiquetaOrigem === "devolucao_manual" ? " (lançada na devolução)" : c.etiquetaOrigem === "mediador" ? " (prevista pela mensagem do mediador, ainda não cobrada no faturamento)"
      : c.etiquetaOrigem === "ml_previsto" ? " (prevista pelo ML, ainda não cobrada no faturamento)" : "";
    // v1.10.4: mesma ordem do "Recebimento" do ML (preço, tarifa, envios, cancelamentos, total), só com dados reais
    const origemTxt = (o2) => (o2 === "mercado_livre" ? "" : o2 === "pagamento" ? " (pelo pagamento do ML)" : o2 === "faturamento" ? " (crédito no faturamento do ML)" : o2 === "venda_cancelada" ? " (venda cancelada: o ML desfaz o frete)" : "");
    const custoLinha = c.custoProduto == null ? null : c.custoConta == null ? { info: c.custoProduto } : -c.custoConta;
    const grupo = (titulo, itens) => {
      const vis = itens.filter((x) => x[1] != null);
      return vis.length ? [h("dt", { class: "grupo" }, titulo), h("dd", { class: "grupo" }, ""), ...vis.flatMap(([k, v, nota]) => [h("dt", { class: "linha-sub" }, k, nota ? h("small", {}, nota) : null),
        typeof v === "object" ? h("dd", { class: "fora" }, reaisTxt(v.info)) : h("dd", { class: v < 0 ? "neg" : "pos" }, sinal(v))])] : [];
    };
    const dl = h("dl", { class: "conta-dl" },
      grupo("Mercado Livre", [
        ["Preço do produto", c.preco, ""],
        ["Tarifa de venda", c.tarifa == null ? null : -c.tarifa, ""],
        ["Envio (frete de ida)", c.freteIda == null ? null : -c.freteIda, ""],
        ...(c.freteCobrado ? [["Envio cobrado à parte (faturamento)", -c.freteCobrado, ""]] : []),
        ["Etiqueta de devolução", c.etiqueta == null ? (typeof c.etiquetaMl === "number" ? { info: c.etiquetaMl } : null) : -c.etiqueta,
          c.etiqueta == null && typeof c.etiquetaMl === "number" ? " (prevista pelo ML, ainda não cobrada: fora do total)" : etiquetaNota],
      ]),
      grupo(`Cancelamentos${c.cancelamentos != null ? " " + sinal(c.cancelamentos) : ""}`, [
        ["Cancelamento do produto", c.cancelProduto ? -c.cancelProduto : null, " (devolvido ao comprador)"],
        ["Reembolso ao comprador pago pelo ML", c.reembolsoCobertoMl ? { info: c.reembolsoCobertoMl } : null, " (coberto pelo Mercado Livre: não sai da MCS)"],
        ["Cancelamento do pagamento do frete", c.freteCompradorDevolvido ? -c.freteCompradorDevolvido : null, " (frete pago pelo comprador, devolvido a ele)"],
        ["Cancelamento da tarifa de venda", c.tarifaCancelada, origemTxt(c.tarifaCanceladaOrigem)],
        ["Tarifa de venda cobrada de novo", c.tarifaRecobrada ? -c.tarifaRecobrada : null, " (o ML cancelou a tarifa e cobrou de novo ao cobrir o reembolso)"],
        ["Cancelamento da tarifa de envio", c.envioCancelado, origemTxt(c.envioCanceladoOrigem)],
        ["Tarifas canceladas pelo ML", c.tarifasCanceladas, " (reembolso menos o líquido que a MCS recebeu)"],
      ]),
      grupo("MCS", [
        ["Outros créditos do ML", c.outrosCreditos ? c.outrosCreditos : null, c.outrosCreditosOrigem ? (c.outrosCreditosOrigem === "devolucao" ? " (recuperado, lançado na devolução)" : " (créditos do faturamento sem cobrança correspondente)")
          : c.recuperadoDevolucao && c.recuperadoDevolucao >= c.outrosCreditos ? " (recuperado, lançado na devolução)" : " (coberturas e bonificações no faturamento)"],
        ["Outros custos da devolução", c.outrosDevolucao ? -c.outrosDevolucao : null, " (lançado na devolução)"],
        // v1.29.0: devolução parcial: o que ficou com o comprador e a perda nas que voltaram, em linhas separadas
        ...(c.custoFicou != null ? [
          // v1.30.5: unidade paga pelo comprador é venda concluída: aparece só como informação, sem descontar
          c.ficouPago
            ? [`Produto que ficou com o comprador (${c.ficouQtd} un.)`, { info: c.custoFicouProduto }, " (venda paga: não é custo da devolução)"]
            : [`Produto que ficou com o comprador (${c.ficouQtd} un.)`, -c.custoFicou, " (o Mercado Livre devolveu o valor: ficou sem pagar)"],
          ["Perda na devolução", c.perdaParcial ? -c.perdaParcial : null, " (defeito ou não voltou)"],
        ] : [["Custo do produto", custoLinha, c.custoNota ? ` (${c.custoNota})` : ""]]),
      ]));
    const faixaDesfeita = c.pedidoCancelado ? h("div", { class: "faixa aviso-f" }, `Venda cancelada pelo Mercado Livre${c.canceladoEm ? ` em ${fmt(c.canceladoEm)}` : ""}.`) : null;
    // v1.11.0: erro ao ler o ML e botão para ler de novo agora
    const msgAt = h("span", { class: "oculto", role: "status" });
    const btAt = h("button", { type: "button", class: "sec mini" }, "Atualizar do Mercado Livre");
    btAt.addEventListener("click", async () => {
      btAt.disabled = true; btAt.textContent = "Atualizando… (até 30 s)";
      const r = await api("POST", `/ocorrencias/${encodeURIComponent(o.protocolo)}/conta/atualizar`);
      btAt.disabled = false; btAt.textContent = "Atualizar do Mercado Livre";
      if (r.ok) await recarregar(); else { msgAt.textContent = " " + (r.json.erro || "Não foi possível ler o Mercado Livre."); mostrar(msgAt, true); }
    });
    const faixaErro = c.erroMl ? h("div", { class: "faixa aviso-f" }, c.erroMl) : null;
    // v1.26.0: conta montada só com os dados do ML; provisória enquanto o ML ainda pode mudar algo
    const faixaOficial = c.totalMl == null ? null : c.provisorio
      ? h("div", { class: "faixa aviso-f" }, c.oficial ? "Provisório até o ML fechar a venda: " : "Estimativa: ", (c.provisorioMotivos || []).join("; ") + ".")
      : c.oficial ? h("div", { class: "faixa ok" }, "Conta fechada, com os valores do Mercado Livre.") : null;
    // v1.30.8: "Conferir conta": o que pede um olho humano (nenhum valor é mudado por isso)
    const faixaConferir = (c.conferir || []).length
      ? h("div", { class: "faixa aviso-f conferir" }, h("strong", {}, "Conferir conta: "), c.conferir.join("; ") + ". Compare com a tela da venda no Mercado Livre.")
      : null;
    const semDados = c.preco == null && !c.erroMl ? h("p", { class: "aviso" }, "Os valores do Mercado Livre ainda não foram lidos para esta venda.") : null;
    const total = h("div", { class: "conta-total" },
      h("div", {}, h("span", {}, "Total no Mercado Livre"), h("b", { class: (c.totalMl ?? 0) < 0 ? "neg" : "pos" }, sinal(c.totalMl))),
      h("div", {}, h("span", {}, "Resultado para a MCS"), h("b", { class: (c.resultado ?? 0) < 0 ? "neg" : "pos" }, sinal(c.resultado))));
    const dinheiro = [
      c.pagamentoStatus ? `Pagamento: ${PAGTO[c.pagamentoStatus] || c.pagamentoStatus}` : null,
      c.liberado == null ? null : c.liberado ? "Dinheiro liberado" : `Dinheiro ainda não liberado${c.liberacaoEm ? ` (previsto ${fmt(c.liberacaoEm)})` : ""}`,
      c.liquidoHoje != null ? `Líquido na conta hoje: ${reaisTxt(c.liquidoHoje)}` : null,
      c.atualizadoEm ? `Atualizado do ML em ${fmt(c.atualizadoEm)}` : null,
    ].filter(Boolean).join(" · ");
    const reput = c.reputacaoAfetada == null ? null
      : h("div", { class: "faixa " + (c.reputacaoAfetada ? "aviso-f" : "ok") }, c.reputacaoAfetada ? "Reputação afetada" : "Reputação não afetada", c.reputacaoOrigem === "mediador" ? " (segundo o mediador do ML)" : "");

    // Custo pelo Tiny (v1.10.0): itens com custo unitário, aviso quando falta custo e botão para buscar de novo
    const itensCusto = (c.custoTinyItens || []).filter((i) => i && (i.sku || i.titulo));
    const msgTiny = h("span", { class: "oculto", role: "status" });
    const btTiny = h("button", { type: "button", class: "sec mini" }, "Buscar custo no Tiny");
    btTiny.addEventListener("click", async () => {
      btTiny.disabled = true;
      const r = await api("POST", `/ocorrencias/${encodeURIComponent(o.protocolo)}/custo-tiny`);
      btTiny.disabled = false;
      if (r.ok) await recarregar(); else { msgTiny.textContent = " " + (r.json.erro || "Não foi possível consultar o Tiny."); mostrar(msgTiny, true); }
    });
    const blocoTiny = h("div", { class: "custo-tiny" },
      itensCusto.length
        ? h("details", { class: "lanc" }, h("summary", {}, `Custo no Tiny: ${c.custoTiny == null ? "incompleto" : reaisTxt(c.custoTiny)}${c.custoOrigem === "manual" && c.custoTiny != null ? " (a conta usa o valor digitado)" : ""}`),
            h("ul", {}, itensCusto.map((i) => h("li", {}, `${i.qtd} × ${i.sku || i.titulo}${i.sku && i.titulo ? ` · ${i.titulo}` : ""} · `,
              i.unitario == null ? h("b", { class: "neg" }, "sem custo no cadastro") : h("b", {}, `${reaisTxt(i.unitario)} cada = ${reaisTxt(i.total)}`),
              i.origem === "ficha" ? h("small", {}, " (ficha de lucro do analytics)") : null))))
        : null,
      c.custoTinyErro ? h("p", { class: "aviso" }, c.custoTinyErro) : null,
      h("p", { class: "aviso" }, c.custoTinyEm ? `Custo lido do Tiny em ${fmt(c.custoTinyEm)}. ` : "Custo ainda não buscado no Tiny. ", btTiny, msgTiny));

    // Edição: custo do produto, pendência, reputação
    const custoInicial = emReais(c.custoProduto);
    const custo = h("input", { type: "text", id: "ct-custo", inputmode: "decimal", placeholder: "0,00", autocomplete: "off", value: custoInicial });
    const etiq = h("input", { type: "text", id: "ct-etiq", inputmode: "decimal", placeholder: "0,00", autocomplete: "off", value: c.etiquetaOrigem === "mediador" || c.etiquetaOrigem == null ? emReais(c.etiqueta) : "", disabled: !(c.etiquetaOrigem === "mediador" || c.etiquetaOrigem == null),
      title: c.etiquetaOrigem === "faturamento" ? "Confirmada no faturamento do ML" : String(c.etiquetaOrigem || "").startsWith("devolucao") ? "Vem do frete da devolução (edite no quadro da devolução)" : "" });
    const pend = h("select", { id: "ct-pend" }, Object.entries(PENDENCIA).map(([k, v]) => h("option", { value: k, selected: k === c.pendencia }, v)));
    const obs = h("input", { type: "text", id: "ct-obs", maxlength: "500", placeholder: "Ex.: pedi cobertura em 31/10", value: c.pendenciaObs || "" });
    const rep = h("select", { id: "ct-rep" }, h("option", { value: "", selected: c.reputacaoAfetada == null }, "Não informado"),
      h("option", { value: "sim", selected: c.reputacaoAfetada === true }, "Sim, afetou"), h("option", { value: "nao", selected: c.reputacaoAfetada === false }, "Não afetou"));
    const msg = h("p", { class: "msg-ok oculto", role: "status" });
    const f = h("form", { class: "acao", novalidate: true },
      h("div", { class: "campos-desfecho" },
        h("div", {}, h("label", { for: "ct-custo" }, "Custo do produto (R$)", h("small", {}, c.custoOrigem === "tiny" ? " (do Tiny)" : c.custoOrigem === "manual" ? (c.custoTiny != null ? " (digitado; apague para voltar ao Tiny)" : " (digitado)") : "")), custo),
        h("div", {}, h("label", { for: "ct-etiq" }, "Etiqueta de devolução prevista (R$)"), etiq)),
      h("label", { for: "ct-pend" }, "Pendência com o Mercado Livre"), pend,
      h("label", { for: "ct-obs" }, "Observação da pendência"), obs,
      h("label", { for: "ct-rep" }, "Reputação afetada"), rep, msg,
      h("button", { type: "submit", class: "sec mini" }, "Salvar conta"));
    f.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const v = { pendencia: pend.value, pendenciaObs: obs.value, reputacaoAfetada: rep.value === "" ? null : rep.value === "sim" };
      // Só manda o custo quando a equipe mexeu nele (senão salvaria o valor do Tiny como digitado)
      if (custo.value.trim() !== custoInicial.trim()) v.custoProduto = lerReais(custo.value);
      if (!etiq.disabled) v.etiquetaPrevista = lerReais(etiq.value);
      if ([v.custoProduto, v.etiquetaPrevista].some((x) => Number.isNaN(x))) { msg.textContent = "Valor inválido. Use, por exemplo, 49,90."; mostrar(msg, true); return; }
      const r = await api("PATCH", `/ocorrencias/${encodeURIComponent(o.protocolo)}/conta`, v);
      if (r.ok) await recarregar(); else { msg.textContent = r.json.erro || "Não foi possível salvar."; mostrar(msg, true); }
    });
    const lanc = c.lancamentos && c.lancamentos.length
      ? h("details", { class: "lanc" }, h("summary", {}, `Lançamentos do faturamento do ML (${c.lancamentos.length})`),
          h("ul", {}, c.lancamentos.map((l) => h("li", {}, `${l.data ? fmt(l.data) : "—"} · ${l.descricao}${l.debitado === true ? " (descontado do pagamento)" : l.debitado === false ? " (cobrado à parte)" : ""} · `, h("b", { class: l.valor < 0 ? "pos" : "neg" }, sinal(-l.valor))))))
      : null;
    const pendFaixa = c.pendencia === "aguardando" ? h("div", { class: "faixa aviso-f" }, `Aguardando retorno do Mercado Livre${c.pendenciaEm ? ` desde ${fmt(c.pendenciaEm)}` : ""}${c.pendenciaObs ? ` · ${c.pendenciaObs}` : ""}`) : null;
    // v1.19.0: recolhida por padrão; o resumo já mostra o resultado
    return h("details", { class: "faixa ml-info conta" },
      h("summary", {}, h("strong", {}, "Conta da venda"), c.resultado != null ? h("span", { class: c.resultado < 0 ? "neg" : "pos" }, ` · Resultado para a MCS: ${sinal(c.resultado)}`) : null, h("span", { class: "dica" }, " (clique para abrir)")),
      faixaErro, semDados, faixaDesfeita, faixaConferir, faixaOficial, dl, total, h("p", { class: "aviso" }, btAt, msgAt),
      dinheiro ? h("p", { class: "aviso" }, dinheiro) : null, reput, pendFaixa, blocoTiny, lanc, f);
  }

  // ---------- Mercado Livre (equipe) ----------
  async function carregarMl() {
    const r = await api("GET", "/ml/status");
    const est = $("#ml-estado"), ac = $("#ml-acoes");
    est.replaceChildren(); ac.replaceChildren();
    if (!r.ok) { est.append(h("p", { class: "aviso" }, r.json.erro || "Não foi possível ler o status.")); return; }
    const s = r.json;
    if (!s.configurado) {
      est.append(h("p", { class: "aviso" }, "Falta definir ML_CLIENT_ID e ML_CLIENT_SECRET nas variáveis do Easypanel."));
      return;
    }
    if (!s.conectado) {
      est.append(h("p", {}, "Não conectado."), h("p", { class: "aviso" }, `Na aplicação do Mercado Livre, a URL de redirecionamento deve incluir: ${s.redirectUri}`));
    } else {
      est.append(h("p", {}, h("strong", {}, "Conectado"), ` como ${s.nickname || s.userId}`, ` desde ${fmt(s.conectadoEm)}`),
        h("p", { class: "aviso" }, `Última verificação: ${s.ultimaSync ? fmt(s.ultimaSync) : "ainda não"} · a cada ${s.intervaloMin} min`));
      if (s.ultimoErro) est.append(h("p", { class: "erro-geral" }, "Último erro: " + s.ultimoErro));
    }
    const conectar = h("button", { type: "button", class: s.conectado ? "sec mini" : "primario" }, s.conectado ? "Reconectar" : "Conectar ao Mercado Livre");
    conectar.addEventListener("click", async () => {
      conectar.disabled = true;
      const c = await api("POST", "/ml/conectar");
      if (c.ok && c.json.url) window.location.assign(c.json.url);
      else { conectar.disabled = false; est.append(h("p", { class: "erro-geral" }, c.json.erro || "Não foi possível iniciar a conexão.")); }
    });
    ac.append(conectar);
    if (s.conectado) {
      const sinc = h("button", { type: "button", class: "sec mini" }, "Sincronizar agora");
      sinc.addEventListener("click", async () => {
        sinc.disabled = true; sinc.textContent = "Sincronizando…";
        const x = await api("POST", "/ml/sincronizar");
        const av = $("#ml-aviso");
        av.textContent = x.ok ? `Pronto: ${x.json.novas ?? 0} nova(s), ${x.json.atualizadas ?? 0} atualizada(s), ${x.json.mensagens ?? 0} mensagem(ns).` : (x.json.erro || "Falha ao sincronizar.");
        mostrar(av, true); carregarMl();
      });
      const des = h("button", { type: "button", class: "sec mini" }, "Desconectar");
      des.addEventListener("click", async () => {
        if (!window.confirm("Desconectar o Mercado Livre? As reclamações já importadas continuam no painel.")) return;
        await api("DELETE", "/ml"); carregarMl();
      });
      ac.append(sinc, des);
      carregarFaturamento();
    }
  }

  async function carregarFaturamento() {
    const box = $("#fat-estado");
    box.replaceChildren();
    const r = await api("GET", "/ml/faturamento");
    if (!r.ok) return;
    const f = r.json;
    const btn = h("button", { type: "button", class: "sec mini", disabled: f.emAndamento }, f.emAndamento ? "Baixando em segundo plano…" : "Baixar faturamento agora");
    btn.addEventListener("click", async () => {
      btn.disabled = true; btn.textContent = "Baixando em segundo plano…";
      const x = await api("POST", "/ml/faturamento/sincronizar");
      const av = $("#ml-aviso");
      av.textContent = x.ok ? "Baixa do faturamento iniciada. O Mercado Livre permite 5 consultas por minuto, então pode levar vários minutos; o número abaixo vai subindo." : (x.json.erro || "Falha ao iniciar.");
      mostrar(av, true);
      setTimeout(carregarFaturamento, 20000);
    });
    if (f.emAndamento) setTimeout(() => { if (estado.aba === "equipe") carregarFaturamento(); }, 20000);
    box.append(h("p", {}, h("strong", {}, "Faturamento do ML: "), `${f.lancamentos} lançamento(s) de ${f.pedidos} pedido(s) guardados`, f.ultimaSync ? ` · última baixa ${fmt(f.ultimaSync)}` : " · ainda não baixado (baixa sozinho uma vez por dia)"),
      f.ultimoErro ? h("p", { class: "erro-geral" }, "Último erro: " + f.ultimoErro) : null, h("div", { class: "acoes-u" }, btn));
  }


  // ---------- números ----------
  const NS = "http://www.w3.org/2000/svg";
  function sv(tag, attrs, texto) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    if (texto != null) el.textContent = texto;
    return el;
  }
  // Barras horizontais (sem estilos inline: tudo por atributos SVG)
  function barras(alvo, itens) {
    alvo.replaceChildren();
    if (!itens.length) { alvo.append(h("p", { class: "aviso" }, "Sem dados no período.")); return; }
    const max = Math.max(...itens.map((i) => i.n), 1), linha = 30, larg = 360, rot = 130;
    const svg = sv("svg", { viewBox: `0 0 ${larg} ${itens.length * linha}`, class: "grafico", role: "img", "aria-label": itens.map((i) => `${i.rotulo}: ${i.n}`).join("; ") });
    itens.forEach((i, idx) => {
      const y = idx * linha, w = Math.max(2, ((larg - rot - 44) * i.n) / max);
      svg.append(sv("text", { x: 0, y: y + 19, class: "g-rot" }, i.rotulo.length > 20 ? i.rotulo.slice(0, 19) + "…" : i.rotulo));
      svg.append(sv("rect", { x: rot, y: y + 6, width: w, height: 16, rx: 4, class: "g-barra" }));
      svg.append(sv("text", { x: rot + w + 6, y: y + 19, class: "g-val" }, i.n));
    });
    alvo.append(svg);
  }
  function colunas(alvo, itens) {
    alvo.replaceChildren();
    if (!itens.length) { alvo.append(h("p", { class: "aviso" }, "Sem dados nas últimas 8 semanas.")); return; }
    const max = Math.max(...itens.map((i) => i.n), 1), l = 64, alt = 150;
    const svg = sv("svg", { viewBox: `0 0 ${itens.length * l} ${alt + 40}`, class: "grafico", role: "img", "aria-label": itens.map((i) => `${i.rotulo}: ${i.n}`).join("; ") });
    itens.forEach((i, idx) => {
      const hh = Math.max(2, ((alt - 20) * i.n) / max), x = idx * l + 12;
      svg.append(sv("rect", { x, y: alt - hh, width: l - 24, height: hh, rx: 4, class: "g-barra" }));
      svg.append(sv("text", { x: x + (l - 24) / 2, y: alt - hh - 5, class: "g-val", "text-anchor": "middle" }, i.n));
      svg.append(sv("text", { x: x + (l - 24) / 2, y: alt + 18, class: "g-rot", "text-anchor": "middle" }, i.rotulo));
    });
    alvo.append(svg);
  }
  const horas = (x) => (x == null ? "—" : x < 48 ? `${x.toLocaleString("pt-BR")} h` : `${(x / 24).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} dias`);

  async function carregarNumeros() {
    const r = await api("GET", "/estatisticas?dias=" + encodeURIComponent($("#n-dias").value));
    if (!r.ok) return;
    const d = r.json, box = $("#n-kpis");
    box.replaceChildren();
    for (const [rot, val, cls] of [["Em aberto agora", d.abertas, "nova"], ["Recebidas no período", d.total, "em_analise"], ["Resolvidas", d.resolvidas, "resolvida"],
      ["Tempo até a 1ª resposta", horas(d.horasPrimeiraResposta), "aguardando_cliente"], ["Tempo até resolver", horas(d.horasResolucao), "em_analise"],
      ["Custo das resolvidas", moeda(d.custoTotal) || "R$ 0,00", "nova"],
      ["Satisfação média", d.satisfacao.media == null ? "—" : `${d.satisfacao.media.toLocaleString("pt-BR")} / 5`, "resolvida"]])
      box.append(h("div", { class: "kpi " + cls }, rot, h("b", {}, String(val))));
    // Sempre as últimas 8 semanas (segunda-feira de cada uma), mesmo as vazias
    const hoje = new Date(); hoje.setUTCHours(0, 0, 0, 0);
    const seg = new Date(hoje.getTime() - ((hoje.getUTCDay() + 6) % 7) * 86400000);
    const semanas = [];
    for (let i = 7; i >= 0; i--) {
      const dt = new Date(seg.getTime() - i * 7 * 86400000), k = dt.toISOString().slice(0, 10);
      semanas.push({ rotulo: k.slice(8, 10) + "/" + k.slice(5, 7), n: d.porSemana.find((x) => x.k === k)?.n ?? 0 });
    }
    colunas($("#g-semana"), semanas);
    barras($("#g-canal"), d.porCanal.map((x) => ({ rotulo: d.canais[x.k] || x.k, n: x.n })));
    barras($("#g-tipo"), d.porTipo.map((x) => ({ rotulo: d.tipos[x.k] || x.k, n: x.n })));
    barras($("#g-origem"), d.porOrigem.map((x) => ({ rotulo: x.k === "ml" ? "Mercado Livre (reclamações)" : "Formulário do site", n: x.n })));
    barras($("#g-desfecho"), d.porDesfecho.map((x) => ({ rotulo: x.k === "sem_registro" ? "Não registrado" : d.desfechos[x.k] || x.k, n: x.n })));
    $("#desfecho-custo").textContent = d.porDesfecho.some((x) => x.custo > 0)
      ? "Custo por desfecho: " + d.porDesfecho.filter((x) => x.custo > 0).map((x) => `${x.k === "sem_registro" ? "Não registrado" : d.desfechos[x.k] || x.k} ${moeda(x.custo)}`).join(" · ")
      : "Nenhum custo registrado no período.";
    const s = d.satisfacao;
    if (s.respostas) barras($("#g-satisfacao"), [5, 4, 3, 2, 1].map((n) => ({ rotulo: estrelas(n), n: (d.porNota || []).find((x) => x.k === n)?.n ?? 0 })));
    else $("#g-satisfacao").replaceChildren();
    const cm = d.contaMl || {};
    const nc = $("#n-conta");
    nc.replaceChildren();
    for (const [rot, val, cls] of [["Reclamações do ML com conta", cm.casos ?? 0, "em_analise"], ["Custo para a MCS", moeda(cm.custo) || "R$ 0,00", "nova"],
      ["Vendido nesses pedidos", moeda(cm.vendas) || "R$ 0,00", "resolvida"], ["Reembolsado aos compradores", moeda(cm.reembolsos) || "R$ 0,00", "nova"],
      ["Envios (ida + etiqueta)", moeda(cm.envios) || "R$ 0,00", "aguardando_cliente"], ["Créditos do ML", moeda(cm.creditos) || "R$ 0,00", "resolvida"],
      ["Reputação afetada", cm.reputacao ?? 0, "nova"], ["Aguardando retorno do ML", (cm.pendencias || []).find((x) => x.k === "aguardando")?.n ?? 0, "aguardando_cliente"]])
      nc.append(h("div", { class: "kpi " + cls }, rot, h("b", {}, String(val))));
    barras($("#g-conta-mes"), (cm.porMes || []).map((x) => ({ rotulo: `${x.k.slice(5, 7)}/${x.k.slice(0, 4)} (${x.n})`, n: Math.max(0, Math.round((x.custo || 0) * 100) / 100) })));
    barras($("#g-conta-produto"), (cm.porProduto || []).map((x) => ({ rotulo: `${x.k} (${x.n})`, n: Math.max(0, Math.round((x.custo || 0) * 100) / 100) })));
    barras($("#g-conta-motivo"), (cm.porMotivo || []).map((x) => ({ rotulo: `${d.tipos[x.k] || x.k} (${x.n})`, n: Math.max(0, Math.round((x.custo || 0) * 100) / 100) })));
    $("#satisfacao-info").textContent = s.enviadas || s.respostas
      ? `${s.respostas} resposta(s) de ${s.enviadas} pesquisa(s) enviada(s) no período${s.respostas ? ` · ${Math.round((s.boas / s.respostas) * 100)}% deram 4 ou 5` : ""}.`
      : "Nenhuma pesquisa enviada no período. Elas saem por e-mail algumas horas depois de a ocorrência ser resolvida.";
  }

  // ---------- modelos, QR e backup (equipe) ----------
  async function carregarModelos() {
    const r = await api("GET", "/modelos");
    const ul = $("#modelos");
    ul.replaceChildren();
    if (!r.ok) return;
    for (const m of r.json) {
      const ed = h("button", { type: "button", class: "sec mini" }, "Editar");
      ed.addEventListener("click", () => {
        $("#m-id").value = m.id; $("#m-titulo").value = m.titulo; $("#m-texto").value = m.texto;
        $("#m-salvar").textContent = "Salvar alterações"; mostrar($("#m-cancelar"), true); $("#m-titulo").focus();
      });
      const ex = h("button", { type: "button", class: "sec mini" }, "Excluir");
      ex.addEventListener("click", async () => { if (window.confirm(`Excluir o modelo "${m.titulo}"?`)) { await api("DELETE", "/modelos/" + m.id); carregarModelos(); } });
      ul.append(h("li", {}, h("span", {}, h("strong", {}, m.titulo), h("small", {}, m.texto.length > 110 ? m.texto.slice(0, 110) + "…" : m.texto)), h("span", { class: "acoes-u" }, ed, ex)));
    }
  }
  function limparFormModelo() { $("#f-modelo").reset(); $("#m-id").value = ""; $("#m-salvar").textContent = "Adicionar modelo"; mostrar($("#m-cancelar"), false); }

  function carregarQrs() {
    const alvo = $("#qrs");
    if (alvo.childElementCount) return;
    const canais = estado.meta?.canais || { mercado_livre: "Mercado Livre", shopee: "Shopee", tiktok_shop: "TikTok Shop", loja_propria: "Loja própria" };
    for (const [k, nome] of [["", "Geral (todos os canais)"], ...Object.entries(canais)]) {
      const q = k ? `canal=${k}&` : "";
      alvo.append(h("figure", { class: "qr" },
        h("img", { src: `/api/admin/qr?${q}formato=svg`, alt: `QR code: ${nome}`, width: "132", height: "132", loading: "lazy" }),
        h("figcaption", {}, nome, h("br"),
          h("a", { href: `/api/admin/qr?${q}formato=png`, download: `qr-${k || "geral"}.png` }, "PNG"), " · ",
          h("a", { href: `/api/admin/qr?${q}formato=svg`, download: `qr-${k || "geral"}.svg` }, "SVG"))));
    }
  }

  const tamanho = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB");
  async function carregarBackups() {
    const r = await api("GET", "/backups");
    const ul = $("#backups");
    ul.replaceChildren();
    if (!r.ok) return;
    if (!r.json.length) ul.append(h("li", {}, h("span", { class: "aviso" }, "Nenhum backup ainda: o primeiro sai em até 30 s depois de iniciar, ou use o botão abaixo.")));
    for (const b of r.json.slice(0, 7))
      ul.append(h("li", {}, h("span", {}, h("strong", {}, b.nome), h("small", {}, `${tamanho(b.bytes)} · ${fmt(b.criado.replace("T", " ").slice(0, 19))}`)),
        h("a", { class: "botao-link", href: "/api/admin/backups/" + encodeURIComponent(b.nome) }, "Baixar")));
  }

  const ROT_REG = { login_ok: "Entrou", login_falha: "Senha errada", login_novo_ip: "Entrou de IP novo", alerta_falhas: "Alerta: várias senhas erradas",
    redefinicao_pedida: "Pediu nova senha", senha_redefinida: "Nova senha por e-mail", senha_alterada: "Trocou a senha", usuario_criado: "Criou usuário",
    usuario_alterado: "Alterou usuário", chave_criada: "Criou chave da IA", chave_revogada: "Revogou chave da IA", dados_exportados: "Baixou dados do titular",
    ocorrencia_anonimizada: "Anonimizou ocorrência", ocorrencia_excluida: "Excluiu ocorrência", lista_exportada: "Exportou a lista (CSV)", devolucao_contestada: "Contestou devolução no ML", ml_financeiro_bruto: "Baixou dados financeiros do ML" };
  async function carregarRegistro() {
    const r = await api("GET", "/registro?so=" + encodeURIComponent($("#reg-filtro").value));
    const corpo = $("#registro");
    corpo.replaceChildren();
    if (!r.ok) return;
    if (!r.json.length) corpo.append(h("tr", {}, h("td", { colspan: "4" }, "Nada registrado ainda.")));
    for (const x of r.json)
      corpo.append(h("tr", {}, h("td", {}, fmt(x.criado_em)), h("td", {}, x.quem || x.email || "—"),
        h("td", {}, ROT_REG[x.tipo] || x.tipo, x.detalhe ? h("small", {}, x.detalhe) : null), h("td", { class: "col-m" }, x.ip || "—")));
  }

  // ---------- equipe ----------
  async function carregarEquipe() {
    carregarMl(); carregarModelos(); carregarQrs(); carregarBackups(); carregarRegistro();
    const [u, k] = await Promise.all([api("GET", "/usuarios"), api("GET", "/chaves")]);
    if (u.ok) {
      const corpo = $("#usuarios");
      corpo.replaceChildren();
      for (const x of u.json) {
        const eu = x.email === estado.eu.email;
        const ativar = h("button", { type: "button", class: "sec mini" }, x.ativo ? "Desativar" : "Reativar");
        ativar.disabled = eu;
        ativar.addEventListener("click", async () => {
          const r = await api("PATCH", "/usuarios/" + x.id, { ativo: !x.ativo });
          if (!r.ok) alertaEquipe(r.json.erro); else carregarEquipe();
        });
        const trocar = h("button", { type: "button", class: "sec mini" }, "Nova senha");
        trocar.addEventListener("click", async () => {
          const s = window.prompt(`Nova senha para ${x.nome} (mínimo 10 caracteres):`);
          if (!s) return;
          const r = await api("PATCH", "/usuarios/" + x.id, { senha: s });
          alertaEquipe(r.ok ? "Senha alterada. O usuário precisará entrar de novo." : r.json.erro);
        });
        corpo.append(h("tr", {},
          h("td", {}, h("strong", {}, x.nome), h("small", {}, x.email)),
          h("td", {}, PAPEL[x.papel]),
          h("td", {}, x.ativo ? "Ativo" : "Desativado", h("small", {}, x.ultimo_login ? "Último acesso " + fmt(x.ultimo_login) : "Nunca entrou")),
          h("td", {}, h("div", { class: "acoes-u" }, ativar, trocar))));
      }
    }
    if (k.ok) {
      const ul = $("#chaves");
      ul.replaceChildren();
      if (!k.json.length) ul.append(h("li", {}, h("span", { class: "aviso" }, "Nenhuma chave criada ainda.")));
      for (const c of k.json) {
        const rev = h("button", { type: "button", class: "sec mini" }, "Revogar");
        rev.addEventListener("click", async () => {
          if (!window.confirm(`Revogar a chave "${c.nome}"? O Gerente IA perde o acesso na hora.`)) return;
          await api("DELETE", "/chaves/" + c.id); carregarEquipe();
        });
        ul.append(h("li", {},
          h("span", {}, h("strong", {}, c.nome), h("small", {}, `${c.prefixo}… · ${c.ativa ? "ativa" : "revogada"} · ${c.ultimo_uso ? "último uso " + fmt(c.ultimo_uso) : "nunca usada"}`)),
          c.ativa ? rev : null));
      }
    }
  }
  function alertaEquipe(msg) { erroEm($("#usuario-erro"), msg); }

  // ---------- eventos ----------
  $("#f-login").addEventListener("submit", async (e) => {
    e.preventDefault();
    erroEm($("#login-erro"), ""); mostrar($("#login-ok"), false);
    const r = await api("POST", "/login", { email: $("#l-email").value, senha: $("#l-senha").value });
    if (!r.ok) { erroEm($("#login-erro"), r.json.erro || "Não foi possível entrar."); return; }
    entrar({ tipo: "usuario", ...r.json });
  });
  $("#sair").addEventListener("click", async () => { await api("POST", "/logout"); estado.meta = null; mostrarLogin(); });
  for (const b of document.querySelectorAll(".aba")) b.addEventListener("click", () => abrirAba(b.dataset.aba));

  let timer;
  $("#f-busca").addEventListener("input", (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => { estado.filtro.q = e.target.value.trim(); estado.filtro.pagina = 1; carregarLista(); }, 300);
  });
  $("#f-canal").addEventListener("change", (e) => { estado.filtro.canal = e.target.value; estado.filtro.pagina = 1; carregarLista(); });
  $("#f-origem").addEventListener("change", (e) => { estado.filtro.origem = e.target.value; estado.filtro.pagina = 1; carregarLista(); });
  $("#f-pendencia").addEventListener("change", (e) => { estado.filtro.pendencia = e.target.value; estado.filtro.pagina = 1; carregarLista(); });
  $("#f-status").addEventListener("change", (e) => { estado.filtro.status = e.target.value; estado.filtro.pagina = 1; carregarLista(); });
  $("#f-responsavel").addEventListener("change", (e) => { estado.filtro.responsavel = e.target.value; estado.filtro.pagina = 1; carregarLista(); });
  $("#dv-qualidade").addEventListener("click", () => window.location.assign("/api/admin/qualidade.csv"));
  $("#dv-qualidade-hist").addEventListener("click", () => window.location.assign("/api/admin/qualidade-historico.csv"));
  $("#exportar-csv").addEventListener("click", () => {
    const f = estado.filtro;
    window.location.assign("/api/admin/ocorrencias.csv?" + new URLSearchParams({ q: f.q, canal: f.canal, status: f.status, origem: f.origem, responsavel: f.responsavel, pendencia: f.pendencia }));
  });
  $("#p-ant").addEventListener("click", () => { estado.filtro.pagina--; carregarLista(); });
  $("#p-prox").addEventListener("click", () => { estado.filtro.pagina++; carregarLista(); });
  let esperaDev;
  // ---------- Leitor de código de barras (v1.18.0) ----------
  // O leitor USB digita o código e dá Enter. Bipou: acha o caso pela etiqueta e abre direto na conferência.
  let audio = null;
  function bipe(ok) {
    try {
      audio ??= new (window.AudioContext || window.webkitAudioContext)();
      const osc = audio.createOscillator(), g = audio.createGain();
      osc.frequency.value = ok ? 1200 : 220; osc.type = ok ? "sine" : "square";
      g.gain.value = 0.08; osc.connect(g); g.connect(audio.destination);
      osc.start(); osc.stop(audio.currentTime + (ok ? 0.12 : 0.45));
    } catch { /* sem som */ }
  }
  function abrirBipado(protocolo) {
    // v1.22.1: abre o caso ao lado, na própria aba Devoluções, já na conferência
    estado.bipado = protocolo;
    estado.devFiltro.vista = "tratar";
    if (estado.aba !== "devolucoes") abrirAba("devolucoes"); else carregarDevolucoes();
    selecionar(protocolo);
  }
  function blocoVincular(codigo, candidatos) {
    const saida = h("p", { class: "aviso" });
    const vincular = async (corpo) => {
      saida.textContent = "Ligando…";
      const r = await api("POST", "/bipar/vincular", { codigo, ...corpo });
      if (!r.ok || !r.json.itens?.length) { bipe(false); saida.textContent = r.json.erro || "Não foi possível ligar."; return; }
      bipe(true);
      $("#bp-codigo").value = "";
      $("#bp-msg").replaceChildren(h("p", { class: "aviso" }, `Etiqueta ${codigo} ligada ao caso ${r.json.itens[0].protocolo} e marcada como recebida.`));
      abrirBipado(r.json.itens[0].protocolo);
    };
    const venda = h("input", { type: "text", inputmode: "numeric", placeholder: "Ref. ID da etiqueta ou número da venda (2000…)" });
    const btVenda = h("button", { type: "button", class: "sec" }, "Ligar à venda");
    btVenda.addEventListener("click", () => { const v = venda.value.replace(/\D/g, ""); if (v) vincular({ pedido: v }); });
    venda.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); btVenda.click(); } });
    // v1.24.5: lista com busca (comprador, produto, venda), situação da volta e data, as mais prováveis primeiro
    const SITUACAO = (i) => i.origem !== "entrega" ? "reclamação no ML"
      : i.devolucao === "recebida" ? "já marcada como recebida"
      : i.ml_subtype === "returned" ? "ML diz: devolvida ao vendedor"
      : /return/.test(i.ml_subtype || "") ? "ML diz: voltando" : "entrega não realizada";
    const dataCurta = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || ""); return m ? `${m[3]}/${m[2]}` : ""; };
    const linhas = candidatos.map((i) => {
      const b = h("button", { type: "button", class: "sec bp-cand" },
        h("strong", {}, i.produto?.titulo || "Produto"),
        h("span", {}, `${i.nome} · venda ${i.pedido} · ${SITUACAO(i)}${dataCurta(i.voltou_em) ? " · " + dataCurta(i.voltou_em) : ""}`));
      b.addEventListener("click", () => vincular({ protocolo: i.protocolo }));
      // v1.24.7: o filtro também acha pelo Ref. ID da etiqueta (envio de ida)
      b.dataset.busca = `${i.nome} ${i.pedido} ${i.protocolo} ${i.envio_id || ""} ${i.envio_ida || ""} ${i.carrinho || ""} ${i.produto?.titulo || ""}`.toLowerCase();
      return b;
    });
    const filtro = h("input", { type: "search", placeholder: "Filtrar por comprador, produto ou venda" });
    const vazio = h("p", { class: "aviso", hidden: true }, "Nenhuma com esse filtro. Se for o Ref. ID ou a venda, tecle Enter para ligar a etiqueta.");
    // Enter no filtro com um número: liga direto pelo Ref. ID ou pela venda
    filtro.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      const visiveis = linhas.filter((b) => !b.hidden);
      if (visiveis.length === 1) return visiveis[0].click();
      const v = filtro.value.replace(/\D/g, "");
      if (v.length >= 8) vincular({ pedido: v });
    });
    filtro.addEventListener("input", () => {
      const t = filtro.value.trim().toLowerCase();
      let n = 0;
      for (const b of linhas) { const ok = !t || b.dataset.busca.includes(t); b.hidden = !ok; if (ok) n++; }
      vazio.hidden = n > 0;
    });
    return h("div", { class: "bp-opcoes" },
      h("p", { class: "aviso" }, candidatos.length
        ? `Mais fácil: digite o "Ref. ID" impresso na etiqueta (no alto, perto do endereço do remetente) no campo do bipe ou aqui embaixo, ou o número da venda. Ou procure na lista das ${candidatos.length} devoluções sem etiqueta de volta:`
        : 'Digite o "Ref. ID" impresso na etiqueta (perto do endereço do remetente, no alto) ou o número da venda:'),
      h("div", { class: "bp-venda" }, venda, btVenda), saida,
      ...(candidatos.length ? [filtro, vazio, h("div", { class: "bp-lista" }, linhas)] : []));
  }
  $("#bipar").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const campo = $("#bp-codigo"), msg = $("#bp-msg");
    const codigo = campo.value.trim();
    if (!codigo) return;
    msg.replaceChildren(h("p", { class: "aviso" }, "Procurando…"));
    const r = await api("GET", "/bipar?codigo=" + encodeURIComponent(codigo));
    const itens = r.ok ? r.json.itens : [];
    if (!r.ok || !itens.length) {
      bipe(false);
      msg.replaceChildren(h("p", { class: "bp-erro" }, r.ok
        ? (r.json.aviso ? `Nenhum caso com o código ${codigo}. ${r.json.aviso}` : `Nenhum caso com o código ${codigo}. Confira se é a etiqueta do Mercado Livre, ou busque pelo pedido ou comprador na lista.`)
        : r.json.erro || "Não foi possível procurar."));
      // v1.24.0: a etiqueta de volta nem sempre aparece no ML: a equipe aponta o caso ou digita a venda, e a etiqueta fica ligada
      const num = r.ok ? (r.json.codigos || []).find((c) => /^\d{8,}$/.test(c)) : null;
      if (num) msg.append(blocoVincular(num, r.json.candidatos || []));
      estado.voltaPendente = num || null;
      campo.select();
      return;
    }
    // v1.24.7: bipou (ou digitou) o Ref. ID logo depois de uma etiqueta não achada: liga aquela etiqueta a este caso
    const pendente = estado.voltaPendente;
    estado.voltaPendente = null;
    if (itens.length === 1 && pendente && !(r.json.codigos || []).includes(pendente)) {
      const v = await api("POST", "/bipar/vincular", { codigo: pendente, protocolo: itens[0].protocolo });
      if (v.ok) {
        bipe(true); campo.value = "";
        msg.replaceChildren(h("p", { class: "aviso" }, `Etiqueta ${pendente} ligada ao caso ${itens[0].protocolo} e marcada como recebida.`));
        abrirBipado(itens[0].protocolo); return;
      }
    }
    if (itens.length === 1) {
      bipe(true); campo.value = "";
      // v1.23.0: pacote que voltou sem reclamação (comprador não encontrado): o caso foi aberto agora
      msg.replaceChildren(...(r.json.novo ? [h("p", { class: "aviso" }, `Pacote devolvido pelo Mercado Envios sem reclamação: caso ${itens[0].protocolo} aberto e marcado como recebido.`)] : []));
      abrirBipado(itens[0].protocolo); return;
    }
    bipe(true);
    msg.replaceChildren(h("div", { class: "bp-opcoes" }, h("p", { class: "aviso" }, `${itens.length} casos com esse código. Escolha:`),
      itens.map((i) => {
        const b = h("button", { type: "button", class: "sec" }, `${i.protocolo} · ${i.nome} · pedido ${i.pedido}${i.produto?.titulo ? " · " + i.produto.titulo : ""}`);
        b.addEventListener("click", () => { campo.value = ""; msg.replaceChildren(); abrirBipado(i.protocolo); });
        return b;
      })));
    campo.select();
  });

  $("#dv-busca").addEventListener("input", (e) => {
    clearTimeout(esperaDev);
    esperaDev = setTimeout(() => { estado.devFiltro.q = e.target.value.trim(); estado.devFiltro.pagina = 1; carregarDevolucoes(); }, 300);
  });
  $("#dv-status").addEventListener("change", (e) => { estado.devFiltro.status = e.target.value; estado.devFiltro.pagina = 1; carregarDevolucoes(); });
  $("#dv-ant").addEventListener("click", () => { estado.devFiltro.pagina--; carregarDevolucoes(); });
  $("#dv-prox").addEventListener("click", () => { estado.devFiltro.pagina++; carregarDevolucoes(); });

  $("#f-usuario").addEventListener("submit", async (e) => {
    e.preventDefault();
    erroEm($("#usuario-erro"), "");
    const r = await api("POST", "/usuarios", { nome: $("#u-nome").value, email: $("#u-email").value, senha: $("#u-senha").value, papel: $("#u-papel").value });
    if (!r.ok) { erroEm($("#usuario-erro"), r.json.erro || "Não foi possível criar."); return; }
    e.target.reset(); carregarEquipe();
  });
  $("#f-chave").addEventListener("submit", async (e) => {
    e.preventDefault();
    erroEm($("#chave-erro"), "");
    const r = await api("POST", "/chaves", { nome: $("#k-nome").value });
    if (!r.ok) { erroEm($("#chave-erro"), r.json.erro || "Não foi possível gerar."); return; }
    $("#chave-token").textContent = r.json.token;
    mostrar($("#chave-nova"), true);
    e.target.reset(); carregarEquipe();
  });
  $("#chave-copiar").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText($("#chave-token").textContent); $("#chave-copiar").textContent = "Copiada!"; }
    catch { $("#chave-copiar").textContent = "Selecione e copie a chave acima"; }
  });
  $("#f-senha").addEventListener("submit", async (e) => {
    e.preventDefault();
    erroEm($("#senha-erro"), ""); mostrar($("#senha-ok"), false);
    const r = await api("POST", "/eu/senha", { atual: $("#s-atual").value, nova: $("#s-nova").value });
    if (!r.ok) { erroEm($("#senha-erro"), r.json.erro || "Não foi possível trocar."); return; }
    e.target.reset(); mostrar($("#senha-ok"), true);
  });

  $("#n-dias").addEventListener("change", carregarNumeros);
  $("#reg-filtro").addEventListener("change", carregarRegistro);
  $("#c-avisos").addEventListener("change", async (e) => {
    const r = await api("POST", "/eu/avisos", { email: e.target.checked }), m = $("#avisos-ok");
    m.textContent = r.ok ? (e.target.checked ? "Avisos por e-mail ligados." : "Avisos por e-mail desligados.") : (r.json.erro || "Não foi possível salvar.");
    mostrar(m, true);
  });
  $("#f-modelo").addEventListener("submit", async (e) => {
    e.preventDefault();
    erroEm($("#modelo-erro"), "");
    const id = $("#m-id").value, corpo = { titulo: $("#m-titulo").value, texto: $("#m-texto").value };
    const r = id ? await api("PATCH", "/modelos/" + id, corpo) : await api("POST", "/modelos", corpo);
    if (!r.ok) { erroEm($("#modelo-erro"), r.json.erro || "Não foi possível salvar."); return; }
    limparFormModelo(); carregarModelos();
  });
  $("#m-cancelar").addEventListener("click", limparFormModelo);
  $("#b-agora").addEventListener("click", async () => {
    const r = await api("POST", "/backups"), m = $("#backup-msg");
    m.textContent = r.ok ? "Backup criado." : (r.json.erro || "Falha ao criar o backup."); mostrar(m, true); carregarBackups();
  });

  // Recuperação de senha
  $("#ir-esqueci").addEventListener("click", () => { mostrar($("#v-login"), false); mostrar($("#v-esqueci"), true); $("#e-email").value = $("#l-email").value; $("#e-email").focus(); });
  $("#voltar-login").addEventListener("click", () => { mostrar($("#v-esqueci"), false); mostrar($("#v-login"), true); });
  $("#f-esqueci").addEventListener("submit", async (e) => {
    e.preventDefault();
    erroEm($("#esqueci-erro"), ""); mostrar($("#esqueci-ok"), false);
    const r = await api("POST", "/esqueci", { email: $("#e-email").value });
    if (!r.ok) { erroEm($("#esqueci-erro"), r.json.erro || "Não foi possível enviar."); return; }
    $("#esqueci-ok").textContent = r.json.mensagem; mostrar($("#esqueci-ok"), true);
  });
  $("#f-redefinir").addEventListener("submit", async (e) => {
    e.preventDefault();
    erroEm($("#redef-erro"), "");
    const token = new URLSearchParams(location.hash.slice(1)).get("redefinir") || "";
    const r = await api("POST", "/redefinir", { token, nova: $("#r-nova").value });
    if (!r.ok) { erroEm($("#redef-erro"), r.json.erro || "Não foi possível salvar."); return; }
    history.replaceState(null, "", location.pathname);
    $("#r-nova").value = "";
    mostrarLogin();
    erroEm($("#login-erro"), "");
    $("#login-ok").textContent = "Senha alterada. Entre com a nova senha."; mostrar($("#login-ok"), true);
  });
  window.addEventListener("hashchange", () => { if (estado.eu && estado.aba === "ocorrencias") abrirDoHash(); });
  setInterval(() => { if (estado.eu && estado.aba === "ocorrencias" && document.visibilityState === "visible") carregarLista(); }, 60000);
  setInterval(() => { if (estado.eu && estado.aba === "devolucoes" && document.visibilityState === "visible") carregarDevolucoes(); }, 60000);

  // ---------- início ----------
  (async function iniciar() {
    try {
      const cfg = await (await fetch("/api/config")).json();
      $("#rodape").textContent = cfg.marca + " · painel v" + cfg.versao;
    } catch {}
    if (new URLSearchParams(location.hash.slice(1)).get("redefinir")) {
      mostrarLogin(); mostrar($("#v-login"), false); mostrar($("#v-redefinir"), true); $("#r-nova").focus();
      return;
    }
    const r = await api("GET", "/me");
    if (r.ok && r.json.tipo === "usuario") entrar(r.json); else mostrarLogin();
  })();
})();
