# Fundamento Editorial e de UX — AchadoCerto.VIP

Documento-norte. Toda decisão de layout, componente e conteúdo deve ser medida contra este fundamento. Se uma mudança não serve a nenhum pilar, ela não entra. Se fere um pilar, ela não entra mesmo servindo a outro.

## Identidade

AchadoCerto.VIP é uma publicação editorial independente de guias e recomendações. Não é loja, marketplace, catálogo de ofertas nem agregador de cupons. Proposta de valor: "Entender primeiro. Escolher melhor. Encontrar opções úteis." O leitor recebe valor mesmo sem clicar em nenhum link de afiliado. Monetização por afiliados é consequência da confiança, nunca o objetivo da página.

Segmento de referência: publicação editorial de recomendação (modelo Wirecutter/NYT). A meta não é copiar a referência: é aplicar o mesmo fundamento com mais disciplina, adaptado ao leitor brasileiro e às regras próprias desta publicação.

## Pilares

1. **Confiança antes de conversão.** Transparência de afiliado perto da recomendação, autoria e critério de escolha visíveis, nenhuma promessa sem fonte. Nunca inventar fontes, especificações, testes, avaliações, estatísticas ou experiência pessoal. Sem evidência suficiente, reduzir a afirmação, sinalizar a incerteza ou não publicar.
2. **Utilidade sem clique.** O guia resolve a dúvida do leitor mesmo se ele nunca clicar. Preços nunca são publicados no conteúdo editorial — preço vive na página do marketplace. Sem desconto inventado, sem urgência ou escassez fictícia.
3. **Compartilhamento onde o leitor vive.** Botão de compartilhar (o símbolo estratégico) e copiar link são elementos permanentes, nunca removidos em limpezas. No Brasil, o canal de compartilhamento e retorno é o WhatsApp (canal de atualizações), não grupos nem canais mortos.
4. **Descoberta.** Busca interna, categorias claras (Beleza, Saúde, Casa) e artigos relacionados mantêm o leitor dentro da publicação em vez de devolvê-lo ao buscador.
5. **Retenção.** Um canal próprio de retorno (Canal WhatsApp) reduz a dependência de busca. Links para canais que não existem são removidos, nunca mantidos por inércia.
6. **Conversão honesta.** CTA claro para ver opções no marketplace ("ver opções", "consultar disponibilidade", "conferir detalhes"), com relevância explicada, limitações verificadas e alternativas reais quando verificadas. Nunca favorecer produto só pela comissão.
7. **Mobile-first e rápido.** A maioria lê no celular. Página lenta ou quebrada no mobile mata confiança, leitura e compartilhamento ao mesmo tempo. Hierarquia clara, acessibilidade e sobriedade visual premium, sem cara de e-commerce.

## Elementos estratégicos permanentes

Estes elementos existem por fundamento e não são removidos em limpezas, repaginações ou refatorações sem decisão explícita do dono registrada:

- Botão de compartilhar (compartilhamento nativo) e copiar link, no artigo e nas barras de compartilhamento.
- Canal WhatsApp de atualizações (rodapé, banner e pontos de retenção).
- Busca interna e navegação por categorias.
- Disclaimer de afiliado próximo às recomendações.
- Identidade editorial visível: nome, proposta de valor e critério da publicação.

## Anti-padrões (nunca)

- Publicar preço, desconto, urgência ou escassez no conteúdo editorial.
- Inventar fonte, especificação, teste, nota, depoimento ou estatística.
- Diagnóstico, promessa de cura, alegação terapêutica sem evidência ou dosagem improvisada em conteúdo de saúde.
- Publicar sem aprovação humana real. Automação editorial só com portões de rascunho e aprovação, nunca publicação direta.
- Remover botão estratégico, disclaimer ou bloco de confiança para "limpar" a página.
- Manter link para canal morto (grupo, canal ou rede que não existe mais).
- Visual de e-commerce: excesso de badges, gradientes chamativos, pop-ups intrusivos.

## Disciplina de imagem e economia

Regras operacionais decididas em 2026-12-16 para sustentar qualidade visual, velocidade e escala de longo prazo:

1. **Imagem do anúncio.** Todo produto recomendado precisa ter a imagem do anúncio do marketplace. Shopee: automática via API. Mercado Livre: manual, a partir dos links fornecidos pelo César. Produto sem imagem do anúncio não entra em artigo novo; placeholder vale apenas como estado temporário registrado, nunca como padrão.
2. **Padrão WebP leve local.** Imagem de produto e artigo em WebP, arquivo local em `public/`, com alvo máximo de 200 KB e lado maior até 1200px. SVG continua para vetor (ícones e logo). Imagem OG de compartilhamento mantém o contrato atual. Todo post novo — manual ou automático — nasce nesse padrão; o pipeline de produção converte antes de salvar.
3. **Economia máxima e escala sem banco de dados.** A arquitetura é estática (Astro + Markdown no GitHub + Cloudflare Pages), sem banco de dados pago. Centenas de posts automáticos por ano precisam caber no repositório e no build — a disciplina de peso de imagem é o que garante essa escala ao longo de anos. Qualquer proposta que adicione custo fixo (banco, serviço pago ou armazenamento externo) exige justificativa explícita e decisão do César antes de entrar.

## Teste de decisão

Antes de qualquer mudança de layout ou conteúdo, responder por escrito no PR:

1. Qual pilar esta mudança serve?
2. Ela fere algum pilar ou anti-padrão?
3. Ela preserva todos os elementos estratégicos permanentes?
4. O leitor ganha valor mesmo sem clicar?
5. Funciona primeiro no celular?

Se qualquer resposta for negativa ou vazia, a mudança volta para desenho.

## Métricas-norte

Sem inventar metas: medir comportamento real (Analytics e Search Console) — retorno de leitores, compartilhamentos, tempo de leitura, cliques em recomendações e crescimento do canal próprio. Decisão de pauta e layout nasce de dado real, não de persona imaginada.
