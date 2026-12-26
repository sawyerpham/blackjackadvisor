import solver from './wasm.js';

const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10'];

/** Validate a pooled rank and return its zero-based shoe index. */
function index(rank) {
  const i = ranks.indexOf(rank);
  if (i < 0) throw new RangeError('Invalid card rank');
  return i;
}

/** Compute the low and playable totals once for action eligibility and recursive evaluation. */
function hand(player) {
  const low = player.reduce((sum, card) => sum + index(card) + 1, 0);
  const ace = player.includes('A');
  const soft = ace && low <= 11;
  return { low, ace, soft, total: soft ? low + 10 : low };
}

/** Check whether this hand qualifies for doubling under the table restriction. */
function canDouble({ total, soft }, rule) {
  if (rule === 'any') return true;
  if (soft) return rule === 'hard9to11AndSoft';
  return total >= (rule === 'hard10or11' ? 10 : 9) && total <= 11;
}

/** List the actions offered for these cards, table rules and previous splits. */
export function availableActions(player, rules, splits = 0) {
  const actions = ['stand', 'hit'];
  if (player.length !== 2) return actions;
  if (rules.allowDoubleDown && canDouble(hand(player), rules.doubleDownRestriction)) actions.push('double');
  if (player[0] === player[1] && splits < rules.maxSplits) actions.push('split');
  if (rules.lateSurrender) actions.push('surrender');
  return actions;
}

/** Price each legal move against the remaining shoe and return the best action, values and natural flag. */
export function evaluate(player, dealerUp, shoe, rules, splits = 0) {
  if (!Array.isArray(shoe) || shoe.length !== 10 ||
      !shoe.every(n => Number.isInteger(n) && n >= 0 && n <= 128)) throw new RangeError('Invalid shoe');
  const up = index(dealerUp);
  const { low, ace, total } = hand(player);
  if (player.length === 2 && total === 21) {
    return { best: 'stand', ev: { stand: rules.blackjackPays }, isBlackjack: true };
  }
  const left = shoe.reduce((n, count) => n + count, 0);
  const hole = up === 0 ? 9 : up === 9 ? 0 : -1;
  const p = rules.dealerPeeks && hole >= 0 && left ? shoe[hole] / left : 0;
  const afterPeek = value => (1 - p) * value - p;
  for (let i = 0; i < shoe.length; i++) solver.count(i, shoe[i]);
  solver.start(up, rules.hitSoft17, p > 0 ? hole : -1, rules.doubleAfterSplit,
    rules.allowResplitAces, rules.allowDrawAfterSplitAces);

  const actions = availableActions(player, rules, splits);
  const ev = { stand: solver.stand(total, left), hit: solver.hit(low, ace, left, false) };
  if (actions.includes('double')) ev.double = afterPeek(solver.hit(low, ace, left, true));
  if (actions.includes('split')) ev.split = afterPeek(solver.split(index(player[0]), left, rules.maxSplits - splits - 1));
  if (actions.includes('surrender')) ev.surrender = -0.5;
  const best = actions.reduce((a, b) => ev[b] > ev[a] ? b : a);
  return { best, ev, isBlackjack: false };
}
