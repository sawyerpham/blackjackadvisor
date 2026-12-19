import { fromRoot } from './util/paths.js';

let local = {};
try { local = (await import('../local.config.js')).default || {}; } catch {}

export const config = {
  tableUrl: process.env.TABLE_URL || local.tableUrl || '',
  allowWs: process.env.ALLOW_WS || local.allowWs || '',
  ignoreWs: process.env.IGNORE_WS || local.ignoreWs || '/ws/chat/|/video/',

  decks: 8,

  minBet: 1_000,
  maxBet: 10_000_000,
  displayDivisor: 100,
  backBetMin: 1,

  advantagePerUnit: 0.0025,
  betCap: 12,

  sitAdvantage: 0.005,
  leaveAdvantage: 0.000,
  minCardsToSit: 25,

  windowMonitor: process.env.WINDOW_MONITOR || local.windowMonitor || 'secondary',

  expectedCutCard: 214,

  sessionLog: true,
  logDir: fromRoot('data'),

  rules: {
    decks: 8,
    hitSoft17: false,
    blackjackPays: 1.5,
    allowDoubleDown: true,
    doubleDownRestriction: 'any',
    doubleAfterSplit: false,
    lateSurrender: false,
    maxSplits: 1,
    allowResplitAces: false,
    allowDrawAfterSplitAces: false,
    dealerPeeks: true,
  },

  port: Number(process.env.PORT) || 8080,
};

export default config;
