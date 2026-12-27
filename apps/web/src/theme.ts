const night = matchMedia('(prefers-color-scheme: dark)')
/** The app is dark unless the person asks for light, or for whatever the system uses. */
export function applyTheme() {
  const t = localStorage.theme, dark = t === 'light' ? false : t === 'auto' ? night.matches : true
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#191b1f' : '#f9f9fa')
  dispatchEvent(new Event('fiducial-theme'))
}
night.addEventListener('change', applyTheme)
