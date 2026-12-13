const tabsEl = document.getElementById('tabs')
const svg = d => `<svg viewBox="0 0 24 24">${d}</svg>`
const ICONS = {
  logo: '<svg viewBox="0 0 24 24" class="logo"><path d="M8.39 5.07Q8.39 3.61 9.65 4.34L21.72 11.27Q22.98 12 21.72 12.73L9.65 19.66Q8.39 20.39 8.39 18.93ZM4.19 6.53Q4.19 5.98 4.74 5.98L6.2 5.98Q6.75 5.98 6.75 6.53L6.75 7.99Q6.75 8.53 6.2 8.53L4.74 8.53Q4.19 8.53 4.19 7.99ZM4.19 11.27Q4.19 10.72 4.74 10.72L6.2 10.72Q6.75 10.72 6.75 11.27L6.75 12.73Q6.75 13.28 6.2 13.28L4.74 13.28Q4.19 13.28 4.19 12.73ZM4.19 16.01Q4.19 15.47 4.74 15.47L6.2 15.47Q6.75 15.47 6.75 16.01L6.75 17.47Q6.75 18.02 6.2 18.02L4.74 18.02Q4.19 18.02 4.19 17.47ZM1 9.1Q1 8.63 1.48 8.63L2.53 8.63Q3.01 8.63 3.01 9.1L3.01 10.16Q3.01 10.63 2.53 10.63L1.48 10.63Q1 10.63 1 10.16ZM1 13.84Q1 13.37 1.48 13.37L2.53 13.37Q3.01 13.37 3.01 13.84L3.01 14.9Q3.01 15.37 2.53 15.37L1.48 15.37Q1 15.37 1 14.9Z"/></svg>',
  pin: svg('<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>'),
  audio: svg('<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>'),
  warn: svg('<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>'),
  close: svg('<path d="M18 6 6 18M6 6l12 12"/>'),
}
// macOS draws the window buttons over the left end of the strip; other systems keep a title bar.
const IS_MAC = window.shell.platform === 'darwin'
const MOD = IS_MAC ? '⌘' : 'Ctrl+'
document.body.classList.add(IS_MAC ? 'mac' : 'other')
document.getElementById('new').title = `New tab (${MOD}T)`
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

window.shell.onState(state => {
  document.body.classList.toggle('fullscreen', state.fullscreen)
  tabsEl.innerHTML = state.tabs.map(t => `
    <div class="tab ${t.id === state.active ? 'active' : ''} ${t.crashed ? 'crashed' : ''} ${t.pinned ? 'pinned' : ''}" data-id="${t.id}" title="${esc(t.title)}${t.pinned ? ' (pinned)' : ''}">
      <span class="ic">${t.crashed ? ICONS.warn : t.loading ? '<span class="spinner"></span>' : t.audible ? ICONS.audio : t.pinned ? ICONS.pin : ICONS.logo}</span>
      <span class="title">${esc(t.title)}</span>
      ${t.pinned ? '' : `<button class="close" data-close title="Close tab (${MOD}W)">${ICONS.close}</button>`}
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
