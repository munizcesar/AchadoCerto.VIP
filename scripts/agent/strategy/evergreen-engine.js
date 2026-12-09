/**
 * evergreen-engine.js — Motor de Descoberta de Oportunidades Evergreen
 * AchadoCerto.VIP — Etapa 4B.19.2
 *
 * Melhorias da Etapa 4B.19.2:
 *  - Fontes tipadas e honestas (`official_manual`, `regulatory_body`, `unverified_reference`, etc.).
 *  - Remoção da ausência de FAQ ou `< 350` palavras como critérios isolados de ATUALIZAR.
 *  - Atualização recomendada apenas quando há sinais concretos (desatualização temporal,
 *    curto e incompleto, longo e superficial, ou problemas editoriais explícitos).
 */

import { analyzeInventoryOverlap } from './inventory-analyzer.js';

export const DEFAULT_EVERGREEN_THEMES = [
  {
    id: 'casa-panela-pressao-eletrica-guia',
    pillar: 'casa',
    title: 'Como funciona a panela de pressão elétrica e o que avaliar antes de comprar',
    topic: 'Funcionamento, segurança, limites internos da cuba, voltagem e critérios de escolha de panela de pressão elétrica',
    readerNeed: 'Entender segurança elétrica, limites de preenchimento e critérios técnicos antes de escolher o aparelho',
    recommendedFormat: 'guia_de_escolha',
    keywords: ['panela de pressão elétrica', 'como funciona', 'critérios de escolha', 'voltagem', 'segurança'],
    justification: 'Dúvida permanente de uso doméstico com alto valor informativo independente de compra.',
    requiresExternalProof: true,
    sources: [
      {
        type: 'official_manual',
        id: 'Manual Mondial PE-38',
        url: 'https://manuais.emondial.com/Manual-PE-38.pdf',
        issuer: 'Mondial',
        documentModel: 'PE-38',
        supports: 'Especificações de capacidade (5L), potência (900W), válvula de pressão e trava de tampa; limites 4/5 e 3/5 pendentes de leitura integral do PDF',
        verificationStatus: 'documented',
        auditNote: 'URL oficial localizada na web; PDF não armazenado localmente nem consultado integralmente no repositório.',
      },
    ],
    requiresHumanReview: false,
  },
  {
    id: 'casa-umidificador-vs-climatizador',
    pillar: 'casa',
    title: 'Diferença entre umidificador, climatizador e purificador de ar: guia técnico',
    topic: 'Diferenças funcionais, impacto na umidade relativa e manutenção de aparelhos de tratamento de ar doméstico',
    readerNeed: 'Não confundir aparelhos com funções distintas para qualidade do ar e conforto em casa',
    recommendedFormat: 'comparativo_criterios',
    keywords: ['umidificador', 'climatizador', 'purificador de ar', 'diferença', 'manutenção'],
    justification: 'Confusão recorrente entre categorias de tratamento de ar doméstico.',
    requiresExternalProof: true,
    sources: [
      {
        type: 'unverified_reference',
        id: 'Levantamento inicial de pauta (aguardando manuais oficiais)',
        supports: 'Necessidade conceitual de diferenciar as três categorias',
        verificationStatus: 'unverified',
      },
    ],
    requiresHumanReview: false,
  },
  {
    id: 'dicas-conferir-voltagem-potencia-casa',
    pillar: 'dicas',
    title: 'Como conferir voltagem, potência e tomada adequada para eletrodomésticos',
    topic: 'Prevenção de danos elétricos, tomada aterrada, corrente nominal e riscos de extensões e adaptadores',
    readerNeed: 'Evitar incompatibilidade elétrica e sobrecarga na instalação residencial',
    recommendedFormat: 'guia_seguranca',
    keywords: ['voltagem 127v 220v', 'tomada aterrada', 'potência watts', 'extensão elétrica'],
    justification: 'Orientação preventiva permanente aplicável a múltiplos eletrodomésticos.',
    requiresExternalProof: true,
    sources: [
      {
        type: 'regulatory_body',
        id: 'ABNT NBR 14136 / Inmetro (padrão brasileiro de plugues e tomadas)',
        issuer: 'ABNT / Inmetro',
        normId: 'NBR 14136',
        supports: 'Padronização de tomadas 10A/20A, voltagem 127V/220V e aterramento residencial',
        verificationStatus: 'documented',
      },
    ],
    requiresHumanReview: false,
  },
  {
    id: 'beleza-protetor-solar-fps-uva-uvb',
    pillar: 'beleza',
    title: 'O que significam FPS, PPD e amplo espectro no protetor solar',
    topic: 'Explicação técnica de rotulagem de fotoprotetores, reaplicação e escolha por tipo de pele',
    readerNeed: 'Compreender critérios objetivos do rótulo sem depender de marketing de marca',
    recommendedFormat: 'explicacao_tecnica',
    keywords: ['protetor solar', 'fps', 'ppd', 'uva uvb', 'tipo de pele'],
    justification: 'Conteúdo educativo perene que auxilia na leitura correta de rótulos.',
    requiresExternalProof: true,
    sources: [
      {
        type: 'regulatory_body',
        id: 'Anvisa RDC 629/2022 (Protetores Solares em Cosméticos)',
        issuer: 'Anvisa',
        normId: 'RDC 629/2022',
        supports: 'Regras oficiais de rotulagem de FPS, PPD e proteção UVA/UVB em protetores solares',
        verificationStatus: 'documented',
      },
    ],
    requiresHumanReview: false,
  },
  {
    id: 'saude-leitura-rotulo-suplementos',
    pillar: 'saude',
    title: 'Como ler a tabela nutricional e a lista de ingredientes de suplementos alimentares',
    topic: 'Critérios objetivos para identificar concentração por porção, aditivos e rotulagem regulatória',
    readerNeed: 'Avaliar transparência de rótulo e adequação com apoio profissional',
    recommendedFormat: 'guia_educativo',
    keywords: ['tabela nutricional', 'suplemento alimentar', 'rótulo', 'concentração'],
    justification: 'Conteúdo educativo permanente; exige revisão humana obrigatória por envolver saúde.',
    requiresExternalProof: true,
    sources: [
      {
        type: 'regulatory_body',
        id: 'Anvisa RDC 243/2018 (Suplementos Alimentares)',
        issuer: 'Anvisa',
        normId: 'RDC 243/2018',
        supports: 'Requisitos sanitários e de rotulagem nutricional de suplementos alimentares no Brasil',
        verificationStatus: 'documented',
      },
    ],
    requiresHumanReview: true,
  },
];

/**
 * Identifica oportunidades evergreen combinando lacunas temáticas e artigos
 * existentes que apresentem sinais concretos de necessidade de atualização.
 */
export function generateEvergreenOpportunities({
  inventory = { articles: [] },
  themeSeeds = DEFAULT_EVERGREEN_THEMES,
  includeInventoryRefresh = true,
} = {}) {
  const opportunities = [];

  for (const theme of themeSeeds) {
    const overlap = analyzeInventoryOverlap(
      {
        title: theme.title,
        topic: theme.topic,
        keywords: theme.keywords,
        category: theme.pillar,
      },
      inventory
    );

    const sources = Array.isArray(theme.sources) ? theme.sources : [];

    opportunities.push({
      id: `evergreen:${theme.id}`,
      type: 'EVERGREEN',
      title: theme.title,
      topic: theme.topic,
      pillar: theme.pillar,
      keywords: theme.keywords,
      recommendedFormat: theme.recommendedFormat || 'guia_de_escolha',
      readerNeed: theme.readerNeed,
      justification: theme.justification,
      requiresExternalProof: theme.requiresExternalProof !== false,
      seasonalContext: null,
      inventoryOverlap: overlap,
      trendProven: false,
      signalClassification: 'oportunidade_editorial_evergreen',
      sources,
      availableEvidence: sources.map(s => `${s.type}: ${s.id}`),
      unknowns: [
        'volume_de_busca_real_desconhecido',
        'tendencia_nao_comprovada_por_dados_externos',
      ],
      requiresHumanReview: Boolean(theme.requiresHumanReview || theme.pillar === 'saude'),
    });
  }

  // Somente recomenda atualização/revisão quando há sinais concretos (NUNCA por !hasFaq isolado)
  if (includeInventoryRefresh && Array.isArray(inventory.articles)) {
    const refreshCandidates = inventory.articles
      .filter(a => a.qualityAssessment?.needsUpdate === true || a.qualityAssessment?.needsReview === true)
      .slice(0, 5);

    for (const art of refreshCandidates) {
      const qa = art.qualityAssessment;
      const isReviewOnly = qa.reviewAction === 'REVISAR';
      opportunities.push({
        id: `evergreen-refresh:${art.slug}`,
        type: 'EVERGREEN',
        title: `${isReviewOnly ? 'Revisar' : 'Atualizar e corrigir'}: ${art.title}`,
        topic: art.description || art.title,
        pillar: art.category,
        keywords: art.tags?.length ? art.tags : [art.category],
        recommendedFormat: isReviewOnly ? 'revisao_evergreen' : 'atualizacao_evergreen',
        reviewAction: qa.reviewAction,
        readerNeed: `Verificar pendência objetiva no artigo ${art.url} preservando a URL original`,
        justification: `Sinais concretos identificados (${qa.profile}: ${qa.issues.join('; ')}).`,
        requiresExternalProof: false,
        seasonalContext: null,
        inventoryOverlap: {
          duplicityRisk: 'MEDIUM',
          duplicationType: 'SOBREPOSICAO_PARCIAL',
          maxSimilarity: 1,
          relatedArticles: [{ slug: art.slug, url: art.url, title: art.title, similarity: 1 }],
          exactOrNearDuplicate: false,
          updateCandidate: isReviewOnly ? null : { slug: art.slug, url: art.url, title: art.title, similarity: 1, qualityAssessment: qa },
        },
        trendProven: false,
        signalClassification: 'oportunidade_editorial_evergreen',
        sources: [
          {
            type: 'inventory_audit',
            id: `Auditoria estrutural de ${art.url}`,
            supports: qa.issues.join('; '),
            verificationStatus: 'internal_audit',
          },
        ],
        availableEvidence: [`inventory_audit: ${art.url} (${qa.issues.join(', ')})`],
        unknowns: ['volume_de_busca_real_desconhecido'],
        requiresHumanReview: art.category === 'saude',
      });
    }
  }

  return opportunities;
}
