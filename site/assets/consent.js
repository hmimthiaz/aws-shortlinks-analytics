;(function () {
  'use strict'

  var STORAGE_KEY = 'consent-analytics'
  var script = document.currentScript
  var gaId = script && script.dataset.gaId
  if (!gaId) return

  window.dataLayer = window.dataLayer || []
  function gtag() {
    window.dataLayer.push(arguments)
  }

  function readChoice() {
    try {
      return window.localStorage.getItem(STORAGE_KEY)
    } catch (error) {
      return null
    }
  }

  function saveChoice(choice) {
    try {
      window.localStorage.setItem(STORAGE_KEY, choice)
    } catch (error) {
      // Storage unavailable (private mode): the choice lasts for this page only.
    }
  }

  gtag('consent', 'default', {
    analytics_storage: 'denied',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
  })
  if (readChoice() === 'granted') {
    gtag('consent', 'update', { analytics_storage: 'granted' })
  }

  var library = document.createElement('script')
  library.async = true
  library.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(gaId)
  document.head.appendChild(library)
  gtag('js', new Date())
  gtag('config', gaId)

  var banner = null

  function clearAnalyticsCookies() {
    var labels = window.location.hostname.split('.')
    var domains = ['']
    for (var i = 0; i < labels.length - 1; i++) {
      var domain = labels.slice(i).join('.')
      domains.push('; domain=' + domain, '; domain=.' + domain)
    }
    document.cookie.split(';').forEach(function (pair) {
      var name = pair.split('=')[0].trim()
      if (name.indexOf('_ga') !== 0) return
      domains.forEach(function (domain) {
        document.cookie = name + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + domain
      })
    })
  }

  function choose(choice) {
    saveChoice(choice)
    if (choice === 'granted') {
      gtag('consent', 'update', { analytics_storage: 'granted' })
    } else {
      gtag('consent', 'update', { analytics_storage: 'denied' })
      clearAnalyticsCookies()
    }
    if (banner) {
      banner.remove()
      banner = null
    }
  }

  function button(label, choice) {
    var element = document.createElement('button')
    element.type = 'button'
    element.textContent = label
    element.addEventListener('click', function () {
      choose(choice)
    })
    return element
  }

  function showBanner() {
    if (banner) return
    banner = document.createElement('div')
    banner.className = 'consent'
    banner.setAttribute('role', 'region')
    banner.setAttribute('aria-label', 'Cookie consent')

    var text = document.createElement('p')
    text.append('We use Google Analytics cookies to see how this site is used, only if you agree. ')
    var more = document.createElement('a')
    more.href = '/privacy'
    more.textContent = 'Privacy'
    text.append(more)

    var actions = document.createElement('div')
    actions.className = 'consent-actions'
    actions.append(button('Reject', 'denied'), button('Accept', 'granted'))

    banner.append(text, actions)
    document.body.append(banner)
  }

  function start() {
    document.querySelectorAll('[data-cookie-settings]').forEach(function (element) {
      element.addEventListener('click', showBanner)
    })
    var stored = readChoice()
    if (stored !== 'granted' && stored !== 'denied') showBanner()
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start)
  } else {
    start()
  }
})()
