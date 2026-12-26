export const practicePage = `<!doctype html>
<html lang="en">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Blackjack Advisor · Practice</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#e8faf5;background:#0c2423;font:15px system-ui}
main{max-width:940px;margin:auto;padding:20px}
header,footer,.bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
header{justify-content:space-between}h1{font-size:19px;margin:0}
section{border:1px solid #39796a;background:#105142;padding:20px;border-radius:18px;margin:18px 0}
h2{font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:#a6d9ca}
.hand{height:74px;display:flex;gap:6px}
.card{display:block;padding:6px;width:54px;font:bold 26px Arial;color:#15272a;background:white;border-radius:6px;box-shadow:0 3px #072823}
.card:nth-child(even){color:#ac2433}.card small{display:block;font:17px Arial}
button,select,.label{color:#fff;background:#153435;padding:10px;font:600 15px system-ui;border:1px solid #478a7a;border-radius:8px}
button{cursor:pointer}button:hover{background:#214b49}
#next{background:#83e0bd;color:#092e28}#state{color:#abefca;font-weight:bold}
p{line-height:1.55;color:#c6ddd9}#actions{height:44px}
@media(max-height:620px){
 main{padding:8px}section{margin:8px 0;padding:8px}h2{margin:3px 0}.hand{height:58px}
 #actions{height:42px}.card small{font-size:13px}button,select,.label{padding:7px}
}
</style>
<main>
<header><h1>Practice table</h1><span>Offline · No money</span><select id="variant" aria-label="Practice scenario"><option>Hard eleven</option><option>Soft eighteen</option><option>Pair of eights</option></select></header>
<section>
<h2>Dealer</h2><div class="hand" id="dealer"></div>
<h2>Your seat</h2><div class="hand" id="player"></div>
<h2>Seat 1</h2><div class="hand" id="other"></div>
<div class="bar" id="actions"></div>
</section>
<footer><span id="state" class="label">Betting open</span><button id="next">Deal</button><button id="reset">Fresh shoe</button></footer>
<p>Choose Manual and one other seat. While betting is open, mark the three empty rows with room for cards. Include only the upper 40 pixels of each row. Mark the betting label. Start watching, then deal a hand.</p>
<p id="result" role="status"></p>
</main>
<script>
const get = id => document.getElementById(id);
const deals = [['6','5 6','K 7','10','K 5'],['9','A 7','8 9','2','8'],['6','8 8','A 9','4','K 8']];
let current;
function row(id,ranks) {
  const el = get(id);
  el.replaceChildren();
  for(const rank of ranks) {
    const card = document.createElement('span');
    card.className = 'card';
    card.textContent = rank;
    const suit = document.createElement('small');
    suit.textContent = el.childElementCount%2?'♥':'♠';
    card.append(suit);
    el.append(card);
  }
}
function state(text,next) {
  get('state').textContent = text;
  get('next').textContent = next;
  get('actions').replaceChildren();
}
function clear() {
  current = null;
  for(const id of ['dealer','player','other']) row(id,[]);
  state('Betting open','Deal');
  get('result').textContent = '';
}
function finish(action) {
  if (action !== 'Stand') row('player',[...current[1].split(' '),current[3]]);
  row('dealer',[current[0],...current[4].split(' ')]);
  state('Dealer reveal','Clear table');
  get('result').textContent = action + ' · Observe the final cards before clearing.';
}
get('reset').onclick = clear;
get('variant').onchange = clear;
get('next').onclick = () => {
  if(current) return clear();
  current = deals[get('variant').selectedIndex];
  row('dealer',[current[0]]);
  row('player',current[1].split(' '));
  row('other',current[2].split(' '));
  state('Your turn','Clear table');
  for(const label of ['Hit','Stand','Double']) {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = () => finish(label);
    get('actions').append(button);
  }
};
</script></html>`;
