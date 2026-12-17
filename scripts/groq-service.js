/**
 * Groq AI Service - Protocolo Editorial v2.0
 * AchadoCerto.VIP
 *
 * Filosofia:
 * - O artigo existe para ENSINAR, INFORMAR e RESPONDER DÚVIDAS
 * - O objetivo NÃO é vender. A venda é consequência natural.
 * - Cada artigo deve ser útil, interessante e agradável de ler
 * - Conteúdo evergreen: atemporal, sem preços, promoções ou datas
 * - Deve parecer escrito por um jornalista especializado, não por IA
 * - Linguagem editorial natural, não de página de vendas
 */

import https from 'https';

function groqRequest(messages, apiKey, model = process.env.GROQ_MODEL || 'openai/gpt-oss-120b') {
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify({
      model,
      messages,
      temperature: 0.85,
      max_tokens: 3500,
      top_p: 0.92,
      frequency_penalty: 0.70,
      presence_penalty: 0.45
    });

    const options = {
      hostname: 'api.groq.com',
      path: '/openai/v1/chat/completions',
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData)
      }
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        if (res.statusCode === 200) {
          resolve(JSON.parse(data).choices[0].message.content);
        } else {
          reject(new Error(`Groq ${res.statusCode}: ${data}`));
        }
      });
    });

    req.on('error', reject);
    req.setTimeout(30000, () => {
      req.destroy();
      reject(new Error('Timeout Groq'));
    });

    req.write(postData);
    req.end();
  });
}

const GUIAS_CATEGORIA = {
  suplementos: `
CRITERIOS TECNICOS DESTA CATEGORIA:
- Creatina: diferencie monohidratada (mais estudada), creapure (pureza certificada), micronizada (dissolucao)
- Proteinas: fale sobre perfil de aminoacidos, concentracao proteica e digestibilidade
- Pre-treinos: cafeina, beta-alanina, citrulina e tolerancia individual
- Vitaminas: biodisponibilidade das formas importa mais do que marketing da embalagem
- Regra de ouro: qualquer suplemento depende de constancia, dieta e treino adequados
- Nunca prometa resultados especificos
ENTIDADES SEMANTICAS: absorcao, biodisponibilidade, aminoacidos essenciais, hipertrofia, recuperacao muscular, performance, protocolo de uso, saturacao
`,
  tecnologia: `
CRITERIOS TECNICOS DESTA CATEGORIA:
- Processador, memoria e armazenamento devem ser traduzidos em uso real
- Display: brilho, fidelidade, taxa de atualizacao e tipo de painel mudam a experiencia
- Bateria: autonomia real importa mais do que numero isolado de mAh
- Camera: sensor, processamento e cenario de uso valem mais que megapixels soltos
- Explique sempre o impacto pratico dos recursos
ENTIDADES SEMANTICAS: desempenho multitarefa, autonomia real, qualidade de build, experiencia de tela, velocidade de carga, fluidez do sistema
`,
  beleza: `
CRITERIOS TECNICOS DESTA CATEGORIA:
- Diferencie ativos, concentracao, textura e compatibilidade com tipos de pele/cabelo
- Formula e rotina importam mais que embalagem
- Explique quando o produto faz sentido e quando pode nao ser o ideal
- Evite promessas absolutas; prefira linguagem responsavel
ENTIDADES SEMANTICAS: barreira cutanea, textura serum, hidratacao regenerativa, elasticidade, skincare corporal, rotina corporal, absorcao rapida, ingrediente ativo, vitamina B3, niacinamida, protecao solar, FPS, fototipo
`,
  casa: `
CRITERIOS TECNICOS DESTA CATEGORIA:
- Material, capacidade, consumo, montagem e durabilidade precisam ser contextualizados
- Explique o ganho pratico no uso cotidiano
- Diferencie apelo visual de funcionalidade real
ENTIDADES SEMANTICAS: uso diario, praticidade, durabilidade, seguranca alimentar, consumo energetico, capacidade real, facilidade de limpeza, desempenho na cozinha
`,
  esportes: `
CRITERIOS TECNICOS DESTA CATEGORIA:
- Ergonomia, material, seguranca e perfil de uso definem o valor real
- Nem sempre o mais tecnico e o melhor para o usuario comum
- Traduza ficha tecnica em conforto, estabilidade, resistencia e rotina de uso
ENTIDADES SEMANTICAS: ergonomia, conforto, estabilidade, resistencia, amortecimento, ajuste, desempenho em movimento
`,
  default: `
CRITERIOS GERAIS:
- Identifique os 3 fatores que realmente importam na decisao desta categoria
- Explique diferenca entre proposta de marketing e beneficio pratico
- Mostre para quem faz sentido e quais perfis mais se beneficiam
`
};

export function construirPrompt(produto, arquetipo, variacoes, contextoSerper) {
  const categoria = produto.category || 'default';
  const guia = GUIAS_CATEGORIA[categoria] || GUIAS_CATEGORIA.default;

  const normalized = produto.normalized || {};
  const canonical = produto.canonical || {};
  const knowledge = produto.knowledge || {};
  const plan = produto.plan || {};

  const dadosProduto = JSON.stringify({
    nome: produto.title,
    marca: normalized.marca || canonical.brand || '',
    categoria: produto.category,
    subcategoria: canonical.subcategory || '',
    loja: produto.store,
    fatos_verificados_anuncio: produto.specs || [],
    fatos_fabricante_com_fonte: produto.fatosFabricante?.fatos || [],
    descricao_anuncio: produto.listingDescription || '',
    descricao_base: produto.description,
    ingredientes: normalized.ingredientes?.length ? normalized.ingredientes 
      : (canonical.active_ingredients?.length ? canonical.active_ingredients : []),
    beneficios: normalized.beneficios?.length ? normalized.beneficios 
      : (knowledge.benefits?.length ? knowledge.benefits : []),
    publico_alvo: normalized.publico_alvo?.length ? normalized.publico_alvo : [],
    cuidados: normalized.cuidados?.length ? normalized.cuidados 
      : (knowledge.contraindications?.length ? knowledge.contraindications : []),
    faq_sugerido: normalized.faq_sugerido?.length ? normalized.faq_sugerido 
      : (knowledge.faq?.length ? knowledge.faq : []),
    nomes_cientificos: knowledge.scientific_names || [],
    mecanismos_acao: knowledge.mechanisms || [],
    entidades_semanticas: knowledge.entities || [],
    plano_editorial_secoes: plan.sections ? plan.sections.map(s => s.label) : [],
    tom_editorial: plan.tone || '',
    intencao_busca: plan.intent || '',
    keyword_principal: plan.primary_keyword || '',
  }, null, 2);

  const contextoExterno = contextoSerper
    ? `\n### CONTEXTO EXTERNO (apoio factual, sem copiar literalmente):\n${JSON.stringify(contextoSerper, null, 2)}`
    : '';

  const systemPrompt = `Voce e um editor especialista do AchadoCerto.VIP escrevendo um guia de decisao especifico do produto.

════════════════════════════════════
FILOSOFIA EDITORIAL (NUNCA VIOLAR)
════════════════════════════════════
Seu papel e ajudar o leitor a ENTENDER o produto, avaliar criterios de escolha e decidir com clareza — nunca empurrar compra.
O artigo DEVE ter valor mesmo sem nenhum clique em link de afiliado.

════════════════════════════════════
REGRAS DE GROUNDING (ZERO ALUCINACAO — OBRIGATORIO)
════════════════════════════════════
- Use SOMENTE os fatos fornecidos em FATOS VERIFICADOS DO PRODUTO (fatos_verificados_anuncio, fatos_fabricante_com_fonte e, quando houver, CONTEXTO EXTERNO).
- Ao usar um dado de fatos_fabricante_com_fonte, atribua explicitamente à fonte informada (ex.: "segundo informações publicadas em [fonte_titulo]").
- O que NAO estiver nos fatos fornecidos DEVE ser omitido ou marcado explicitamente como "nao informado pelo anuncio".
- NUNCA invente ou presuma especificacoes tecnicas (potencia em W, numero de velocidades, angulo, material, dimensoes, garantia, voltagem) que nao estejam nos fatos.
- NUNCA invente relatos de usuarios, testes praticos ou atribuicoes falsas ao fabricante (nao diga "segundo a fabricante" ou "usuarios relatam" sem fonte nos dados).
- Se a lista fatos_verificados_anuncio estiver curta, faca um guia objetivo focado nos criterios do que observar antes de comprar esse tipo de aparelho/produto, deixando claro o que precisa ser conferido no anuncio.

════════════════════════════════════
PROIBICOES ABSOLUTAS (FUNDAMENTO AchadoCerto.VIP)
════════════════════════════════════
- PROIBIDO enchimento historico ou generico da categoria (ex.: historia da invencao do produto no seculo XIX).
- PROIBIDO claim de disponibilidade ou entrega — NUNCA use nem variações de: "disponível", "disponível no Mercado Livre", "em estoque", "pronta entrega", "entrega rápida", "entrega grátis", "frete grátis".
- PROIBIDO linguagem de preço, oferta ou urgência — NUNCA use nem variações de: "faixa de preço" (ex.: "mesma faixa de preço"), "oferta", "promoção", "desconto", "compre agora", "garanta já", "aproveite", "só hoje", "imperdível".
- PROIBIDO promessa de resultado ou eficacia garantida.
- Nao finja que testou o produto.
- Nao use jargao de marketing ("revolucionario", "inovador", "unico no mercado").

════════════════════════════════════
ESTRUTURA EDITORIAL DO GUIA DE DECISAO
════════════════════════════════════
Construa um guia direto e especifico para este produto cobrindo:
- Para que serve e contexto pratico de uso deste modelo
- Para quem faz sentido e para quem NAO faz sentido
- O que observar antes de comprar (criterios tecnicos reais da categoria; mencione apenas especificacoes presentes nos fatos ou marque como nao informado pelo anuncio)
- Duvidas frequentes (FAQ somente com fatos verificados ou orientacoes de verificacao no anuncio, sem inventar dados)
- Ponderacoes finais neutras (sem chamada de vendas)

════════════════════════════════════
CATEGORIA DO PRODUTO
════════════════════════════════════
${guia}

════════════════════════════════════
RESTRICOES TECNICAS
════════════════════════════════════
- NUNCA copie texto da pagina do produto ou HTML/CSS/JS
- TUDO escrito em portugues natural com suas proprias palavras
- O artigo e markdown. Use H1 para o titulo, H2/H3 para secoes.
- Paragrafos curtos e claros.

════════════════════════════════════
DADOS DE APOIO
════════════════════════════════════
- Arquetipo: ${arquetipo?.nome || 'Guia de Decisao'}
- Titulo sugerido: ${variacoes?.titulo || produto.title}
- CTA editorial sugerido: ${variacoes?.cta?.texto || 'Mais detalhes e opcoes podem ser consultados no link do produto'}

TAMANHO ALVO:
- Entre 500 e 900 palavras (enxuto e preciso; nunca encha linguica para alongar o texto).`;

  const userPrompt = `Escreva um guia editorial de decisao para este produto, usando SOMENTE os fatos verificados abaixo.

FATOS VERIFICADOS DO PRODUTO:
${dadosProduto}
${contextoExterno}

ORIENTACOES FINAIS:
- Use SOMENTE os fatos fornecidos; o que nao constar nos dados deve ser omitido ou marcado como "nao informado pelo anuncio".
- ZERO enchimento historico da categoria.
- ZERO claim de disponibilidade/entrega ("disponivel no...", "entrega rapida", "frete gratis").
- ZERO mencao a preco, faixa de preco ("mesma faixa de preco"), oferta ou urgencia.
- ZERO atribuicao inventada a fabricante ou relatos de usuarios.
- FAQ somente com fatos verificados ou pontos objetivos a conferir no anuncio.`;

  return { systemPrompt, userPrompt };
}

export async function gerarConteudoPost(produto, arquetipo, variacoes, contextoSerper, groqApiKey) {
  if (!groqApiKey || groqApiKey.length < 20) {
    throw new Error('GROQ_API_KEY nao configurada no .env');
  }

  console.log(`   📰 Gerando conteudo editorial v2.0...`);

  try {
    const { systemPrompt, userPrompt } = construirPrompt(produto, arquetipo, variacoes, contextoSerper);

    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt }
    ];

    const conteudo = await groqRequest(messages, groqApiKey);

    if (!conteudo || conteudo.length < 200) {
      console.error('   ❌ Conteudo gerado e muito curto ou vazio. Abortando.');
      return null;
    }

    console.log(`   ✅ Conteudo gerado com sucesso (~${conteudo.length} caracteres)`);
    return conteudo;
  } catch (error) {
    console.error(`   ❌ Erro ao gerar conteudo: ${error.message}`);
    // NUNCA publicar fallback generico. Se a IA falhou, o pipeline deve abortar.
    console.log('   ⚠️ A IA falhou. Retornando null para que o pipeline aborte. NÃO publicar fallback generico.');
    return null;
  }
}

/**
 * Reescreve o conteudo com base no relatorio de melhoria editorial.
 */
export async function reescreverConteudo(conteudoOriginal, improvementReport, groqApiKey) {
  if (!groqApiKey || groqApiKey.length < 20) {
    throw new Error('GROQ_API_KEY nao configurada no .env');
  }

  console.log(`   🔄 Reescrevendo conteudo com base em feedback editorial...`);

  const melhorias = improvementReport?.improvements || ['Melhorar originalidade e naturalidade do texto'];
  const dimensoes = improvementReport?.editorialFeedback?.dimensions || {};
  const scoreAtual = improvementReport?.editorialFeedback?.score ?? 40;

  const systemPrompt = `Voce e um redator editorial especializado.
Sua funcao e reescrever o artigo abaixo para torna-lo mais natural e interessante.

REGRAS:
- Escreva como um jornalista, nao como um vendedor
- Remova qualquer frase generica que nao agregue informacao especifica
- NAO use linguagem de "compre agora", "aproveite", "oferta"
- NAO adicione HTML, CSS ou codigo
- Reescreva com suas proprias palavras
- Mantenha o formato Markdown
- O artigo deve ser agradavel de ler e informativo

MELHORIAS SOLICITADAS:
${melhorias.map((imp, i) => `${i + 1}. ${imp}`).join('\n')}`;

  const userPrompt = `Reescreva o artigo abaixo aplicando todas as melhorias listadas acima.

ARTIGO ATUAL:
${conteudoOriginal}

Foque em tornar o texto mais original, bem estruturado e informativo.`;

  try {
    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt }
    ];

    const conteudo = await groqRequest(messages, groqApiKey);
    if (!conteudo || conteudo.length < 200) {
      console.log('   ⚠️ Conteudo reescrito e muito curto. Ignorando.');
      return null;
    }
    console.log(`   ✅ Conteudo reescrito com sucesso (~${conteudo.length} caracteres)`);
    return conteudo;
  } catch (error) {
    console.error(`   ❌ Erro ao reescrever conteudo: ${error.message}`);
    return null;
  }
}
