// Runs before the engine, and in any web view, so a phone that is too old gets a sentence instead of a blank screen.
(function () {
  var v = /Chrome\/(\d+)/.exec(navigator.userAgent)
  window.onerror = function (m) { phone.failed(String(m)) }
  if (!v || Number(v[1]) < 111 || typeof WebAssembly === 'undefined') { phone.failed('Update "Android System WebView" in the Play Store, then open Fiducial again. This phone has version ' + (v ? v[1] : 'unknown') + ' and Fiducial needs 111 or newer.'); return }
  var s = document.createElement('script'); s.type = 'module'; s.src = '/main.js'; s.onerror = function () { phone.failed('Part of the app is missing. Install it again.') }; document.head.appendChild(s)
})()
