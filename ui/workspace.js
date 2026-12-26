const native = (cmd,args) => window.__TAURI__.core.invoke(cmd,args);

export function workspace() {
  $('openData').onclick = () => native('open_data').catch(e=>setText('settingsStatus',String(e)));
  const nav = [...document.querySelectorAll('nav button')];
  const shortcuts = $('quickKeys');
  const large = $('largeText');
  shortcuts.checked = localStorage.getItem('quickKeys') !== 'off';
  large.checked = localStorage.getItem('largeText') === 'true';
  document.body.classList.toggle('large',large.checked);
  large.onchange = () => {
    localStorage.setItem('largeText',String(large.checked));
    document.body.classList.toggle('large',large.checked);
  };
  shortcuts.onchange = () => localStorage.setItem('quickKeys',shortcuts.checked?'on':'off');
  for (const button of nav) button.onclick = () => {
    if (button.dataset.to === 'analytics') $('refresh').click();
    let node = $(button.dataset.to);
    if (node.hidden) node = $('library');
    if (node.tagName === 'DETAILS') node.open = true;
    node.scrollIntoView();
    for (const other of nav) other.classList.toggle('active',other===button);
  };
  const badge = $('phase');
  const color = () => badge.toggleAttribute('data-idle',badge.textContent === 'OFF');
  new MutationObserver(color).observe(badge,{childList:true});
  color();
  $('compact').onclick = async () => {
    const active = !document.body.classList.contains('compact');
    try {
      await native('compact',{active});
      document.body.classList.toggle('compact',active);
      $('compact').setAttribute('aria-pressed',String(active));
      setText('compact',active ? 'Expand' : 'Compact');
      window.scrollTo(0,0);
    } catch (e) { setText('message',String(e)); }
  };
  addEventListener('keydown',e=>{
    if (e.repeat || !shortcuts.checked || !e.altKey || document.querySelector('dialog[open]') || e.target.matches('input,select,textarea')) return;
    if (e.code === 'KeyC') $('compact').click();
    if (!document.body.classList.contains('compact') && /^Digit[1-5]$/.test(e.code)) nav[Number(e.code.at(-1))-1].click();
  });
}
