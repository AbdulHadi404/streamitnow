const tabsEl = document.getElementById('tabs')
const svg = d => `<svg viewBox="0 0 24 24">${d}</svg>`
const ICONS = {
  logo: '<svg viewBox="0 0 24 24" class="logo"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8b7bff"/><stop offset="1" stop-color="#2fd6c4"/></linearGradient></defs><path class="hex" d="M12 1.8 2.8 7v10L12 22.2l9.2-5.2V7z"/><path d="M10 8.4v7.2a.6.6 0 0 0 .9.5l6-3.6a.6.6 0 0 0 0-1l-6-3.6a.6.6 0 0 0-.9.5z" fill="#0b0c12" stroke="none"/></svg>',
  audio: svg('<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>'),
  warn: svg('<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>'),
  close: svg('<path d="M18 6 6 18M6 6l12 12"/>'),
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

window.shell.onState(state => {
  document.body.classList.toggle('fullscreen', state.fullscreen)
  tabsEl.innerHTML = state.tabs.map(t => `
    <div class="tab ${t.id === state.active ? 'active' : ''} ${t.crashed ? 'crashed' : ''}" data-id="${t.id}" title="${esc(t.title)}">
      <span class="ic">${t.crashed ? ICONS.warn : t.loading ? '<span class="spinner"></span>' : t.audible ? ICONS.audio : ICONS.logo}</span>
      <span class="title">${esc(t.title)}</span>
      <button class="close" data-close title="Close tab (⌘W)">${ICONS.close}</button>
    </div>`).join('')
})

tabsEl.addEventListener('mousedown', e => {
  const tab = e.target.closest('.tab')
  if (!tab) return
  if (e.button === 1) return window.shell.closeTab(tab.dataset.id) // middle click
  if (e.button === 0 && !e.target.closest('[data-close]')) window.shell.activate(tab.dataset.id)
})
tabsEl.addEventListener('click', e => {
  const close = e.target.closest('[data-close]')
  if (close) window.shell.closeTab(close.closest('.tab').dataset.id)
})
document.getElementById('new').onclick = () => window.shell.newTab()
window.shell.ready()
