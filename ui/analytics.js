import { display } from './state.js';

const item = (tag,text) => setText(document.createElement(tag),text);
const percent = n => n == null ? '—' : (n*100).toFixed(1)+'%';

function render(r) {
  const metrics = [
    ['Mean penetration',percent(r.mean),r.complete+' complete'],
    ['Median penetration',percent(r.median),r.incomplete+' incomplete'],
    ['Seconds per round',r.seconds?.toFixed(1) ?? '—',r.rounds+' timed rounds'],
    ['Rounds per hour',r.hour?.toFixed(1) ?? '—',r.rounds+' timed rounds'],
  ];
  $('metrics').replaceChildren(...metrics.map(([label,value,sample])=>{
    const tile = document.createElement('div');
    tile.append(item('span',label),item('strong',value),item('small',sample));
    return tile;
  }));
  const peak = Math.max(1,...r.bins);
  $('distribution').replaceChildren(...r.bins.map((count,i)=>{
    const col = document.createElement('div'), bar = document.createElement('i');
    bar.style.height = (count*70/peak+2)+'px';
    col.title = (i*10)+'–'+(i*10+10)+'% · '+count+' shoes';
    col.append(item('span',count),bar,item('small',(i*10)+'%'));
    return col;
  }));
  const lines = [
    r.sessions+' recorded sessions · '+r.missing+' undated or unreadable records excluded',
    r.bets+' wagers · '+r.unresolved+' without a reconciled outcome',
    ...r.money.map(m=>m.currency+' · reconciled net '+display(m.net)+' over '+m.n+' wagers'),
    'Shadow · '+r.shadow+' sessions · '+r.hypothetical+' hypothetical decisions',
    ...(r.quality.length ? r.quality.map(q=>q.seat+' · '+percent(q.missed/q.reads)+' uncertain ('+q.missed+'/'+q.reads+' reads)') : ['No seat samples yet']),
  ];
  $('outcomes').replaceChildren(...lines.map(text=>item('p',text)));
  $('changes').replaceChildren(...r.changes.reverse().map(c=>item('li',new Date(c.at).toLocaleString()+' · '+c.name+' · '+c.label)));
}

export function analytics(call) {
  const now = new Date();
  $('date').value = new Date(+now-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
  let revision = 0;
  async function refresh(format) {
    const host = $('folder').value, rev = ++revision;
    $('analytics').hidden = !host;
    if (!host) return;
    const table = $('filterTable').value;
    $('date').disabled = $('period').value === 'all';
    try {
      const result = await call('report',{host,filters:{table,period:$('period').value,date:$('date').value,format}});
      if (host !== $('folder').value || revision !== rev) return;
      if (format) return setText('exported','Saved '+result);
      $('filterTable').replaceChildren(new Option('All tables',''),...result.tables.map(t=>new Option(t,t)));
      $('filterTable').value = table;
      render(result);
    } catch (error) { setText('exported',error.message); }
  }
  for (const id of ['filterTable','period','date','refresh']) $(id)[id==='refresh'?'onclick':'onchange'] = () => refresh();
  for (const id of ['csv','json']) $(id).onclick = () => refresh(id);
  return () => {
    $('filterTable').value = '';
    setText('exported','');
    refresh();
  };
}
