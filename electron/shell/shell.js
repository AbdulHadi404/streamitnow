const tabsEl = document.getElementById('tabs')
const svg = d => `<svg viewBox="0 0 24 24">${d}</svg>`
const ICONS = {
  logo: '<svg viewBox="0 0 24 24" class="logo"><rect x="2" y="2" width="20" height="20" rx="6" class="tile"/><path d="M9.8 8v8a.6.6 0 0 0 .9.52l6.4-4a.6.6 0 0 0 0-1.04l-6.4-4A.6.6 0 0 0 9.8 8z" fill="#0b0c12" stroke="none"/></svg>',
  pin: svg('<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>'),
  audio: svg('<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>'),
  warn: svg('<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>'),
  close: svg('<path d="M18 6 6 18M6 6l12 12"/>'),
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

window.shell.onState(state => {
  document.body.classList.toggle('fullscreen', state.fullscreen)
  tabsEl.innerHTML = state.tabs.map(t => `
    <div class="tab ${t.id === state.active ? 'active' : ''} ${t.crashed ? 'crashed' : ''} ${t.pinned ? 'pinned' : ''}" data-id="${t.id}" title="${esc(t.title)}${t.pinned ? ' (pinned)' : ''}">
      <span class="ic">${t.crashed ? ICONS.warn : t.loading ? '<span class="spinner"></span>' : t.audible ? ICONS.audio : t.pinned ? ICONS.pin : ICONS.logo}</span>
      <span class="title">${esc(t.title)}</span>
      ${t.pinned ? '' : `<button class="close" data-close title="Close tab (⌘W)">${ICONS.close}</button>`}
    </div>`).join('')
})

tabsEl.addEventListener('mousedown', e => {
  const tab = e.target.closest('.tab')
  if (!tab) return
  if (e.button === 1) return window.shell.closeTab(tab.dataset.id) // middle click
  if (e.button === 0 && !e.target.closest('[data-close]')) window.shell.activate(tab.dataset.id)
})
tabsEl.addEventListener('contextmenu', e => {
  const tab = e.target.closest('.tab')
  if (!tab) return
  e.preventDefault()
  window.shell.menu(tab.dataset.id)
})
tabsEl.addEventListener('click', e => {
  const close = e.target.closest('[data-close]')
  if (close) window.shell.closeTab(close.closest('.tab').dataset.id)
})
document.getElementById('new').onclick = () => window.shell.newTab()
window.shell.ready()
