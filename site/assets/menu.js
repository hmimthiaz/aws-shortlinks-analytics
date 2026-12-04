;(function () {
  'use strict'

  // The phone menu is a daisyUI focus dropdown: it stays open while focus is inside it.
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return
    var active = document.activeElement
    if (active && active.closest('.dropdown')) active.blur()
  })
})()
