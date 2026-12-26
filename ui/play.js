const $ = (id) => document.getElementById(id);

/** Resolve an element or ID to the page node targeted by a display update. */
function el(node) { return typeof node === 'string' ? $(node) : node; }
function setText(node, s) {
  const n = el(node);
  if (n && n.textContent !== s) n.textContent = s;
  return n;
}
function setHTML(node, s) {
  const n = el(node);
  if (n && n.innerHTML !== s) n.innerHTML = s;
  return n;
}
const RANKS = ['A','2','3','4','5','6','7','8','9','T','J','Q','K'];
/** Convert the internal ten rank to its printed label for card displays. */
const rankLabel = (r) => (r === 'T' ? '10' : r);
const PLAY_LABEL = { hit: 'HIT', stand: 'STAND', double: 'DOUBLE', split: 'SPLIT',
                     surrender: 'SURRENDER', bust: 'BUST' };

/** Return a short explanation of the recommended play using the decision margin. */
function playReason(p) {
  if (p.action === 'bust') return 'over 21 — the hand is done';
  if (p.isBlackjack) return 'Pays ' + (p.payout || '3:2') + ' · no decision';
  const m = p.margin || 0;
  return m < 0.005
    ? `barely better than the alternative (+${(m * 100).toFixed(2)}% of your bet) — close call`
    : `beats the next-best action by ${(m * 100).toFixed(1)}% of your bet`;
}

$('playrow').innerHTML = `
    <div id="playaction">—</div>
    <div>
      <div id="playwhy" class="muted"></div>
      <div id="playev"></div>
    </div>
`;

/** Update the action panel from the current recommendation, or hide it without one. */
function renderPlay(p) {
  const row = $('playrow');
  if (!p) { row.style.display = 'none'; return; }
  row.style.display = 'flex';

  if (p.thinking || !p.action) {
    setText($('playaction'), '…');
    $('playaction').className = 'p-thinking';
    setText($('playwhy'), 'Evaluating visible cards…');
    setText($('playev'), '');
    return;
  }

  setText($('playaction'), p.isBlackjack ? 'BLACKJACK' : (PLAY_LABEL[p.action] || p.action));
  $('playaction').className = p.isBlackjack ? 'p-bj' : 'p-' + p.action;

  setText($('playwhy'), playReason(p) + ' · Hand EV in units' + (p.splitModel ? ' · ' + p.splitModel : ''));

  setHTML('playev', Object.entries(p.ev)
    .sort((a, b) => b[1] - a[1])
    .map(([a, v]) => `<span class="evitem${a === p.action ? ' best' : ''}">` +
                     `${PLAY_LABEL[a] || a} ${v >= 0 ? '+' : ''}${v.toFixed(3)}</span>`)
    .join(''));
}
