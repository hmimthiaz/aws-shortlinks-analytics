;(function () {
  'use strict'

  var COPIED = 'Copied'
  var PRESS = 'Press ⌘C / Ctrl+C'
  var RESET_MS = 2000
  var status = document.querySelector('[data-copy-status]')

  function select(node) {
    var range = document.createRange()
    range.selectNodeContents(node)
    var selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
  }

  document.querySelectorAll('[data-copy]').forEach(function (button) {
    var code = button.parentElement.querySelector('code')
    var idle = button.textContent
    var timer = null

    function show(text) {
      button.textContent = text
      if (status) status.textContent = text
      clearTimeout(timer)
      timer = setTimeout(function () {
        button.textContent = idle
        if (status) status.textContent = ''
      }, RESET_MS)
    }

    function selectByHand() {
      select(code)
      show(PRESS)
    }

    button.addEventListener('click', function () {
      var clipboard = navigator.clipboard
      if (!clipboard || !clipboard.writeText) {
        selectByHand()
        return
      }
      clipboard.writeText(code.textContent).then(function () {
        show(COPIED)
      }, selectByHand)
    })
    button.hidden = false
  })
})()
