# Changelog

## v1.35.0 — 2026-12-08

- **Dossiê do produto** (aba nova no menu): busque pelo nome ou SKU e veja todas as reclamações e devoluções daquele item, do mais novo ao mais velho, com relato, como voltou, motivo, análise de qualidade, histórico da tratativa, fotos do cliente e arquivos da tratativa. Resumo por assunto e por "como voltou" no topo. Sem dados do cliente (nome, e-mail, telefone), para mandar ao Inmetro ou ao fabricante.
  - **Imprimir / salvar em PDF** (o menu e os botões somem na impressão).
  - **Baixar tudo (.zip)**: `resumo-dos-casos.csv`, `historico-de-qualidade.csv` e, por caso, as fotos do cliente e os arquivos da tratativa (`GET /api/admin/dossie.zip?chave=`).
  - O mesmo SKU em anúncios diferentes conta como um produto só; sem SKU, junta pelo título.
  - Rotas `GET /api/admin/produtos/busca?q=` e `GET /api/admin/dossie?chave=` (pessoas logadas).
- **Busca das listas** de Ocorrências e Devoluções também acha pelo nome ou SKU do produto.
- Fotos de reclamações do Mercado Livre continuam só no ML (a Central não guarda); entram no dossiê as fotos enviadas pelo formulário e os arquivos da tratativa.

## v1.34.0 — 2026-12-08

- **Arquivos da tratativa com o fornecedor** no quadro Análise de qualidade (exigência do Inmetro): anexe conversas, e-mails, laudos e prints (PDF, fotos, TXT, e-mail, Word, Excel, ZIP, áudio e vídeo MP4; até 15 MB cada, 10 por vez). Envia na hora, sem esperar o "Salvar". Cada arquivo mostra quem anexou e quando, baixa com o nome original e pode ser removido; anexar e remover vão para o histórico do caso. Ficam separados das fotos do cliente, numa tabela nova `qualidade_anexos`. Na anonimização (LGPD) os arquivos da tratativa ficam; na exclusão saem junto.
- **Nova opção "Ação corretiva implementada"** em "Tratativa com o fabricante".
- **Relatório de qualidade** ganha a coluna "Arquivos da tratativa" (nomes dos arquivos) e passa a trazer também casos que só têm arquivos.
- **Histórico das tratativas guardado por pelo menos 1 ano** (exigência do Inmetro):
  - tabela nova `qualidade_historico`, que só cresce: cada mudança da análise (com o texto inteiro da análise e da ação corretiva), cada arquivo anexado ou tirado da lista, com quem e quando. Aparece no fim do quadro ("Histórico da tratativa") e no botão novo **Histórico de qualidade** (CSV);
  - "Remover" um arquivo só tira da lista: o arquivo continua guardado;
  - caso com análise de qualidade não pode ser excluído antes de `QUALIDADE_RETENCAO_MESES` (padrão 24, mínimo 12) depois da última mudança. A anonimização (LGPD) continua liberada e não toca na análise, nos arquivos nem no histórico;
  - backup diário passa a guardar também o primeiro backup de cada mês por `BACKUP_MESES` (padrão 13), além dos `BACKUP_MANTER` diários.
- **Rota para o Gerente IA** `GET /api/admin/qualidade/casos?dias=7` (chave da IA ou gerente): casos de defeito de funcionamento conferidos no período, sem dado do cliente. O Gerente usa para avisar quem fala com o fabricante.

## v1.33.0 — 2026-12-08

- **Análise de qualidade na conferência da devolução** (para a certificação no Inmetro). Nova opção "Voltou com defeito de funcionamento" em "Como o produto voltou". Ao escolher, abre o quadro **Análise de qualidade** com: modelo / lote, risco à segurança (Sim / Não / Em análise), solução ao consumidor, observações e análise do defeito, tratativa com o fabricante e ação corretiva e verificação de eficácia. Salva no mesmo botão "Salvar" da aba Conferência; cada mudança vai para o histórico do caso, com quem fez e quando. Risco "Sim" mostra um aviso vermelho para separar o produto.
- **Relatório de qualidade em CSV** (botão na aba Devoluções, rota `GET /api/admin/qualidade.csv`): todos os casos com defeito de funcionamento ou com análise preenchida, com produto, SKU, lote, risco, solução, análise, fabricante e ação corretiva. Sem valores em R$, então o perfil Atendimento também pode baixar.
- O defeito de funcionamento conta como produto que voltou com problema na conta da venda (como "Voltou danificado"). Coluna nova `devolucoes.qualidade_json` (criada sozinha ao subir).

## v1.32.1 — 2026-12-06

- **Botão "Perguntar à IA" funcionando na Central.** A política de segurança (CSP) do painel bloqueava o estilo que o menu criava por script, e o painel do chat não abria ao clicar. O visual do botão e do chat passou para o `mcs-tema.css` (`mcs-menu.js` v2.1.1).
- **Botão no mesmo formato dos itens do menu** (ícone e texto, mesmo tamanho), em vez do botão laranja grande.

## v1.32.0 — 2026-12-06

- **Botão "Perguntar à IA" no menu lateral** (`public/mcs-menu.js` v2.1.0, igual em todos os sistemas). Abre, do lado direito, o chat do Gerente IA, que sabe em que tela a pessoa está: explica a tela e os processos (a partir de um manual dos sistemas escrito no Gerente) e dá dicas com os dados reais. No celular aparece também um botão redondo no canto.
- **Login do chat = login da Central.** Rota nova `POST /api/admin/ia/conferir-login`, só para a chave do Gerente IA (`mcsia_`): recebe e-mail e senha, responde nome e perfil se conferem, e não cria sessão. Usa o mesmo limite de tentativas do login do painel e grava no registro de atividades ("chat do Gerente IA"). O perfil Atendimento continua sem ver valores também no chat.
- **CSP do painel libera o chat** (`frame-src` com o endereço do Gerente). Variável opcional `GERENTE_CHAT_URL` (padrão `https://gerente.mcs.ind.br`).

## v1.31.1 — 2026-12-05

- **Menu lateral em novos grupos.** As telas da Análise saem do grupo "Mercado Livre" e ficam soltas em três grupos: Vendas ML (Hoje, Operação, Desempenho, Promoções, Acompanhamento), Produtos e estoque (Reposição, Compras, Custos) e Crescimento (Radar de produtos, Vídeos, Recriar anúncios). Cada item abre a Análise já na tela certa. Só muda `public/mcs-menu.js`; nada muda no funcionamento da Central.

## v1.31.0 — 2026-12-04

- **Porta de entrada dos sistemas internos (app.mcs.ind.br).** Página nova com um cartão para cada sistema da MCS (Ocorrências, Perguntas do ML, Análise de Mercado, Recriar anúncios, Pedidos & NF, Etiquetas, Dashboard e Backup Tiny), nos mesmos grupos do menu lateral e no padrão visual comum. Cada sistema continua no seu endereço; a página só leva até ele. Ela é servida por esta Central: quando o endereço aberto é `app.mcs.ind.br`, a raiz mostra a porta de entrada em vez do formulário. Basta acrescentar o domínio `app.mcs.ind.br` ao serviço da Central. Outros endereços: variável `PORTAL_HOSTS` (separados por vírgula). Também abre em `/entrada` em qualquer endereço da Central.

## v1.30.8 — 2026-12-04

- **Aviso "Conferir conta".** A conta da venda mostra uma faixa "Conferir conta" quando algo pede um olho humano. Nenhum valor é mudado por causa dela. Os motivos:
  - lançamento do Mercado Livre que a Central não sabe classificar, com a descrição e o valor;
  - conta ainda estimada (pagamento no Mercado Pago não lido) mais de 7 dias depois da reclamação;
  - conta ainda provisória mais de 45 dias depois;
  - etiqueta digitada pela equipe diferente da cobrada pelo ML;
  - erro ao ler o custo no Tiny quando ele é necessário.
- **Cartão "Conferir conta" na aba Devoluções** (só para quem vê custos), com o número de casos dos últimos 120 dias e a lista ao clicar, em qualquer vista. As 7 vendas reais dos testes não geram aviso.

## v1.30.7 — 2026-12-04

- **Reembolso pago pelo ML: conta igual à do ML.** Quando o ML cobre o reembolso ao comprador ("decidimos creditar o valor da venda"), o estorno da tarifa no pagamento faz parte desse reembolso e não volta para a MCS, e o ML cobra a tarifa de venda de novo no faturamento. A Central somava +6,97 de "cancelamento da tarifa" e ignorava a nova cobrança. Agora segue os lançamentos do ML: sem o estorno, e com a linha "Tarifa de venda cobrada de novo" em Cancelamentos. Ex.: venda 2000019302236556 (MCS-20261121-BJEJR3): a Central dava 37,57, e o ML mostra 23,63 (cancelamentos -6,97). Essa venda entrou nos testes com os dados reais do ML.

## v1.30.6 — 2026-12-04

- **Sem etiqueta de devolução "prevista" na conta.** A v1.30.2 colocava na conta a etiqueta prevista (mensagem do mediador ou custo do envio de volta que o ML informa) enquanto o faturamento não cobrava. Isso criou cobrança que o ML não fez. Ex.: venda cancelada pelo ML em 19/11 (preço 436,94): a Central mostrava -123,30 de etiqueta prevista, e o total no ML é 0,00. Agora a conta da venda (com o pagamento do Mercado Pago lido) usa só o que o ML cobrou no faturamento ou o que a equipe digitou. O valor que o ML informa continua aparecendo como informação, fora do total.
- **Conferência relê o ML.** Ao salvar a conferência da devolução, a Central lê de novo o pagamento e o faturamento da venda no ML (até 25 s), para a conta usar o valor que está no ML naquele momento. O faturamento continua sendo relido todo dia até a devolução fechar.

## v1.30.5 — 2026-12-04

- **Item que o cliente ficou e pagou não desconta mais na conta.** Na devolução parcial, a unidade que ficou com o comprador e foi paga (o ML só devolveu o dinheiro das que voltaram) é venda concluída: aparece na conta só como informação, e o Resultado bate com o do ML. Só entra como custo quando o ML devolveu o preço inteiro (o comprador ficou com ela sem pagar). Ex.: pedido 342387 no Tiny, 5 ASW-05, 4 voltaram e 1 ficou: a Central descontava 2,02.
- **Itens do pedido marcados num lugar só.** Sai o quadro de marcar e desmarcar do Produto do pedido. Na Conferência do produto aparecem sempre todas as unidades, e cada uma tem as opções "Voltou em bom estado", "Voltou com defeito ou danificada", "Não voltou" e a nova "Cliente ficou com o item". A pré-marcação pela quantidade do ML continua: as unidades que o ML diz que não voltaram já vêm como "Cliente ficou com o item".

## v1.30.4 — 2026-12-04

- **"Atualizar do Mercado Livre" agora traz os valores do faturamento.** O botão da conta da venda lia o faturamento em segundo plano, e a tela recarregava antes de ele chegar, então os valores pareciam não mudar. O botão da devolução nem lia o faturamento. Agora os dois esperam o faturamento da venda (até 25 s, por causa do limite de 5 consultas por minuto no ML) antes de recarregar. Se passar disso, termina em segundo plano e aparece na próxima vez que o caso for aberto.

## v1.30.3 — 2026-12-04

- **Devolução parcial: "ficou com o comprador" escrito na tela.** No quadro Produto do pedido, a unidade desmarcada agora aparece como "ficou com o comprador", e o texto explica que isso não é perda da MCS. Na Conferência, a linha "Fora da devolução" virou "Ficou com o comprador (fora da devolução, não é perda)", e a dica explica a diferença para "Não voltou" (o que deveria ter voltado e não veio, que conta como Produto perdido). A conta não muda: a unidade desmarcada já entrava como "Produto que ficou com o comprador" desde a v1.29.0.

## v1.30.2 — 2026-12-04

- **Etiqueta de devolução prevista entra na conta, como provisória.** Quando o faturamento ainda não mostra a tarifa de devolução e ninguém digitou o valor, a conta usa a prevista (mensagem do mediador ou custo do envio de volta no ML), como a tela da venda do ML já mostra, e fica "provisória" com o motivo. Quando a cobrança aparece no faturamento, passa a "confirmada". Se a devolução encerra sem cobrança, a prevista sai. Ex.: MCS-20261125-JYRCZW (ML: tarifa de devolução 19,58, total -33,29; a Central mostrava -13,71).
- **Faturamento relido todo dia até a devolução fechar** (antes, com a devolução conferida, uma vez por semana).
- **Tarifa de devolução lançada com o número do carrinho** (sem a venda) também entra na conta da venda.

## v1.30.1 — 2026-12-03

- **Lista de Devoluções sem colunas escondidas.** O rastreio (código longo sem espaços) e nomes de comprador sem espaço agora quebram linha, e a coluna Custo volta a aparecer inteira com o caso aberto ao lado (com o menu lateral a lista ficou mais estreita e cortava as colunas).

## v1.30.0 — 2026-12-03

- **Nota fiscal de entrada da devolução no Tiny.** Na Conferência, o botão "Criar nota fiscal de entrada no Tiny" monta a nota de devolução de venda (entrada, finalidade devolução) referenciando a chave da nota de venda do pedido, com o cliente dela e só as unidades que voltaram fisicamente (boas, com defeito ou a conferir; ficam de fora as que o comprador ficou e as que não voltaram), pelo valor unitário da nota de venda. A nota só é criada no Tiny: a equipe revisa e emite lá. Uma por devolução, registrada no histórico. Natureza de operação por `TINY_NATUREZA_DEVOLUCAO_ID` (id no Tiny) ou pelo nome em `TINY_NATUREZA_DEVOLUCAO` (padrão "Devolução de venda"). Item que não está na nota de venda (ex.: kit aberto em componentes) avisa para fazer a nota direto no Tiny.
- O botão de entrada no estoque continua; com a nota criada, ele avisa para não lançar duas vezes as mesmas unidades.

## v1.29.0 — 2026-12-03

- **Devolução parcial com a conta certa.** Quando o comprador fica com parte das unidades, o custo das que ficaram com ele entra na conta (continuam vendidas), somado à perda das que voltaram com defeito ou não voltaram. As que voltaram boas não entram. Na Conta da venda aparecem em linhas separadas: "Produto que ficou com o comprador (N un.)" e "Perda na devolução". Antes, se as devolvidas voltassem boas, o custo do produto inteiro saía da conta.
- **Itens pré-marcados pelo Mercado Livre.** A Central lê na devolução do ML quantas unidades o comprador devolve e de quantas, e pré-marca as caixas de "Marque o que voltou na devolução" (uma vez, só se ninguém marcou): todas na devolução total ou na entrega que voltou; na parcial, as N primeiras quando o pedido é um produto só, sem kit. Uma faixa avisa para conferir. Com kits ou produtos diferentes, segue a marcação na mão.
- **Lançar a entrada no estoque do Tiny.** Na Conferência, o botão "Lançar entrada no estoque do Tiny" lança uma entrada (tipo E) para as unidades conferidas como "Voltou em bom estado", uma por produto, com a observação do protocolo e do pedido. Cada unidade é lançada uma vez só, e fica registrado no histórico. Pedido de uma unidade sem marcação por unidade usa a conferência do produto.

## v1.28.2 — 2026-12-03

- **Menu lateral com todos os sistemas da MCS.** O painel ganha, do lado esquerdo, o mesmo menu dos outros sistemas (Análise de Mercado, Bot de perguntas, Pedidos & NF, Backup...). As abas do painel (Ocorrências, Devoluções, Equipe, Números, Minha conta) aparecem embaixo de "Ocorrências", respeitando o perfil (Atendimento não vê Números). O logo vai para o menu; "Sair" continua no topo. Arquivos comuns: `public/mcs-menu.js` e `public/mcs-tema.css`. Nada muda no funcionamento.

## v1.28.1 — 2026-12-02

- **Os cartões por desfecho vão para a aba Devoluções.** Correção da v1.28.0: os cartões do topo da aba Devoluções (antes Aguardando liberação, Em trânsito, Recebida a conferir, Em contestação e Não chegou) passam a ser um por desfecho do caso: Sem desfecho e os do Mercado Livre (Em análise, Abrir chat com o Mercado Livre, Disputa ganha, Disputa perdida, Finalizado sem disputa) sempre, e os outros quando têm casos. Clicar filtra a lista; o status da devolução continua no seletor.
- **A aba Ocorrências volta aos cartões por status** (Nova, Em análise, Aguardando cliente, Resolvida), como antes da v1.28.0. O nome "Abrir chat com o Mercado Livre" continua.

## v1.28.0 — 2026-12-02

- **Cartões do topo por desfecho.** Os cartões de contagem do painel (antes Nova, Em análise, Aguardando cliente e Resolvida) passam a ser um por desfecho: Sem desfecho e os do Mercado Livre (Em análise, Abrir chat com o Mercado Livre, Disputa ganha, Disputa perdida, Finalizado sem disputa) sempre, e os outros desfechos quando têm casos. Clicar filtra a lista; clicar de novo tira o filtro. O cartão "Aguardando retorno do ML" continua. O filtro de status segue no seletor da lista.
- **"Chat aberto com o Mercado Livre" vira "Abrir chat com o Mercado Livre".** Assim o cartão mostra quantos casos ainda estão pendentes de abrir o chat.

## v1.27.2 — 2026-12-02

- **"Procurar de novo no Tiny" já traz os itens do pedido.** Ao achar o pedido, a Central lê na hora os itens e o custo no Tiny (antes só a rotina diária do custo fazia isso, e o caso ficava sem a lista "No Tiny", como MCS-20261126-RP67Y6).

## v1.27.1 — 2026-12-02

- **"Procurar de novo no Tiny".** A faixa "Pedido não encontrado no Tiny" dos casos do ML ganha um botão que procura o pedido agora pela venda, pelo carrinho e por "S" + envio (lendo o pedido no ML quando o carrinho ou o envio ainda não estão guardados). Achou: o caso passa a "encontrado". Não achou: mostra por quais números procurou, para conferir com o Tiny. Antes a faixa só mudava se o custo fosse buscado e achado.

## v1.27.0 — 2026-12-02

- **Aba Conferência com um botão só.** Conferência do produto, custos desta venda e o desfecho do caso ficam na mesma aba e são salvos juntos pelo botão "Salvar", no fim. Só o que mudou é enviado (um custo intocado não vira "digitado"). Nos casos com devolução, o desfecho saiu da aba Detalhes e foi para a Conferência.
- Marcar ou desmarcar os itens que voltaram (pedidos com kit ou várias unidades) já grava na hora, sem o botão "Salvar itens da devolução".

## v1.26.3 — 2026-12-02

- **Pedido do ML no Tiny também pelo carrinho e pelo envio.** O Tiny guarda no "número do e-commerce" o número da venda, o do carrinho (compra de carrinho) ou "S" + o número do envio (em alguns pedidos, como já visto no sistema de NF). A Central só tentava a venda e o carrinho, e só na importação; casos como MCS-20261126-RP67Y6 ficavam "Pedido não encontrado no Tiny". Agora tenta os três na importação e na busca de custo (rotina diária e botão "Buscar custo no Tiny"), usando o carrinho e o envio de ida guardados na conta da venda. Quando acha, o caso passa a "encontrado".

## v1.26.2 — 2026-12-02

- **Reembolso pago pelo ML não sai da conta da MCS.** Quando o Mercado Livre reembolsa o comprador com dinheiro dele (Compra Garantida; no Mercado Pago o pagamento vem como `bpp_covered`), o reembolso não entra mais como "Cancelamento do produto". A conta mostra a linha "Reembolso ao comprador pago pelo ML", fora do total. Ex.: venda 2000015779280939 (Full, produto descartado): a Central dava -35,77; agora dá 100,22, igual ao ML.
- **Devolução já recebida não deixa a conta provisória.** Só a devolução ainda a caminho ou em contestação mantém o aviso "Provisório até o ML fechar a venda" (antes "Recebida, a conferir" também mantinha, e no Full ela nunca é conferida).
- As contas guardadas ganham o detalhe do pagamento na próxima releitura (automática, ou pelo botão "Atualizar do Mercado Livre").

## v1.26.1 — 2026-12-02

- **Busca pelo número do carrinho.** Quando a compra é de carrinho, a tela do ML mostra o número do carrinho (ex.: #2000016167264129) e não o da venda (2000019675193686). A Central passa a guardar o número do carrinho na conta da venda e acha o caso por ele na busca de ocorrências, na de devoluções, no bipe, no "Ligar à venda" e no filtro da lista de etiquetas. Os casos antigos ganham o número do carrinho na próxima releitura da conta (automática, ou pelo botão "Atualizar do Mercado Livre").

## v1.26.0 — 2026-12-02

- **Conta da venda montada só com os dados do Mercado Livre.** No lugar das regras que deduziam o que o ML devolve (e erravam em casos como 2000019473474248, 2000019521434538 e 2000015841452749), a conta usa:
  - o pagamento no Mercado Pago: cada cobrança (tarifa de venda, taxa do Mercado Pago, frete) com o valor cobrado e quanto foi estornado, lido sempre que a conta é atualizada;
  - o faturamento por venda: o que o ML cobra ou cancela à parte (frete extra, tarifa de devolução). Uma cobrança que já está no pagamento não conta de novo, e o cancelamento dela também não. É lido aos poucos (4 vendas por rodada; o ML permite 5 consultas por minuto) e também pelo botão "Atualizar do Mercado Livre".
  - Conferido com as 5 vendas reclamadas: os totais batem com a tela Recebimento do ML (0,00; -81,15; 0,00; 2,98; 0,00).
- **"Provisório até o ML fechar a venda".** A conta mostra uma faixa com o motivo enquanto o dinheiro não foi liberado, o faturamento da venda ainda não foi lido ou a devolução está em andamento. Fechada, mostra "Conta fechada, com os valores do Mercado Livre". Sem o pagamento lido, fica a conta calculada, marcada como estimativa.
- O faturamento guarda qual cobrança cada cancelamento anula (`anula_id`).

## v1.25.1 — 2026-12-02

- **Comparação das fontes aceita número de carrinho.** Quando o número da tela do ML é o do carrinho (pack), `/api/admin/ml/fontes` abre cada pedido do carrinho em vez de responder "pedido não existe". Faz só uma consulta de faturamento por venda (o ML limita a 5 por minuto) e aceita até 5 vendas por vez.

## v1.25.0 — 2026-12-02

- **Comparação das fontes de dinheiro do ML** (passo 1 para a conta oficial). `/api/admin/ml/fontes?vendas=2000...,2000...` (só gerente) baixa um arquivo com, para cada venda: o que a Central calcula hoje, o pagamento no Mercado Pago (cobranças, estornos, líquido, liberação), os reembolsos, as movimentações da conta, o faturamento por venda e o que já foi guardado do faturamento. Serve para descobrir qual fonte bate com a tela "Recebimento" do ML.

## v1.24.9 — 2026-12-02

- **Correção da v1.24.8.** O cancelamento do frete de ida em venda cancelada só vale quando o pacote não chegou ao comprador (entrega não realizada). Venda entregue e devolvida por reclamação também fica "cancelada" no ML, mas lá ele cobra os dois fretes. Ex.: venda 2000015841452749 volta a dar -81,15 (ida 27,05 + etiqueta de volta 54,10), igual ao ML; a v1.24.8 dava -54,10.

## v1.24.8 — 2026-12-02

- **Venda cancelada zera a conta, como no ML.** Quando o pedido é cancelado e o comprador recebe o reembolso total, o ML desfaz a venda inteira e cancela também o frete de ida, mesmo quando ele não saiu do pagamento e o estorno ainda não aparece no faturamento. A Central agora conta esse cancelamento do frete (linha "Cancelamento da tarifa de envio", com a nota "venda cancelada"). Ex.: venda 2000019473474248 passa de -6,85 para 0,00. Vale para os casos antigos (a conta é calculada na hora).

## v1.24.7 — 2026-12-02

- **Campo do Ref. ID com largura certa.** O campo ao lado de "Ligar à venda" ficava espremido (o botão ocupava a linha toda).
- **Ref. ID no campo do bipe.** Depois de uma etiqueta não achada, bipar ou digitar o Ref. ID (ou a venda) no campo do bipe acha o caso e já liga a etiqueta anterior a ele.
- **Filtro da lista aceita o Ref. ID.** E Enter no filtro com um número liga a etiqueta direto pelo Ref. ID ou pela venda.

## v1.24.6 — 2026-12-02

- **Ligar a etiqueta pelo Ref. ID.** A etiqueta de volta imprime "Ref. ID", que é o envio de ida da venda (ex.: etiqueta 48608227567, Ref. ID 48490674819). Quando o bipe não acha, o campo abaixo aceita esse Ref. ID (ou o número da venda) e liga a etiqueta ao caso certo, sem procurar na lista. A mensagem explica onde fica o Ref. ID.
- A lista de devoluções sem etiqueta de volta deixou de cortar em 80 (o caso MCS-20261201-T4DQPT ficava de fora).

## v1.24.5 — 2026-12-01

- **Lista do bipe mais fácil de usar.** Quando a etiqueta não é achada, a lista vem com as mais prováveis no alto (entrega não realizada que o ML já deu como devolvida ao vendedor, depois as que estão voltando, depois as já recebidas), a mais recente primeiro. Cada linha mostra o produto em destaque, o comprador, a venda, a situação da volta e a data. Tem um campo para filtrar por comprador, produto ou venda, e a lista rola dentro de uma caixa. O campo do número da venda fica no alto.
- Casos novos de entrega não realizada guardam a data em que o pacote voltou, para essa ordem.

## v1.24.4 — 2026-12-01

- **Etiqueta de volta lida na mediação da venda.** O envio de volta das devoluções sem reclamação não aparece em `/shipments` nem no pedido (diagnóstico da venda 2000019473474248: "achou" vazio), mas a venda tem uma mediação (cancelamento). A Central agora lê a devolução dessa mediação (`/post-purchase/v2/claims/ID/returns`) e liga o código do envio de volta ao caso, na sincronização e também na hora do bipe, quando ele não acha nada. Se der certo, o primeiro bipe já acha a venda.
- O diagnóstico pela venda também consulta as mediações dela.

## v1.24.3 — 2026-12-01

- **Lista do bipe inclui pacotes sem reclamação já recebidos.** Quando o caso já tinha sido aberto (pelo bipe da etiqueta de ida ou pela venda) e marcado como recebido, ele não aparecia na lista ao bipar a etiqueta de volta (ex.: MCS-20261201-T4DQPT, venda 2000019473474248, etiqueta 48608227567). Agora aparece, até a etiqueta ser ligada.
- A etiqueta ligada no bipe aparece na coluna Rastreio e vale na busca da lista.
- Diagnóstico pela venda: `/api/admin/ml/envio/NÚMERO-DA-VENDA?procurar=ETIQUETA` lê vários endereços do ML sobre a venda e o envio de ida e diz em quais aparece o código da etiqueta de volta.

## v1.24.2 — 2026-12-01

- **Busca de entregas não realizadas alcança vendas mais antigas.** A sincronização lia só as últimas 400 vendas e, com o volume da MCS, as de 2 ou 3 semanas atrás ficavam de fora (ex.: venda 2000019473474248, cancelada com o pacote a caminho). Agora busca direto as vendas canceladas e as marcadas "não entregue" dos últimos 45 dias, até 30 consultas de envio por rodada.

## v1.24.1 — 2026-12-01

- **Conta da venda com reembolso do frete do comprador.** Quando o ML devolve ao comprador também o frete que ele pagou ("Cancelamento de pagamento do frete (por conta do comprador)"), ele cancela a tarifa de envio inteira, inclusive a parte do comprador. A Central agora conta esse estorno inteiro e mostra a linha do frete devolvido separada do produto. Ex.: venda 2000019521434538 passa de -17,99 para 0,00, igual ao ML. Vale para os casos antigos também (a conta é calculada na hora).

## v1.24.0 — 2026-12-01

- **Entregas não realizadas entram sozinhas na Central.** A cada sincronização, a Central olha as vendas dos últimos 45 dias marcadas pelo ML como "não entregue" (ou canceladas com o pacote já enviado) e abre o caso de devolução sem reclamação, em "Em trânsito". Cada venda é consultada até ter resposta final, sem repetir.
- **Bipe de etiqueta que o ML não mostra.** A etiqueta colada no pacote que volta nem sempre é um envio que a API do ML devolve (ex.: 48605953439 dá 404). Quando o bipe não acha nada, o painel lista as devoluções que ainda não chegaram e um campo para o número da venda. Clicando no caso (ou digitando a venda), a etiqueta fica ligada à devolução, que vira "Recebida, a conferir". Os próximos bipes da mesma etiqueta acham o caso direto.

## v1.23.5 — 2026-12-01

- **Desfecho "Chat aberto com o Mercado Livre"** nos casos do ML, para quando foi preciso abrir chat com o ML. Fica junto de "Em análise", "Disputa ganha", "Disputa perdida" e "Finalizado (sem disputa)".

## v1.23.4 — 2026-12-01

- **Bipe da etiqueta de devolução mais tolerante.** Se o envio bipado não traz a MCS como remetente nem como destinatária, a Central confere se o pedido do envio é da MCS e, se for, trata como pacote de volta. Antes ele era descartado em silêncio.
- Quando o bipe não acha nada, a mensagem mostra o que o ML respondeu para cada código (ex.: "o ML respondeu 404 ao consultar o envio"), para dar para saber o motivo.
- Diagnóstico para o gerente: `/api/admin/ml/envio/CÓDIGO` mostra o que o ML devolve para o envio bipado, o pedido e o envio de ida.

## v1.23.3 — 2026-12-01

- **Etiqueta de devolução só entra na conta quando é cobrada.** O custo do envio de volta que o ML informa nem sempre é cobrado (ex.: venda 2000019417381108: o ML informa 40,90, mas não cobrou tarifa de devolução e o total é 0,00). Agora esse valor aparece só como previsão ("prevista pelo ML, ainda não cobrada: fora do total"). Na conta entra a etiqueta cobrada no faturamento ("Tarifa de devolução"), a digitada no quadro da devolução ou a prevista na mensagem do mediador.
- O campo "Etiqueta da devolução" dos custos da devolução fica só com o que a equipe digita. Os valores que tinham vindo do ML passam para a previsão.

## v1.23.2 — 2026-12-01

- **Bipe da etiqueta de devolução acha a venda.** O pacote que volta vem com uma etiqueta nova, de um envio de volta para a MCS, com outro número (ex.: bipe 48608227567; o envio de ida da venda 2000019473474248 era 48490674819). Agora a Central reconhece esse envio de volta, acha a venda e o envio de ida e abre o caso (ou o caso que já existe para a venda). O número bipado fica guardado na devolução, e o custo desse envio de volta é lido do ML.

## v1.23.1 — 2026-12-01

- **Pacote que volta por compra cancelada com o envio a caminho também abre caso ao bipar.** O ML marca esse envio como "cancelado" e não como "não entregue", e a v1.23.0 não reconhecia isso (ex.: venda 2000019473474248, "o produto retornou porque a pessoa solicitou o cancelamento"). Agora vale todo envio cancelado que chegou a sair para entrega. Se foi cancelado antes de sair, o pacote não volta e nada é aberto.
- Bipar um pacote cujo pedido já tem caso na Central sem devolução (ex.: pedido de cancelamento, que a Central não acompanha) também acrescenta a devolução ao caso.

## v1.23.0 — 2026-12-01

- **Devoluções de comprador não encontrado no endereço.** Quando a entrega falha, o Mercado Envios devolve o pacote sem abrir reclamação, e a Central não tinha nada para importar. Agora, ao bipar a etiqueta do pacote (ou digitar o número do pedido no campo do bipe), a Central consulta o envio no Mercado Livre e, se ele voltou ao vendedor, abre o caso já em "Recebida, a conferir" e em "Para tratar", com produto, conta da venda e custo. O motivo aparece no caso (comprador ausente, endereço não encontrado, pacote recusado…). Bipar de novo não duplica.
- Esses casos não têm conversa nem contestação no ML. O painel avisa isso no lugar da caixa de mensagens.
- Conferir uma devolução já bipada não volta mais o status para "Em trânsito" ou "Não chegou" quando o ML ainda não marcou a entrega.

## v1.22.5 — 2026-12-01

- **Desfecho dos casos do Mercado Livre com mais duas opções:** "Em análise", para quando ainda não há definição, e "Finalizado (sem disputa)", para quando não foi preciso disputar. Ficam junto de "Disputa ganha" e "Disputa perdida".

## v1.22.4 — 2026-12-01

- **Etiqueta de devolução com o valor real do ML.** O custo do envio da devolução era lido do lado de quem envia o pacote (o comprador, que não paga nada), e a etiqueta saía R$ 0,00. Agora vale o que a MCS paga como destinatária do pacote, que é a "Tarifa de devolução" do ML (ex.: venda 2000016208493965: 40,90; resultado de 43,88 para 2,98, igual ao ML). Se o ML não informa a parte da MCS, a Central usa a previsão do mediador em vez de zero.
- As devoluções já gravadas, inclusive as encerradas, são relidas aos poucos (30 por sincronização) até todas terem o valor certo.

## v1.22.3 — 2026-12-01

- **Resultado da venda nas devoluções: dois ajustes a partir do diagnóstico de 60 vendas no Mercado Pago.**
  - Juros do parcelamento (pagos pelo comprador e repassados) e cupom não contam mais como "tarifa cancelada". Antes, quando o ML estornava os juros, o valor entrava como crédito da MCS (ex.: MCS-20261125-9TZT34, +20,31 a mais).
  - Quando o comprador pagou parte do frete, a cobrança de envio no Mercado Pago inclui esse valor, que volta para o comprador. Agora só a parte da MCS (o frete de ida) entra como "envio cancelado" (ex.: MCS-20261121-MCNTCZ: 8,65 em vez de 26,64).
- Depois do deploy, abrir de novo `/api/admin/ml/estornos` recalcula os valores guardados de todas as devoluções.

## v1.22.2 — 2026-12-01

- **Aba Devoluções independente.** O funcionário das devoluções (perfil Atendimento) entra direto na aba Devoluções e não vê mais a aba Ocorrências, com as mensagens que não são para ele. Ali ele vê todas as devoluções "Para tratar", não só a própria fila.
- **O caso aberto na aba Devoluções mostra só o que importa para a devolução:** conferência, dados da devolução, ações, resultado da venda, nota interna e histórico. Conversa do ML, relato do cliente e dados LGPD ficam na aba Ocorrências, que continua para o gerente, com o link "Ver o caso completo na aba Ocorrências".

## v1.22.1 — 2026-11-30

- **Aba Devoluções no mesmo layout da aba Ocorrências.** A lista fica à esquerda e o caso abre ao lado, com as abas Conferência e Detalhes do caso, sem trocar de tela. Bipar um pacote abre o caso ali mesmo, já na conferência.
- **Mesma divisão "Para tratar" / "Acompanhando no ML"** nas devoluções: o funcionário vê só as bipadas, trazidas para tratar ou em que alguém já mexeu. Os contadores do topo contam só "Para tratar"; a busca acha qualquer devolução.

## v1.22.0 — 2026-11-30

- **"Para tratar" e "Acompanhando no ML".** A maioria das reclamações e devoluções do ML não é tratada na empresa. A lista agora abre em **Para tratar**: ocorrências do site e casos do ML em que alguém da MCS mexeu (bipou o pacote, trouxe para tratar, pegou para a fila, conferiu a devolução, mudou status, escreveu nota ou mensagem). O resto do ML fica em **Acompanhando no ML**, inclusive reclamações com prazo de resposta, até alguém mexer.
- **Bipar o pacote** traz o caso para tratar e, se o ML ainda dizia que a devolução estava a caminho, já marca "Recebida, a conferir" (a sincronização com o ML não volta esse status).
- Botão **"Trazer para tratar"** no caso, com a faixa "Acompanhando no ML".
- Os contadores do topo contam só "Para tratar"; as abas mostram quantos casos em aberto há em cada uma. A busca acha tudo; CSV, Números, relatórios e os avisos de prazo no Telegram continuam contando tudo.

## v1.21.6 — 2026-11-30

- **Telegram: relatório de devoluções 2 vezes ao dia, no lugar de um aviso por devolução.** Às 9h e às 17h (horário de Brasília, `DEVOLUCOES_HORAS`) chega um resumo com as devoluções novas e as que chegaram desde o último relatório, e a lista das que precisam de ação: aguardando liberação, recebidas a conferir e as que não chegaram. Se não há nada, não manda. Os avisos de nova reclamação e de prazo continuam como estavam.

## v1.21.5 — 2026-11-30

- **Campo "Etiqueta da devolução" mais claro** (Custos desta venda). O rótulo diz que é só o frete de volta, não o Total do ML. O valor previsto pela mensagem do mediador aparece como sugestão no campo e numa dica embaixo. Um aviso aparece quando o valor digitado é igual ao Total do ML, à soma do frete de ida com a etiqueta, ou só ao frete de ida (que já estão na Conta da venda). Ex.: venda 187517559705, com 16,88 digitado o resultado ia para −R$ 35,12; o certo é 9,93.
- O resumo do quadro mostra de onde vem o resultado: Total no Mercado Livre, custos da MCS e Resultado da venda para a MCS.
- **Assunto dos casos do ML pelo motivo real.** Antes, todo motivo de código PDD virava "Produto com defeito ou danificado", inclusive o comprador que desistiu da compra. Agora a Central lê o nome e o detalhe do motivo no ML e escolhe o assunto: desistência da compra (novo assunto), defeito, diferente do anunciado, produto errado, não recebido ou atraso. Ex.: pedido 2000019656838876, "chegou em boas condições, mas o comprador não quer mais o produto" vira "Desistência da compra (arrependimento)".
- Os casos já importados são corrigidos sozinhos, até 30 por sincronização, com uma nota no histórico. O quadro do ML mostra o motivo por extenso.

## v1.21.4 — 2026-11-30

- **Correção: a conta da venda lançava "Cancelamento da tarifa de envio" que o ML não fez.** Na devolução, a Central deduzia os cancelamentos pela diferença entre o reembolso e o líquido do pagamento. Essa diferença sempre inclui o frete de ida, mas o ML nem sempre devolve o frete. Ex.: venda 187517559705, o ML cancelou só a tarifa de venda (+R$ 2,28) e cobrou o frete de ida (R$ 6,95) e a etiqueta de devolução (R$ 9,93): total −R$ 16,88. A Central mostrava −R$ 9,93 no ML e −R$ 21,22 para a MCS; agora mostra −R$ 16,88 e −R$ 28,17.
- **Estorno real de cada cobrança, pelo Mercado Pago.** Nas vendas com reembolso, a Central lê o pagamento em `api.mercadopago.com/v1/payments/{id}` (com o mesmo token do ML) e usa o `charges_details`, que mostra quanto foi estornado da tarifa de venda e do envio. Esse dado vale mais que qualquer dedução.
- Sem esse dado, a Central deduz pelo pagamento só o cancelamento da tarifa de venda. O do frete de ida só entra se aparecer no faturamento do ML.
- **Diagnóstico `/api/admin/ml/estornos`** (só gerente): para as últimas 60 vendas com reembolso (`?max=` até 200), mostra em quantas o ML estornou o frete de ida e em quantas não, com as cobranças de cada uma. Também grava o que achou na conta de cada venda.
- O arquivo de dados financeiros brutos passa a trazer o pagamento no Mercado Pago.

## v1.21.3 — 2026-11-30

- **Correção: devoluções apareciam como "Resolvida" no painel antes da conferência.** O Mercado Livre encerra a reclamação quando a devolução começa ou chega, e a Central marcava o caso como resolvido sozinha. Agora, se o caso tem devolução (não cancelada) ainda sem conferência, ele continua no status em que está e ganha uma nota no histórico; a equipe marca como resolvida depois de conferir. Sem devolução, com devolução cancelada ou já conferida, segue como antes.
- **Desfecho nos casos do Mercado Livre:** o campo agora oferece só "Disputa ganha" e "Disputa perdida". Casos de outros canais (site, WhatsApp etc.) continuam com a lista de antes. Um desfecho antigo já gravado num caso do ML continua aparecendo nele.
- Ao iniciar, a Central reabre (Em análise) os casos que a versão anterior resolveu sozinha assim e cuja devolução ainda não foi conferida. Casos resolvidos por alguém da equipe não mudam.

## v1.21.2 — 2026-11-27

- **Correção: casos já resolvidos continuavam com o número do envio no lugar do pedido** (ex.: MCS-20261125-JVB4FW, pedido 48532558877). A sincronização com o ML só revisita os casos em aberto, então a correção da v1.21.1 não chegava neles. Agora, a cada sincronização, a Central repara até 10 casos antigos assim, de qualquer status: os que guardaram que a reclamação era do envio e os importados antes disso com número de 11 dígitos (cara de envio). O status do caso não muda; fica uma nota no histórico.

## v1.21.1 — 2026-11-27

- **Correção: reclamações de "produto não recebido" vinham com o número do envio no lugar do pedido.** Nesses casos o Mercado Livre aponta a reclamação para o envio (shipment). Agora a Central lê o envio, pega o número do pedido e com ele acha o comprador, o produto, a conta da venda e o pedido no Tiny (tenta também pelo carrinho/pack do ML).
- Os casos já importados assim (ex.: pedido 48461260905) são corrigidos sozinhos na próxima sincronização com o ML, com uma nota no histórico.

## v1.21.0 — 2026-11-26

- **Caso com devolução em duas abas.** A aba **Conferência** tem só o que o funcionário usa ao abrir o pacote, nesta ordem: produto do pedido com a escolha dos itens que voltaram (itens do Tiny), pedido no Tiny, conferência por unidade, resumo/motivo/observações e **Custos desta venda** (etiqueta da devolução, custo do produto perdido, outros custos, recuperado com o ML, com o custo da devolução e o resultado da venda logo abaixo). O perfil Atendimento não vê os custos. A aba **Detalhes do caso** tem o resto: status, fila e desfecho, reclamação e conversa do ML, situação da devolução e contestação, Conta da venda, descrição, notas, histórico e LGPD. Casos sem devolução seguem como antes.

## v1.20.2 — 2026-11-26

- **Correção: "Salvar itens da devolução" não gravava quando todos os itens estavam marcados.** O item escolhido ainda sem conferência agora fica gravado como "faz parte da devolução, a conferir", e as caixas continuam marcadas depois de salvar, com o aviso "Itens da devolução salvos".
- Escolher os itens não mexe mais no "Produto perdido": ele só é calculado depois de conferir alguma unidade.

## v1.20.1 — 2026-11-26

- **Escolher o item da devolução no quadro do produto.** Nos casos com devolução, a lista "No Tiny" do quadro Produto do pedido ganha uma caixa em cada unidade: marque o que voltou e clique em "Salvar itens da devolução". A conferência passa a mostrar só esses itens para dizer se voltaram em bom estado, com defeito ou não voltaram; os outros ficam como "fora da devolução" e não entram no produto perdido.
- Correção: salvar a conferência sem mudar o resumo não grava mais "Conferência removida" no histórico.

## v1.20.0 — 2026-11-26

- **O pedido como está no Tiny.** Nos casos do Mercado Livre, o quadro Produto do pedido mostra também os itens do pedido no Tiny, e abre os kits nas unidades (ex.: a venda de uma lanterna no ML que no Tiny é o par, lado esquerdo e lado direito). O gerente vê o custo de cada unidade; o perfil Atendimento não.
- **Conferência da devolução por unidade.** Cada unidade ganha a própria marcação: voltou em bom estado, voltou com defeito, não voltou ou não fazia parte da devolução. Dá para registrar a devolução de só um item da venda. A mudança fica no histórico.
- **Produto perdido calculado pelas unidades.** O custo do Tiny das unidades com defeito ou que não voltaram entra sozinho em "Produto perdido" e, por ele, na Conta da venda. O valor digitado à mão continua valendo mais.
- Migração: colunas `devolucoes.itens_json` e `perda_origem` (perda já lançada fica como digitada). Os pedidos com devolução em aberto são relidos no Tiny para trazer os componentes dos kits.
- Correção: salvar a conferência sem mexer no motivo real não grava mais "Motivo real removido".

## v1.19.0 — 2026-11-26

- **Tela do caso reorganizada.** Nova ordem: cabeçalho (protocolo, status, canal, pedido, assunto, comprador e data), **produto do pedido e pedido no Tiny**, depois as **ações juntas num quadro** (status, fila e desfecho), a reclamação do ML com a conversa logo abaixo, a devolução, e a **Conta da venda recolhida** (o resumo já mostra o resultado para a MCS; clique para abrir). Descrição, fotos, pesquisa, nota interna, resposta, histórico e LGPD ficam no fim.
- **Motivo do ML em português** (ex.: `repentant_buyer` vira "Arrependimento do comprador"). Códigos desconhecidos aparecem sem os sublinhados.
- Só tela. Sem migração.

## v1.18.1 — 2026-11-25

- **O bipe só abre o caso.** Saem os botões de conferência rápida da v1.18.0: bipou, o caso abre direto no quadro da devolução (destacado em laranja) e a conferência continua no formulário de sempre. Nada é gravado por bipar.

## v1.18.0 — 2026-11-25

- **Leitor de código de barras nas devoluções.** A aba Devoluções ganha o campo **Bipar pacote**, já com o cursor nele ao abrir a aba. É só apontar o leitor USB para a etiqueta do Mercado Livre: o leitor digita o código e dá Enter, e a Central abre o caso direto na devolução, com bip de confirmação. Aceita o código de barras (número do envio da devolução), o QR da etiqueta (inclusive com o teclado em outro layout), o rastreio, o número da devolução, da reclamação, do pedido ou o protocolo. A busca é exata, para não abrir um caso parecido. Código desconhecido: bip grave e aviso em vermelho, com o código selecionado para bipar de novo. Mais de um caso com o mesmo código: lista para escolher.
- Funciona para os dois perfis. Nova rota `GET /api/admin/bipar?codigo=…`. Sem migração. Teste: `test/bipar.test.ts`.

## v1.17.0 — 2026-11-25

- **Perfil Atendimento sem custos e valores.** Pensado para o funcionário que cuida das devoluções: ele continua vendo e tratando os casos da fila (status, respostas, mensagens do ML, conferência do produto que voltou, motivo real, contestação e desfecho), mas não vê nem lança nada da conta da MCS. Some para ele: o custo do desfecho, o quadro "Custos da devolução" (frete, produto perdido, outros custos, reembolso e recuperado), a coluna de custo na aba Devoluções e os valores em reais no histórico interno. Conta da venda, aba Números, CSV e dados financeiros brutos do ML já eram fechados (v1.11.0).
- A regra vale no servidor, não só na tela: as respostas da API chegam sem esses campos, e tentar lançar custo, mexer na conta da venda, buscar custo no Tiny ou baixar o CSV com esse perfil dá erro 403. Quando ele troca o desfecho, o custo lançado pelo gerente fica como está.
- O valor do pedido e o preço dos produtos continuam visíveis (o cliente sabe quanto pagou).
- **Busca pelo código da etiqueta da devolução.** A busca de Ocorrências e da aba Devoluções passa a achar o caso também pelos códigos do Mercado Livre que vêm no pacote: número do envio da devolução, número da devolução, número da reclamação e número do envio de ida (além do rastreio, que já era aceito).
- Sem migração. Teste: `test/sem-custos.test.ts`.

## v1.16.0 — 2026-11-25

- **E-mail de atendimento resolvido.** Quando a equipe marca uma ocorrência do formulário como **Resolvida**, o cliente recebe na hora um e-mail ("seu atendimento foi resolvido") no mesmo padrão do de confirmação: protocolo, a solução (o desfecho registrado, menos "Sem ação (improcedente)") e o botão "Acompanhar atendimento", com o aviso de que pode responder por lá para reabrir. Se a pesquisa de satisfação estiver ligada, o e-mail avisa que ela chega em seguida.
- Não reenvia quando o caso é reaberto e resolvido de novo sem novidade: só manda outra vez se, depois do último aviso, o cliente escreveu ou a equipe respondeu. Reclamações do Mercado Livre não recebem. O envio fica no histórico interno.
- Nova variável opcional `AVISO_RESOLVIDA` (padrão ligado; `false` desliga). Migração automática: coluna `aviso_resolvida_em`. Teste: `test/resolvida.test.ts`.

## v1.15.0 — 2026-11-25

- **Telefone obrigatório no formulário.** Quem abre uma ocorrência pelo site agora precisa informar o WhatsApp ou telefone com DDD (e o e-mail, que já era obrigatório), para a equipe conseguir entrar em contato. Aceita celular e fixo, com ou sem +55, em qualquer formato (`(11) 98765-4321`, `11987654321`, `+55 11 98765-4321`). Sem DDD, número curto ou celular sem o 9 aparece a mensagem "Informe o telefone com DDD. Ex.: (11) 98765-4321". A regra é conferida no navegador e no servidor. Reclamações importadas do Mercado Livre não mudam.
- **CNPJ na política de privacidade.** A página `/privacidade.html` passa a mostrar o CNPJ da MCS Brasil (39.501.387/0001-03) sem precisar de variável. `PRIVACY_CNPJ` com outro valor continua trocando; deixada vazia, não apaga mais o CNPJ.
- Sem migração. Testes: `test/telefone.test.ts`, `test/privacidade.test.ts`.

## v1.14.1 — 2026-11-19

- **Saúde do produto pela data da reclamação.** `GET /saude-produtos` passa a filtrar o período pela data em que o cliente abriu a reclamação no Mercado Livre (`date_created`), não pela data em que a Central a importou. A importação do histórico em 12/10/2026 punha meses de reclamações em outubro. Cada linha traz `abertaEm`. Ocorrência do formulário segue pela data de criação.

## v1.14.0 — 2026-11-15

- **Saúde do produto.** Nova leitura `GET /api/admin/saude-produtos?desde=AAAA-MM-DD&ate=AAAA-MM-DD` (gerente ou chave do Gerente IA): uma linha por reclamação do período com o produto (anúncio MLB, SKU e título), o tipo, o motivo informado pelo Mercado Livre, a conferência da devolução feita pela equipe e o custo para a MCS. Não leva nome, e-mail, telefone, pedido nem texto do cliente. O **mcs-gerente** (v1.7) junta isso com as perguntas do ML (mcs-bot) e a nota do anúncio (ml-analytics) num relatório mensal por produto, para cobrar o fornecedor e corrigir o anúncio antes de a nota cair.
- Sem migração. Teste: `test/saude.test.ts`.

## v1.13.0 — 2026-11-15

- **Custo do produto igual ao das promoções e do Gerente IA.** Com `ANALYTICS_BASE_URL` e `ANALYTICS_API_KEY` (o `SERVICE_API_KEY` do ml-analytics), a conta da venda pega o custo unitário de cada SKU na ficha de lucro do ml-analytics (`GET /api/custos/fichas?skus=…`, guardada 30 minutos). SKU sem custo na ficha, ou analytics fora do ar, segue pelo Tiny como antes (kit soma os componentes, variação usa o pai). No painel, o item que veio da ficha aparece com "(ficha de lucro do analytics)". Valor digitado pela equipe continua valendo mais que os dois.
- Sem as duas variáveis, nada muda. Sem migração. Teste: `test/custo-ficha.test.ts`.

## v1.12.0 — 2026-11-09

- **Leitura completa para o Gerente IA.** A chave `mcsia_` passa a ler o que antes era só do gerente humano: status da conexão e do faturamento do Mercado Livre (`GET /ml/status`, `GET /ml/faturamento`), equipe (`GET /usuarios`), lista de backups (`GET /backups`), registro de atividades (`GET /registro`) e os lançamentos brutos do ML de uma ocorrência (`GET /ocorrencias/{protocolo}/ml/financeiro-bruto`). Só leitura: conectar/sincronizar o ML, criar backup, baixar arquivo, criar usuário e as chaves continuam fechados para a chave, e o perfil Atendimento continua sem essas telas. Serve ao serviço **mcs-gerente** (v1.5), que cruza isso com os outros sistemas.
- Sem migração. Teste: `test/gerente-ia-leitura.test.ts`.

## v1.11.0 — 2026-11-09

- **Tela enxuta para o perfil Atendimento.** Quem é da equipe abre o painel direto em **Minha fila**: só os casos que o gerente enviou ou que a pessoa pegou. Qualquer outro caso aparece pela busca por protocolo, pedido, comprador, e-mail ou **rastreio** da devolução, e pode ser aberto e tratado normalmente. A regra vale também na aba Devoluções e é aplicada no servidor (não é só esconder na tela).
- Para o Atendimento saem da tela os filtros de canal, origem, fila e pendência ML, a exportação em CSV, a aba Números e a conta da venda.
- **Gerente envia o caso para a fila de alguém**: no detalhe, o seletor passa a se chamar "Enviar para a fila de"; na lista, "Fila: Fulano" e o filtro "Fila de…". O atalho "Assumir" vira "Pegar para minha fila".
- A busca da lista de ocorrências passa a achar também pelo rastreio da devolução (para todos os perfis).

## v1.10.6 — 2026-11-04

- **Conta da venda sem dados agora explica o motivo.** Se a leitura do pedido no Mercado Livre falhar, o erro fica gravado e aparece na conta; e há o botão **"Atualizar do Mercado Livre"** para ler de novo na hora. Sem erro e ainda sem valores, a conta avisa que o ML ainda não foi lido.
- A rotina não para mais no meio: cada etapa (prazos, Tiny, contas, faturamento…) roda isolada, e a falha de uma não impede a conta da venda de ser atualizada. Ocorrências com reclamação do ML entram na rotina da conta mesmo que tenham outra origem.
- **Faturamento: descontado do pagamento ou cobrado à parte.** Cada lançamento passa a guardar se o ML já tirou o valor do pagamento da venda (`debited_from_operation`) ou se cobrou à parte. Envio cobrado à parte entra nos Envios da conta ("Envio cobrado à parte (faturamento)"); o que já saiu do pagamento não conta duas vezes. Os lançamentos também são achados pelo envio (ida e devolução) quando a linha do ML não traz o pedido. O faturamento é baixado de novo uma vez para gravar essa informação.
- O arquivo de dados brutos do ML passa a trazer os lançamentos do faturamento já guardados para o pedido e a conta como está calculada.

## v1.10.5 — 2026-11-04

- **Cancelamentos pelo pagamento do ML.** No reembolso total, o ML só tira da MCS o líquido que ela recebeu (`net_received_amount` do pagamento); a diferença entre o reembolso e o líquido são as tarifas que o ML cancelou. A conta usa esse dado real: quando a diferença é exatamente tarifa de venda + envio, mostra as duas linhas; senão, mostra "Tarifas canceladas pelo ML" numa linha só. O faturamento continua valendo quando traz os lançamentos. Caso MCS-20261026-7HCSAD: Cancelamentos −R$ 28,45, Total R$ 0,00, igual ao ML.
- Sai a consulta ao pagamento v1 (o ML responde 404 para essa API).
- O painel não fica mais com a versão antiga no navegador depois do deploy (HTML, JS e CSS sempre conferem se há versão nova).

## v1.10.4 — 2026-11-04

- **Conta da venda igual ao "Recebimento" do Mercado Livre, só com dados reais.** Sai qualquer regra sobre o que o ML devolve ou não: a conta mostra, na mesma ordem do ML, preço do produto, tarifa de venda, envios e **Cancelamentos** (produto devolvido ao comprador, cancelamento da tarifa de venda e cancelamento da tarifa de envio), e o Total no ML. Cada cancelamento só aparece quando o ML informa: pelo pagamento (API v1, `charges_details` com o valor estornado de cada cobrança) ou pelo faturamento.
- Embaixo, a parte da MCS: outros créditos (coberturas), outros custos da devolução e custo do produto, até o Resultado para a MCS.
- Mostra quando o ML cancelou a venda. O arquivo de dados brutos do ML passa a trazer também o pagamento v1.
- CSV: a coluna de tarifa pendente vira "Cancelamentos ML (R$)".

## v1.10.3 — 2026-11-04

- Correção: o estorno da tarifa de venda não era reconhecido quando o ML lança o cancelamento como bonificação (`BONUS`) ou com descrição "Cancelamento de tarifa…". Esses lançamentos agora entram como crédito, e o cancelamento do frete de ida não é contado duas vezes na venda desfeita. Caso MCS-20261026-7HCSAD: a conta passa a dar R$ 0,00, como no ML.
- Os lançamentos já guardados são reclassificados uma vez ao subir a versão, e o faturamento dos dois últimos períodos é baixado de novo na próxima rotina.

## v1.10.2 — 2026-11-04

- **Tarifa de venda na devolução: a Central confere se o ML devolveu.** Na venda desfeita, o ML tem de devolver a tarifa de venda. A Central procura o estorno no faturamento do ML (crédito de tarifa de venda/comissão do pedido) e mostra a situação: devolvida, devolvida em parte ou ainda não devolvida, com o valor que falta. Enquanto falta, a tarifa continua como perda no resultado e aparece um aviso no quadro; quando o estorno chega, a conta se ajusta sozinha.
- CSV: coluna "Tarifa não devolvida pelo ML (R$)".
- **Conta da venda com todos os custos, inclusive os da devolução.** O que é lançado no quadro da devolução passa a entrar na conta: o frete da devolução vira a etiqueta de devolução (quando o faturamento ainda não confirmou), "Produto perdido ou danificado" vira o custo do produto, "Outros custos" entra como custo e o "Recuperado com o ML" entra como crédito (sem somar duas vezes com os créditos do faturamento). O quadro da devolução deixa de ter um "custo total" separado.

## v1.10.1 — 2026-11-04

- **Conta da venda em devolução bate com o "Recebimento devolvido" do ML.** Quando a venda é desfeita (há devolução, ou o dinheiro voltou todo ao comprador), o preço do produto não conta mais como ganho e o frete de ida sai da conta, porque o ML cancela os dois. Fica a tarifa de venda, a etiqueta de devolução (quando houver) e o custo do produto, se for o caso. Exemplo: MCS-20261026-7HCSAD passa de −R$ 12,11 para −R$ 4,66, como no ML.
- **Custo do produto só entra no resultado quando é prejuízo de verdade**: o comprador ficou com o produto, a devolução não chegou ou o produto voltou com problema na conferência. Se voltou em bom estado, ou ainda está voltando, o custo aparece riscado e não entra. Valor digitado pela equipe sempre entra.
- O campo "Custo do produto" da conta mostra o valor que está valendo (inclusive o do Tiny), e o campo "Produto perdido ou danificado" da devolução mostra o custo do Tiny como referência.
- Os números da aba Números (custo por mês, produto e motivo) seguem a mesma regra.

## v1.10.0 — 2026-11-03

- **Custo do produto pelo Tiny na conta da venda.** Nas ocorrências do Mercado Livre, o custo do produto deixa de depender de digitação: a Central busca o pedido no Tiny, lê o custo do cadastro de cada item e multiplica pela quantidade, como a coluna "Custo produtos" do relatório de custos do e-commerce do Tiny. Kit soma os componentes e variação sem custo usa o do produto pai.
- Usa o preço de custo do cadastro; com `TINY_CUSTO=medio`, usa o custo médio. Se um estiver zerado, usa o outro.
- O que a equipe já digitou continua valendo (e vale mais que o Tiny). Apagar o campo volta ao custo do Tiny. O quadro mostra a origem do custo, o custo de cada item e avisa quando um produto está sem custo no cadastro; o botão **Buscar custo no Tiny** lê de novo na hora.
- As ocorrências antigas são completadas aos poucos pela rotina (5 a cada 10 minutos).

## v1.9.2 — 2026-11-03

- **Pedidos de cancelamento do Mercado Livre não entram mais na Central.** Reclamações do tipo cancelamento da compra (`cancel_purchase` e `cancel_sale`) são ignoradas na sincronização: não viram ocorrência, não avisam no Telegram e não geram alerta de prazo.
- As que já tinham sido importadas e ainda estavam abertas saem da fila sozinhas na próxima sincronização: ficam como **Resolvida**, sem prazo, com uma nota no histórico. Nada é apagado.

## v1.9.1 — 2026-11-01

- Correção: a baixa do faturamento do ML estourava o limite da API ("Rate limit exceeded: 5 requests per minute"). Agora pede uma página a cada 13 segundos e, se o ML pedir calma, espera um minuto e retoma de onde parou (até 3 vezes por página).
- O botão **Baixar faturamento agora** passa a rodar em segundo plano: a tela responde na hora e o contador vai subindo; a baixa completa pode levar vários minutos.
- O progresso parcial conta como "última baixa", mesmo quando a rodada não termina.

## v1.9.0 — 2026-11-01

Conta da venda: o que cada reclamação do Mercado Livre custou, com pendência com o ML e reputação.

- **Quadro "Conta da venda"** em toda ocorrência do Mercado Livre, no formato do "Recebimento" do próprio ML: preço do produto, tarifa de venda, frete de ida pago pela MCS, etiqueta de devolução, reembolso ao comprador, créditos do ML e custo do produto perdido, com **Total no Mercado Livre** e **Resultado para a MCS**. Mostra também a situação do pagamento (retido, liberado, data prevista) e o líquido na conta.
- De onde vem cada número: preço, tarifa e reembolso do pedido e do pagamento; frete de ida de `/shipments/{id}/costs`; etiqueta de devolução **prevista** pela mensagem do mediador ("o custo da etiqueta de devolução será de R$ …") e **confirmada** quando o lançamento aparece no faturamento; créditos (estornos, coberturas) do faturamento. O custo do produto é digitado pela equipe. Os campos de desfecho (v1.6) e de custos da devolução (v1.8) continuam separados, sem mudança.
- **Faturamento do ML guardado na Central**: uma vez por dia a Central baixa os lançamentos do período aberto e do último fechado (páginas de 1000, limite por rodada em `FATURAMENTO_PAGINAS`) e os guarda por pedido. Na aba Equipe, o card do Mercado Livre mostra quantos lançamentos há e permite baixar agora.
- **Pendência com o Mercado Livre**: sem pendência, aguardando retorno, ML creditou ou ML negou, com observação e data. Filtro "Pendência ML" na lista, selo "ML?" nas que aguardam, cartão "Aguardando retorno do ML" acima da lista e aviso no resumo diário (com as paradas há mais de 7 dias).
- **Reputação afetada**: lida da mensagem do mediador e editável pela equipe (o que a equipe marcar vence).
- **CSV** com as colunas da conta (preço, tarifa, frete de ida, etiqueta, reembolso, créditos, custo do produto, total ML, resultado MCS, pendência e reputação), além do status e do custo da devolução.
- **Números**: bloco "Conta das reclamações do Mercado Livre" com custo total para a MCS, vendido, reembolsado, envios, créditos, reputação afetada e pendências, e gráficos de custo por mês, por produto e por assunto.
- A conta é montada na importação da reclamação e atualizada a cada mudança; as com dinheiro ainda retido são reconsultadas sozinhas (10 por rodada de 10 min).
- Gerente IA: lê a conta no detalhe (`conta`) e filtra por pendência; não edita.
- Testes novos para a leitura do pedido, dos envios, da mensagem do mediador e do faturamento, e para o quadro completo (com a estrutura real das respostas do ML).
- Nova variável (opcional): `FATURAMENTO_PAGINAS`.

## v1.8.2 — 2026-11-01

Correções no diagnóstico financeiro e na leitura da devolução.

- O diagnóstico agora consulta também o **envio de volta** da devolução (o ML o entrega em `shipments[].shipment_id`), com seu custo: é onde fica a etiqueta de devolução cobrada do vendedor.
- Faturamento pelo caminho certo: lista os últimos períodos mensais e traz os lançamentos de cada um filtrados pelo pedido (o caminho anterior dava 404).
- Devolução com status `label_generated` (etiqueta emitida, comprador ainda vai postar) passa a ser tratada como **Liberada, aguardando envio**, mesmo que a ação de liberar ainda apareça na reclamação.
- Datas de envio e recebimento da devolução também são lidas quando o ML manda o histórico como objeto (`date_shipped`, `date_delivered`), e não só como lista.

## v1.8.1 — 2026-10-31

Diagnóstico para a "conta da venda" do Mercado Livre.

- No detalhe de uma ocorrência do Mercado Livre, o gerente ganha o link **Baixar dados financeiros brutos do ML**. Ele baixa um JSON com tudo que a API entrega sobre o dinheiro daquele pedido, sem tratamento: pedido (preço, tarifa de venda, pagamentos), lançamentos de faturamento, reclamação, devolução, envios e seus custos. Consulta que falhar aparece com o erro, sem derrubar o resto.
- Serve só para confirmar os campos reais antes da v1.9.0, que vai montar o quadro "Recebimento devolvido" (preço do produto, tarifa de venda, envios, cancelamentos e total) dentro da Central. Nada muda para a equipe.
- Cada download fica no Registro de atividades.

## v1.8.0 — 2026-10-28

Devoluções do Mercado Livre: acompanhar, conferir, lançar custos e contestar.

- **Importação automática**: reclamações do Mercado Livre que têm devolução ganham um registro de devolução (a cada ciclo de sincronização). Vem do ML: situação, tipo (total ou parcial), rastreio, previsão de chegada, datas de envio e recebimento e a situação do dinheiro. O frete da devolução vem de `/shipments/{id}/costs`.
- **Status da devolução**: Aguardando liberação, Liberada, Em trânsito, Não chegou, Recebida (a conferir), Conferida, Em contestação, Encerrada e Cancelada. Cada mudança entra no histórico da ocorrência.
- **Liberação**: a documentação pública do ML não traz endpoint para o vendedor liberar a devolução. A Central avisa quando a ação está pendente e leva direto ao pedido no Mercado Livre ("Liberar no Mercado Livre"); o status muda sozinho quando o ML confirmar.
- **Conferência**: a equipe registra como o produto voltou (bom estado, danificado, incompleto, diferente, caixa sem produto, outro), o motivo real da devolução e observações.
- **Custos por devolução**: frete (do ML, ou digitado), produto perdido ou danificado, outros custos e valor recuperado na contestação. Custo total = frete + produto perdido + outros − recuperado. O valor reembolsado ao comprador é só informativo (estimado pelo valor dos produtos nas devoluções totais) e não entra no custo.
- **Contestação dentro da Central**: quando o ML libera a ação, a equipe escolhe o motivo, escreve a mensagem e anexa até 5 fotos (JPG, PNG ou WebP). Vai direto ao Mercado Livre e fica no histórico; depois se registra se foi ganha ou perdida. Só uma contestação por devolução.
- **Aba Devoluções**: fila com as que pedem ação primeiro (aguardando liberação, recebidas a conferir, não chegaram), busca por protocolo, pedido, comprador ou rastreio, e filtro por status. A lista de ocorrências ganhou o selo "DEV".
- **Avisos**: Telegram para devolução nova, aguardando liberação, recebida (conferir) e que não chegou. O resumo diário inclui devoluções a liberar e a conferir. O prazo de liberação entra nos alertas de prazo que já existiam.
- **Gerente IA**: lê devoluções (`GET /devolucoes` e o campo `devolucao` do detalhe). Conferir, lançar custos, atualizar e contestar são só para pessoas.
- Arrumação: o acesso à API do ML (erros, tokens, renovação, `ml()`) foi para `src/ml-api.ts`; `src/ml.ts` continua com as reclamações.
- Testes novos para a leitura das respostas do ML, o cálculo de status, a importação, a conferência, os custos e a contestação (com o Mercado Livre simulado).
- Fica para a v1.9.0: painel de números das devoluções (motivos, custo por mês e por produto, taxa de contestação ganha, tempo médio) e cadastro manual de devoluções de Shopee, TikTok Shop e loja própria.
- Atenção: as respostas de devolução e de custo do ML vêm de documentação que varia entre países. Depois do deploy, confira uma devolução real (use "Atualizar do Mercado Livre") e, se algum campo vier vazio, me envie o registro para ajustar.

## v1.7.0 — 2026-10-26

Produto e foto pelo Tiny e responsável pela ocorrência.

- **Produto e foto pelo Tiny**: ocorrências do formulário cujo pedido foi encontrado no Tiny passam a mostrar os produtos (foto, nome, SKU, variação, quantidade e preço) no detalhe e a miniatura na lista, como as reclamações do Mercado Livre. A foto vem do cadastro do produto no Tiny (anexo ou imagem externa; a variação sem foto usa a do produto pai) e fica guardada em `/data/produtos`. A busca acontece logo depois do registro, sem atrasar o cliente; se o Tiny falhar, ou para ocorrências anteriores a esta versão, a rotina completa aos poucos (3 a cada 10 min). Precisa de `TINY_TOKEN`.
- **Responsável pela ocorrência**: no detalhe, escolha quem cuida (ou clique em **Assumir**); a lista mostra "Com Fulano" e ganhou o filtro **Minhas / Sem responsável / por pessoa**, que também vale para o CSV (nova coluna "Responsável"). Quem responde o cliente (e-mail ou Mercado Livre) primeiro vira responsável se ninguém tinha assumido. Quem recebe uma ocorrência atribuída por outra pessoa ganha um e-mail, se ligou os avisos em Minha conta. O Gerente IA também pode atribuir (`PATCH /ocorrencias/{protocolo}/responsavel`).
- Testes novos para o Tiny (com respostas simuladas) e para o responsável.

## v1.6.0 — 2026-10-26

Conversa com o cliente pela consulta, desfecho e custo, pesquisa de satisfação e exportação em CSV.

- **Cliente responde pela página de consulta**: depois de informar protocolo e e-mail, o cliente escreve uma mensagem e anexa até 5 fotos por vez (até 15 por atendimento). A mensagem aparece no histórico do painel com o selo "Cliente escreveu" e as fotos entram junto com as do registro. Se o atendimento estava "Aguardando cliente" ou "Resolvido", volta para **Em análise**. Aviso no Telegram e por e-mail para a equipe.
- **Desfecho e custo da resolução**: no detalhe da ocorrência, escolha como foi resolvida (reembolso total ou parcial, reenvio, troca, devolução, cupom, orientação, sem ação) e quanto custou. Ocorrência resolvida sem desfecho mostra um lembrete. O Gerente IA também pode registrar (`PATCH /ocorrencias/{protocolo}/desfecho`).
- **Pesquisa de satisfação**: o cliente do formulário recebe um e-mail com notas de 1 a 5 algumas horas depois de a ocorrência ser resolvida (`PESQUISA_HORAS`, padrão 2; `PESQUISA_SATISFACAO=false` desliga). Um clique já registra a nota, e ele pode deixar um comentário. Nota 1 ou 2 avisa no Telegram e por e-mail. A avaliação aparece no detalhe da ocorrência. Só uma pesquisa por ocorrência; ocorrências resolvidas antes desta versão não recebem.
- **Aba Números**: novos indicadores de tempo até resolver, custo das resolvidas e satisfação média, e gráficos de desfecho (com custo por tipo) e de notas da pesquisa.
- **Exportar CSV**: botão ao lado dos filtros baixa a lista inteira com os filtros aplicados, pronta para o Excel (acentos, separador ";" e valores com vírgula). Só para pessoas da equipe, e cada exportação fica no Registro de atividades.
- Correção: no gráfico "Ocorrências por semana", o que chegava numa segunda-feira caía na semana anterior.
- O tempo de resolução passa a usar a data em que a ocorrência foi marcada como resolvida (antes usava a última atualização).
- LGPD: anonimizar também apaga as mensagens escritas pelo cliente e o comentário da pesquisa; "Baixar dados do titular" inclui a pesquisa.
- **Testes automáticos** (`npm test`, com Vitest): fluxo da mensagem do cliente, desfecho, CSV e pesquisa. Rodam em cada pull request e antes de publicar a imagem.
- Arrumação: versão corrigida no README e no arquivo `VERSION` (estavam em 1.0.5 e 1.5.0). O servidor foi dividido em `src/app.ts` (rotas) e `src/server.ts` (inicialização), para os testes subirem o app sem as rotinas.
- Novas variáveis (opcionais): `PESQUISA_SATISFACAO`, `PESQUISA_HORAS`.

## v1.5.2 — 2026-10-13

- Correção: **enviar resposta ao comprador no Mercado Livre** falhava com "Request method 'POST' is not supported". O envio agora usa o endereço correto da API (`/actions/send-message`).

## v1.5.1 — 2026-10-13

- Excluir e anonimizar ocorrência agora pedem para **digitar a palavra** `EXCLUIR` ou `ANONIMIZAR` (antes era o protocolo inteiro). Digitar o protocolo continua funcionando.

## v1.5.0 — 2026-10-13

Foto e dados do produto nas reclamações do Mercado Livre.

- Cada reclamação do Mercado Livre mostra o **produto comprado**: foto (da variação, se houver), título, SKU, variação, quantidade, preço e link do anúncio. A foto é baixada uma vez e guardada em `/data/produtos`, então continua aparecendo mesmo se o anúncio mudar.
- **Miniatura** do produto ao lado de cada reclamação na lista, para reconhecer de relance.
- Reclamações já importadas antes desta versão ganham o produto na próxima sincronização (a cada 3 min).
- O Gerente IA recebe a lista `produtos` no detalhe da ocorrência (título, SKU, quantidade, variação, link).
- Inclui o link da política de privacidade em todas as páginas (v1.4.1).
- Correção: um "null" solto podia aparecer no detalhe da ocorrência.
- Pedidos de Shopee, TikTok Shop e loja própria ainda não têm foto: dependem da integração com o Tiny (`TINY_TOKEN`), prevista para uma próxima versão.

## v1.4.1 — 2026-10-13

- **Link da política de privacidade** agora aparece em todas as páginas: no rodapé da página principal, da consulta de protocolo e do painel, além do texto ao lado da caixa de consentimento (que passou a aparecer sempre, sem depender de variável).

## v1.4.0 — 2026-10-12

Privacidade (LGPD), registro de acessos e aviso por e-mail à equipe.

- **Política de privacidade** em `/privacidade.html`, preenchida com os dados da empresa (`PRIVACY_CONTROLADOR`, `PRIVACY_CNPJ`, `PRIVACY_CONTATO`). O link já aparece no formulário (se `PRIVACY_URL` ficar vazio, usa essa página). É um modelo: peça uma revisão jurídica antes de divulgar.
- **Direitos do titular no painel** (dentro de cada ocorrência, "Dados pessoais (LGPD)"): *Baixar dados do titular* (JSON, qualquer pessoa da equipe), *Anonimizar* (remove nome, e-mail, telefone, relato, fotos e mensagens, mantém a ocorrência para as estatísticas) e *Excluir tudo* (gerente; pede para digitar o protocolo). Reclamação do Mercado Livre apagada ou anonimizada não é importada de novo.
- **Retenção automática (opcional)**: com `RETENCAO_MESES` maior que 0, ocorrências resolvidas há mais tempo que isso são anonimizadas sozinhas. A política publicada muda o texto conforme esse valor.
- **Registro de atividades** (Equipe, só gerente): logins e falhas com IP, trocas e pedidos de senha, usuários e chaves criados, dados baixados, anonimizações e exclusões. **Aviso no Telegram** para acesso de um IP novo e para 5 senhas erradas em 15 min na mesma conta.
- **Aviso por e-mail à equipe**: cada pessoa liga em *Minha conta* e recebe e-mail de ocorrência nova, reclamação nova do Mercado Livre e prazo acabando.
- Ocorrência anonimizada não aceita resposta ao cliente nem mensagem no Mercado Livre.

## v1.3.0 — 2026-10-12

Recuperação de senha, modelos de resposta, alertas, números, backup e QR codes.

- **Esqueci minha senha**: link na tela de login. A Central envia por e-mail (Resend) um link que vale 1 hora e só funciona uma vez; ao trocar a senha, todos os logins antigos daquela conta caem. A resposta é a mesma exista o e-mail ou não (não revela quem tem acesso). Limites: 5 pedidos por IP e 3 e-mails por conta a cada hora.
- **Modelos de resposta**: textos prontos com `{nome}`, `{protocolo}` e `{pedido}` preenchidos sozinhos. Aparecem num seletor acima do campo de resposta (e-mail e Mercado Livre). O gerente cria, edita e exclui em Equipe; o Gerente IA lê pela API (`GET /modelos?protocolo=`). Vêm 4 modelos iniciais.
- **Alerta de prazo no Telegram**: reclamação do Mercado Livre sem resolução avisa quando faltam ~24 h e de novo quando faltam ~6 h.
- **Resumo diário no Telegram** (8 h, horário de Brasília; `RESUMO_HORA`): abertas por status, chegadas nas últimas 24 h, prazos vencendo/vencidos e paradas há mais de 2 dias. Não envia se não houver nada em aberto.
- **Aba Números**: em aberto, recebidas, resolvidas, tempo até a 1ª resposta, gráfico por semana, por canal, por assunto e por origem (7, 30, 90 dias ou 1 ano).
- **Backup automático**: cópia diária do banco em `/data/backups` (guarda as últimas 14; `BACKUP_MANTER`). Em Equipe o gerente baixa o banco e, à parte, todas as fotos (.tar.gz), ou cria um backup na hora.
- **QR code por canal** em Equipe (PNG e SVG): Geral, Mercado Livre, Shopee, TikTok Shop e Loja própria.
- Nova dependência: `qrcode`. Novas variáveis (opcionais): `RESUMO_HORA`, `BACKUP_MANTER`, `TZ_LOCAL`.

## v1.2.0 — 2026-10-08

Reclamações do Mercado Livre dentro da Central, com resposta ao comprador.

- **Conexão própria** com o Mercado Livre (OAuth), feita pelo gerente na aba Equipe → *Mercado Livre* → *Conectar*. Tokens guardados criptografados (AES-256-GCM); renovação automática.
- **Importação automática** das reclamações abertas (verifica a cada 3 min, `ML_POLL_MINUTES`). Cada reclamação vira uma ocorrência com o selo **ML**, canal Mercado Livre, pedido, comprador (apelido), motivo, etapa e **prazo para responder** (em vermelho quando falta menos de 24 h). Consulta ao Tiny pelo número do pedido, se ligado.
- **Aviso no Telegram** para reclamação nova e para nova mensagem do comprador.
- **Responder o comprador pelo painel**: a conversa aparece como bate-papo e a resposta vai direto para a reclamação no Mercado Livre (ao mediador, se a reclamação estiver em disputa). **Pessoas e o Gerente IA** podem responder; o histórico mostra quem enviou. A IA tem limite de 20 mensagens por hora.
- Reclamação encerrada no ML vira **Resolvida** sozinha; mensagem nova do comprador reabre como **Em análise**.
- Filtro por origem (formulário do site × Mercado Livre) na lista.
- Reclamações do ML **não** aparecem na consulta pública do cliente e não têm resposta por e-mail (o Mercado Livre não informa o e-mail do comprador).
- Novas variáveis: `ML_CLIENT_ID`, `ML_CLIENT_SECRET` (opcionais: `ML_REDIRECT_URI`, `ML_POLL_MINUTES`).

## v1.1.0 — 2026-10-05

Painel interno de triagem, com login da equipe e acesso do Gerente IA.

- **Painel** em `/painel`: lista com filtros (canal, status, busca por protocolo, pedido, nome ou e-mail) e contadores por status; detalhe com relato, dados do Tiny, fotos, histórico; mudança de status; nota interna; resposta ao cliente por e-mail (também aparece na consulta); layout para celular e computador.
- **Login por usuário e senha** com dois perfis: *gerente* (também administra a equipe e as chaves) e *atendimento*. Contas criadas e desativadas dentro do painel (aba Equipe). O primeiro gerente nasce de `ADMIN_EMAIL` e `ADMIN_PASSWORD`.
- **Gerente IA**: chaves de API (`Authorization: Bearer mcsia_…`) geradas e revogadas pelo gerente. A IA lista e lê ocorrências, muda status e anota; **não** responde clientes nem vê fotos. Ver `API-GERENTE-IA.md`.
- Histórico mostra **quem** fez cada ação (pessoa ou Gerente IA). Notas internas nunca aparecem para o cliente.
- Segurança: senhas com scrypt; cookie de sessão HttpOnly, SameSite=Strict e Secure; proteção extra contra CSRF; limite de 10 tentativas de login por 15 min; fotos só para quem está logado; chaves guardadas só como hash.
- O aviso no Telegram ganhou o link "Abrir no painel".
- O botão do e-mail de confirmação passou para o laranja da MCS.

## v1.0.6 — 2026-10-05

Novo visual da Central e e-mail com Reply-To.

- **Novo layout** (aprovado no Claude Design): formulário em passos numerados, tela de protocolo em formato de comprovante, consulta com linha do tempo e status coloridos. Funciona em celular e computador.
- Fontes (DM Sans e Bricolage Grotesque) hospedadas no próprio site: nenhuma requisição ao Google, bom para a LGPD.
- E-mail de confirmação agora leva `Reply-To` = `SUPPORT_EMAIL`: se o cliente responder, a resposta cai na caixa de atendimento, mesmo com o remetente em outro domínio (ex.: `send.mcs.ind.br` do Resend).
- O tema escuro foi removido (o layout é claro).
- CSP: liberadas fontes do próprio site (`font-src 'self'`).

## v1.0.5 — 2026-10-05

Correção do remetente dos e-mails de confirmação.

- **Correção:** sem `MAIL_FROM`, o remetente passava a ser `no-reply@example.com` (endereço de exemplo). O servidor de e-mail aceitava a mensagem, mas os destinos a recusavam e nada chegava. Agora, sem `MAIL_FROM`, o remetente é `<BRAND_NAME> <SMTP_USER>`.
- O remetente do envelope (Return-Path) passa a ser sempre a conta autenticada (`SMTP_USER`), para que devoluções cheguem a uma caixa real.
- Ao iniciar, o log mostra o remetente em uso e avisa se ele for um endereço de exemplo ou de domínio diferente do login SMTP.
- O log de cada envio inclui o `from` e o `envelope` usados.

## v1.0.4 — 2026-10-05

Diagnóstico do e-mail. Nenhuma mudança visível para o cliente.

- Ao iniciar, a central testa o SMTP (conexão, TLS e login) e registra o resultado no log: `[mail] SMTP verificado…` ou `[mail] FALHA ao verificar SMTP…`, com o código do erro e uma dica do que ajustar.
- Cada envio de confirmação agora é registrado: `[mail] enviado <protocolo> para <e-mail> · aceitos=… recusados=… · resposta=…`.
- Falhas de envio mostram código, comando e resposta do servidor (antes só a mensagem).

## v1.0.3 — 2026-10-05

Configuração de e-mail da MCS. Sem mudança de funcionalidade.

- `.env.example` e `DEPLOY-EASYPANEL.md` com os dados reais do SMTP (`mail.mcs.ind.br`, porta 465, TLS direto, `atendimento@mcs.ind.br`).
- Nova variável opcional `SMTP_TLS_SERVERNAME` para o caso de o certificado do servidor de e-mail ser emitido com outro nome (comum na HostGator), sem desligar a verificação.
- Tempos limite de conexão do SMTP (15–20 s), para o envio não ficar pendurado se a porta estiver bloqueada.

## v1.0.2 — 2026-10-05

Preparação para o deploy no Easypanel da MCS. Nenhuma mudança de funcionalidade.

- `DEPLOY-EASYPANEL.md`: passo a passo (subdomínio, variáveis, volume, domínio/HTTPS, validação).
- `.github/workflows/docker.yml`: publica a imagem no ghcr.io a cada push (mesmo esquema do ml-actions).
- `docker-entrypoint.sh`: ajusta a permissão do volume `/data` (nasce como root no Easypanel) e roda o app como usuário `node`.

## v1.0.1 — 2026-10-04

Identidade visual da MCS Brasil. Nenhuma mudança de comportamento ou de API.

- Logo da MCS Brasil no cabeçalho (`public/logo.png`) e favicon (`public/favicon.png`).
- Paleta laranja do logo: laranja escuro nos botões e links (texto branco legível), laranja do logo como faixa do cabeçalho.
- Cabeçalho claro (escuro no modo escuro) para o logo, que tem contorno branco, aparecer bem.
- Versão exibida no rodapé da página: v1.0.1.

## v1.0.0 — 2026-10-03

Primeira versão.

- Formulário público (mobile-first) com escolha do canal: Mercado Livre, Shopee, TikTok Shop, loja própria.
- Protocolo único (`MCS-AAAAMMDD-XXXXXX`) e tela de confirmação.
- Upload de até 5 fotos (JPG/PNG/WebP, 5 MB cada), com checagem da assinatura real do arquivo.
- Consulta de status por protocolo + e-mail (`/consulta.html`).
- Consulta do pedido no Tiny (API v2 por token); falha do Tiny não impede o registro.
- Aviso no Telegram a cada nova ocorrência.
- E-mail de confirmação com o protocolo (SMTP).
- Proteções: rate limit, honeypot, CSP, consentimento LGPD, IP guardado só como hash.
- Banco SQLite, Dockerfile e docker-compose.

**Fora desta versão (previsto para v1.1.0):** painel interno de triagem (login, filtros, mudança de status, notas, resposta ao cliente, visualização das fotos).
