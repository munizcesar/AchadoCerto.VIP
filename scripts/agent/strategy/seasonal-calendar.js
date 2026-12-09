/**
 * seasonal-calendar.js — Motor Sazonal Configurável (Calendário Brasileiro)
 * AchadoCerto.VIP — Etapa 4B.19.4
 *
 * Correções da Etapa 4B.19.4:
 *  - Suporte explícito a períodos contínuos (`dateType: 'season_range'`), como Verão e Inverno,
 *    tratando primeiro dia, período ativo (`IN_SEASON`), último dia, virada de ano e pós-período.
 *  - Festas Juninas preservadas como evento pontual próprio, separado do Inverno.
 *  - Preserva eventos fixos e móveis (Carnaval, Páscoa, Mães, Pais, Black Friday).
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { analyzeInventoryOverlap } from './inventory-analyzer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_CALENDAR_PATH = path.join(__dirname, 'seasonal-calendar.json');

export function computeEasterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

function computeNthWeekday(year, month, weekday, nth) {
  const firstDay = new Date(Date.UTC(year, month - 1, 1));
  const diff = (weekday - firstDay.getUTCDay() + 7) % 7;
  const day = 1 + diff + (nth - 1) * 7;
  return new Date(Date.UTC(year, month - 1, day));
}

export function resolveEventDate(event, year) {
  if (event.dateType === 'fixed') {
    return new Date(Date.UTC(year, event.month - 1, event.day));
  }
  if (event.dateType === 'movable_easter_offset') {
    const easter = computeEasterSunday(year);
    const dt = new Date(easter.getTime());
    dt.setUTCDate(dt.getUTCDate() + (event.offsetDaysFromEaster || 0));
    return dt;
  }
  if (event.dateType === 'nth_weekday') {
    return computeNthWeekday(year, event.month, event.weekday, event.nth);
  }
  if (event.dateType === 'season_range') {
    const startDate = new Date(Date.UTC(year, event.startMonth - 1, event.startDay));
    const endYear = (event.endMonth < event.startMonth ||
      (event.endMonth === event.startMonth && event.endDay < event.startDay))
      ? year + 1
      : year;
    const endDate = new Date(Date.UTC(endYear, event.endMonth - 1, event.endDay));
    return { startDate, endDate };
  }
  throw new Error(`Tipo de data sazonal desconhecido: ${event.dateType}`);
}

export function loadSeasonalCalendar(calendarPath = DEFAULT_CALENDAR_PATH) {
  const raw = fs.readFileSync(calendarPath, 'utf8');
  return JSON.parse(raw);
}

function classifyPreEventPhase(daysUntilStart, w) {
  if (daysUntilStart <= w.discoveryDaysBefore[0] && daysUntilStart > w.discoveryDaysBefore[1]) {
    return 'DISCOVERY';
  }
  if (daysUntilStart <= w.planningDaysBefore[0] && daysUntilStart > w.planningDaysBefore[1]) {
    return 'PLANNING';
  }
  if (daysUntilStart <= w.productionDaysBefore[0] && daysUntilStart > w.productionDaysBefore[1]) {
    return 'PRODUCTION';
  }
  if (daysUntilStart <= w.distributionDaysBefore[0] && daysUntilStart > w.distributionDaysBefore[1]) {
    return 'DISTRIBUTION';
  }
  if (daysUntilStart <= w.distributionDaysBefore[1] && daysUntilStart >= 0) {
    return 'MONITORING';
  }
  return 'INACTIVE';
}

/**
 * Determina a janela preparatória ou o período ativo para um evento/estação relativo a `referenceDate`.
 */
export function resolveSeasonalWindow(event, referenceDate, defaultWindows) {
  const refUtc = new Date(Date.UTC(
    referenceDate.getUTCFullYear(),
    referenceDate.getUTCMonth(),
    referenceDate.getUTCDate()
  ));
  const year = refUtc.getUTCFullYear();
  const w = { ...defaultWindows, ...(event.windows || {}) };
  const archiveAfterDays = w.archiveAfterDays || 15;

  if (event.dateType === 'season_range') {
    const ranges = [
      resolveEventDate(event, year - 1),
      resolveEventDate(event, year),
      resolveEventDate(event, year + 1),
    ];

    // Seleciona o intervalo em curso ou o próximo cujo pós-evento ainda não expirou
    let chosen = ranges[1];
    for (const r of ranges) {
      const daysAfterEnd = Math.round((refUtc.getTime() - r.endDate.getTime()) / 86400000);
      if (daysAfterEnd <= archiveAfterDays) {
        chosen = r;
        break;
      }
    }

    const daysUntilStart = Math.round((chosen.startDate.getTime() - refUtc.getTime()) / 86400000);
    const daysAfterEnd = Math.round((refUtc.getTime() - chosen.endDate.getTime()) / 86400000);

    let phase = 'INACTIVE';
    let isPastEvent = false;

    if (refUtc >= chosen.startDate && refUtc <= chosen.endDate) {
      phase = 'IN_SEASON';
    } else if (daysAfterEnd > 0 && daysAfterEnd <= archiveAfterDays) {
      phase = 'POST_EVENT';
      isPastEvent = true;
    } else if (daysUntilStart > 0) {
      phase = classifyPreEventPhase(daysUntilStart, w);
    }

    return {
      kind: 'season_range',
      eventDate: chosen.startDate.toISOString().slice(0, 10),
      endDate: chosen.endDate.toISOString().slice(0, 10),
      daysUntilEvent: daysUntilStart,
      daysAfterEnd: daysAfterEnd > 0 ? daysAfterEnd : 0,
      phase,
      isPastEvent,
      isActiveWindow: phase !== 'INACTIVE',
      windows: w,
    };
  }

  // Eventos pontuais (fixed, movable_easter_offset, nth_weekday)
  const candidates = [resolveEventDate(event, year), resolveEventDate(event, year + 1)];
  let chosenDate = candidates[0];
  let bestDelta = Math.round((candidates[0].getTime() - refUtc.getTime()) / 86400000);

  if (bestDelta < -archiveAfterDays) {
    chosenDate = candidates[1];
    bestDelta = Math.round((candidates[1].getTime() - refUtc.getTime()) / 86400000);
  }

  let phase = 'INACTIVE';
  if (bestDelta < 0 && bestDelta >= -archiveAfterDays) {
    phase = 'POST_EVENT';
  } else if (bestDelta >= 0) {
    phase = classifyPreEventPhase(bestDelta, w);
  }

  return {
    kind: 'point_event',
    eventDate: chosenDate.toISOString().slice(0, 10),
    endDate: null,
    daysUntilEvent: bestDelta,
    daysAfterEnd: bestDelta < 0 ? Math.abs(bestDelta) : 0,
    phase,
    isPastEvent: bestDelta < 0,
    isActiveWindow: phase !== 'INACTIVE',
    windows: w,
  };
}

/**
 * Gera oportunidades sazonais para uma data de referência.
 */
export function generateSeasonalOpportunities({
  referenceDate = new Date(),
  calendar = loadSeasonalCalendar(),
  inventory = { articles: [] },
  includeInactive = false,
} = {}) {
  const refDate = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  const opportunities = [];

  for (const event of calendar.events || []) {
    const windowInfo = resolveSeasonalWindow(event, refDate, calendar.defaultWindows);
    if (!includeInactive && !windowInfo.isActiveWindow) {
      continue;
    }

    const overlap = analyzeInventoryOverlap(
      {
        title: event.name,
        topic: event.editorialNeed,
        keywords: event.keywords,
        category: event.pillar,
      },
      inventory
    );

    const sources = [
      {
        type: 'calendar_entry',
        id: `Calendário brasileiro (${event.id}, ${windowInfo.eventDate}${windowInfo.endDate ? ` a ${windowInfo.endDate}` : ''})`,
        supports: `Janela ${windowInfo.phase}`,
        verificationStatus: 'calendar_schedule_only',
      },
    ];

    opportunities.push({
      id: `seasonal:${event.id}:${windowInfo.eventDate.slice(0, 4)}`,
      type: 'SAZONAL',
      eventId: event.id,
      title: `${event.name}: ${event.editorialNeed}`,
      topic: event.editorialNeed,
      pillar: event.pillar,
      keywords: event.keywords,
      recommendedFormat: event.recommendedFormats?.[0] || 'selecao_editorial_tematica',
      readerNeed: event.editorialNeed,
      justification: event.justification,
      requiresExternalProof: true,
      seasonalContext: {
        kind: windowInfo.kind,
        eventDate: windowInfo.eventDate,
        endDate: windowInfo.endDate,
        daysUntilEvent: windowInfo.daysUntilEvent,
        daysAfterEnd: windowInfo.daysAfterEnd,
        phase: windowInfo.phase,
        isPastEvent: windowInfo.isPastEvent,
        isActiveWindow: windowInfo.isActiveWindow,
        recommendedAdvanceDays: windowInfo.windows.discoveryDaysBefore[0],
        archiveAfterDays: windowInfo.windows.archiveAfterDays,
      },
      inventoryOverlap: overlap,
      trendProven: false,
      signalClassification: 'oportunidade_sazonal_sem_dados_de_busca',
      sources,
      availableEvidence: sources.map(s => `${s.type}: ${s.id}`),
      unknowns: [
        'volume_de_busca_real_desconhecido',
        'tendencia_nao_comprovada_por_dados_externos',
      ],
      requiresHumanReview: event.pillar === 'saude',
    });
  }

  return opportunities;
}
