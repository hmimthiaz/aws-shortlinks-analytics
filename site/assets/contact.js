;(function () {
  'use strict'

  var form = document.getElementById('contact-form')
  if (!form) return

  var endpoint = form.dataset.endpoint
  var siteKey = form.dataset.siteKey
  var domain = form.dataset.domain
  if (!endpoint || !siteKey || !domain) return

  var EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  var SHORT_LINK_PATTERN = new RegExp(
    '^(https?://)?(www\\.)?' + domain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/[A-Za-z0-9_-]+$',
    'i',
  )
  var HAS_LIMITS = [
    'nameMax',
    'emailMax',
    'messageMin',
    'messageMax',
    'errorTopic',
    'errorName',
    'errorEmail',
    'errorMessage',
  ].every(function (key) {
    return form.dataset[key]
  })
  var NAME_MAX = Number(form.dataset.nameMax)
  var EMAIL_MAX = Number(form.dataset.emailMax)
  var MESSAGE_MIN = Number(form.dataset.messageMin)
  var MESSAGE_MAX = Number(form.dataset.messageMax)
  var COUNTER_MAX = ' / ' + MESSAGE_MAX.toLocaleString('en-US')
  var MESSAGES = {
    topic: form.dataset.errorTopic,
    name: form.dataset.errorName,
    email: form.dataset.errorEmail,
    message: form.dataset.errorMessage,
    shortLink: 'Enter a short link on ' + domain + ', like ' + domain + '/k7f2qax.',
  }
  var FAILED = "We couldn't send that. Please try again."
  var PAUSED = 'Messages are paused, try again later.'
  var RETRY_DELAY_MS = 3000
  var FIELDS = ['topic', 'shortLink', 'name', 'email', 'message']

  var button = form.querySelector('button[type="submit"]')
  var buttonLabel = button.lastChild
  var idleLabel = buttonLabel.nodeValue
  var formError = form.querySelector('[data-form-error]')
  var counter = form.querySelector('[data-counter]')
  var submissionId = null
  var idPayload = null

  var recaptcha = document.createElement('script')
  recaptcha.src =
    'https://www.google.com/recaptcha/enterprise.js?render=' + encodeURIComponent(siteKey)
  recaptcha.async = true
  document.head.appendChild(recaptcha)

  function control(name) {
    return form.elements.namedItem(name)
  }

  function focusTarget(name) {
    if (name === 'topic') return form.querySelector('input[name="topic"]')
    return control(name)
  }

  function wrapper(name) {
    var target = focusTarget(name)
    return name === 'topic' ? target.closest('fieldset') : target.parentElement
  }

  function readValues() {
    var checked = form.querySelector('input[name="topic"]:checked')
    return {
      topic: checked ? checked.value : '',
      name: control('name').value.trim(),
      email: control('email').value.trim(),
      message: control('message').value.trim(),
      shortLink: control('shortLink').value.trim(),
      hp_note: control('hp_note').value,
    }
  }

  function validate(values) {
    var errors = {}
    if (!HAS_LIMITS) return errors
    if (!values.topic) errors.topic = MESSAGES.topic
    if (values.name.length < 1 || values.name.length > NAME_MAX) errors.name = MESSAGES.name
    if (values.email.length > EMAIL_MAX || !EMAIL_PATTERN.test(values.email)) {
      errors.email = MESSAGES.email
    }
    if (values.message.length < MESSAGE_MIN || values.message.length > MESSAGE_MAX) {
      errors.message = MESSAGES.message
    }
    if (values.topic === 'harm' && !SHORT_LINK_PATTERN.test(values.shortLink)) {
      errors.shortLink = MESSAGES.shortLink
    }
    return errors
  }

  function clearErrors() {
    FIELDS.forEach(function (name) {
      wrapper(name).classList.remove('has-error')
      var target = control(name)
      if (target && target.removeAttribute) target.removeAttribute('aria-invalid')
      var slot = form.querySelector('[data-error-for="' + name + '"]')
      if (slot) slot.textContent = ''
    })
    formError.textContent = ''
    formError.classList.add('hidden')
  }

  function showFormError(text, email) {
    formError.textContent = text
    if (email) {
      formError.appendChild(document.createTextNode(' You can also email '))
      var link = document.createElement('a')
      link.className = 'link'
      link.href = 'mailto:' + email
      link.textContent = email
      formError.appendChild(link)
      formError.appendChild(document.createTextNode('.'))
    }
    formError.classList.remove('hidden')
  }

  function showErrors(errors) {
    var first = null
    var loose = []
    FIELDS.forEach(function (name) {
      if (!errors[name]) return
      wrapper(name).classList.add('has-error')
      var slot = form.querySelector('[data-error-for="' + name + '"]')
      if (slot) slot.textContent = errors[name]
      else loose.push(errors[name])
      if (name === 'topic') {
        form.querySelectorAll('input[name="topic"]').forEach(function (radio) {
          radio.setAttribute('aria-invalid', 'true')
        })
      } else {
        control(name).setAttribute('aria-invalid', 'true')
      }
      if (!first) first = focusTarget(name)
    })
    if (loose.length) showFormError(loose.join(' '))
    if (first) first.focus()
    return first !== null
  }

  function setSending(sending) {
    button.disabled = sending
    buttonLabel.nodeValue = sending ? 'Sending…' : idleLabel
  }

  function getToken() {
    return new Promise(function (resolve, reject) {
      var enterprise = window.grecaptcha && window.grecaptcha.enterprise
      if (!enterprise) {
        reject(new Error('reCAPTCHA did not load'))
        return
      }
      enterprise.ready(function () {
        enterprise.execute(siteKey, { action: 'contact' }).then(resolve, reject)
      })
    })
  }

  function sha256Hex(text) {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(function (digest) {
      return Array.from(new Uint8Array(digest), function (byte) {
        return byte.toString(16).padStart(2, '0')
      }).join('')
    })
  }

  function post(values, token) {
    var payload = {
      submissionId: submissionId,
      token: token,
      topic: values.topic,
      name: values.name,
      email: values.email,
      message: values.message,
      hp_note: values.hp_note,
    }
    if (values.topic === 'harm') payload.shortLink = values.shortLink
    var body = JSON.stringify(payload)
    return sha256Hex(body).then(function (hash) {
      return fetch(endpoint, {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        headers: { 'content-type': 'application/json', 'x-amz-content-sha256': hash },
        body: body,
      })
    })
  }

  function readJson(response) {
    return response.json().catch(function () {
      return {}
    })
  }

  function wait(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms)
    })
  }

  function send(values, retried) {
    return getToken()
      .then(function (token) {
        return post(values, token)
      })
      .then(function (response) {
        return readJson(response).then(function (answer) {
          if (response.status === 409 && answer.error === 'in_progress' && !retried) {
            return wait(RETRY_DELAY_MS).then(function () {
              return send(values, true)
            })
          }
          return { status: response.status, answer: answer }
        })
      })
  }

  function handle(result) {
    var status = result.status
    var answer = result.answer
    if (status === 200) {
      submissionId = null
      idPayload = null
      document.body.classList.add('is-sent')
      var heading = document.querySelector('.sent h2')
      heading.setAttribute('tabindex', '-1')
      heading.focus()
      return
    }
    setSending(false)
    if (status === 400 && answer.error === 'invalid_fields' && answer.fields) {
      var errors = {}
      FIELDS.forEach(function (name) {
        if (typeof answer.fields[name] === 'string') errors[name] = answer.fields[name]
      })
      if (showErrors(errors)) return
    }
    if (status === 503 && answer.error === 'paused') {
      var email = typeof answer.contactEmail === 'string' ? answer.contactEmail : ''
      showFormError(PAUSED, EMAIL_PATTERN.test(email) ? email : '')
      return
    }
    showFormError(FAILED)
  }

  function fail() {
    setSending(false)
    showFormError(FAILED)
  }

  if (HAS_LIMITS) {
    control('message').addEventListener('input', function (event) {
      counter.textContent = event.target.value.length.toLocaleString('en-US') + COUNTER_MAX
    })
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault()
    if (button.disabled) return
    clearErrors()
    var values = readValues()
    if (showErrors(validate(values))) return

    var payload = JSON.stringify({
      topic: values.topic,
      name: values.name,
      email: values.email,
      message: values.message,
      shortLink: values.topic === 'harm' ? values.shortLink : '',
    })
    if (payload !== idPayload) {
      submissionId = crypto.randomUUID()
      idPayload = payload
    }

    setSending(true)
    send(values, false).then(handle, fail)
  })
  button.disabled = false
})()
