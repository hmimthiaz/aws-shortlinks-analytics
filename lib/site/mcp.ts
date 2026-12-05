import { escapeHtml } from './html.js'
import type { PageContext } from './sections.js'

interface AppSteps {
  name: string
  steps: string[]
}

const count = (value: number): string => escapeHtml(value.toLocaleString('en-US'))

function appSteps(ctx: PageContext, address: string): AppSteps[] {
  const label = ctx.html.SITE_LABEL
  const signIn = `Sign in with Google as your ${ctx.html.SITE_NAME} account and approve the app.`
  return [
    {
      name: 'Claude',
      steps: [
        'Open <strong>Customize</strong>, then <strong>Connectors</strong>.',
        'Choose <strong>Add</strong>, then <strong>Add custom connector</strong>, and paste the address.',
        `Keep <strong>OAuth</strong> as the sign-in method and connect. ${signIn}`,
      ],
    },
    {
      name: 'ChatGPT',
      steps: [
        'Open <strong>Plugins</strong>. Custom servers depend on your ChatGPT plan.',
        'Choose <strong>+</strong>, then <strong>Add custom MCP server</strong>, and paste the address under <strong>Connection</strong>.',
        'Choose <strong>OAuth</strong>, accept the warning and create it.',
        `Connect it. ${signIn}`,
      ],
    },
    {
      name: 'Claude Code',
      steps: [
        `Run this in a terminal:${codeBox(`claude mcp add --transport http ${label} ${address}`)}`,
        'In a session, run <code>/mcp</code> and pick the server.',
        `Choose to sign in. ${signIn}`,
      ],
    },
    {
      name: 'VS Code',
      steps: [
        'Run <strong>MCP: Add Server</strong> from the Command Palette.',
        `Choose <strong>HTTP</strong>, paste the address and name it <code>${label}</code>.`,
        `Trust the server when asked. ${signIn}`,
      ],
    },
    {
      name: 'Other apps',
      steps: [
        'Add a remote MCP server (<strong>HTTP</strong>, also called Streamable HTTP) with the address.',
        'Choose <strong>OAuth</strong> if the app asks how to sign in. It finds the rest on its own.',
        signIn,
      ],
    },
  ]
}

function codeBox(code: string): string {
  return `<div class="mt-2 flex items-center gap-2 rounded-xl border border-base-300 bg-base-200 pr-2">
          <pre class="min-w-0 flex-1 overflow-x-auto py-3 pl-4 text-sm"><code>${code}</code></pre>
          <button type="button" class="btn btn-ghost btn-xs shrink-0" data-copy hidden>Copy</button>
        </div>`
}

function pausedAlert(ctx: PageContext): string {
  if (!ctx.values.mcp?.paused) return ''
  return `<div role="status" class="alert alert-warning mt-6">The connector is paused right now. Your links keep working.</div>`
}

function address(value: string): string {
  return `<h2 id="address">1. Copy the address</h2>
        ${codeBox(value)}`
}

function appTabs(ctx: PageContext, value: string): string {
  const apps = appSteps(ctx, value)
  const radios = apps
    .map(
      (_, i) => `<input type="radio" name="app" id="app-${i + 1}"${i === 0 ? ' checked' : ''} />`,
    )
    .join('')
  const labels = apps
    .map(
      ({ name }, i) =>
        `<label for="app-${i + 1}" class="rounded-full px-3.5 py-1.5 text-sm font-medium">${name}</label>`,
    )
    .join('')
  const panels = apps
    .map(
      ({ name, steps }) => `<div class="app-panel">
              <h3 class="app-panel-name font-bold">${name}</h3>
              <ol class="list-decimal space-y-2 pl-5">${steps.map((step) => `<li>${step}</li>`).join('')}</ol>
            </div>`,
    )
    .join('\n            ')
  return `<h2 id="add-it">2. Add it to your app</h2>
        <div class="app-tabs relative mt-4 rounded-2xl border border-base-300 bg-white p-4 sm:p-5">
          ${radios}
          <div class="app-tablist flex w-max max-w-full gap-1 overflow-x-auto rounded-full border border-base-300 bg-base-200 p-1" data-md="skip">${labels}</div>
          <div class="app-panels mt-4">
            ${panels}
          </div>
        </div>
        <p>Apps that run inside a web page (browser-based MCP clients) are refused, because the connector only accepts requests that don't come from another website. Desktop, command-line and hosted apps work.</p>`
}

function box(title: string, items: string[]): string {
  return `<div class="rounded-2xl border border-base-300 bg-white px-5 py-4">
            <h3 class="font-bold text-base-content">${title}</h3>
            <ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>
          </div>`
}

function capabilities(ctx: PageContext): string {
  const can = [
    'Create short links',
    'List your links and look one up',
    'Change where a link goes, or pause and resume it',
    `Delete a link, and restore it within ${ctx.html.DELETED_LINK_RECOVERY_DAYS}`,
    "Show a link's clicks for the last 7 days",
    'Make a QR code file for a link',
  ]
  const cannot = [
    'Choose custom short codes',
    "See or change anyone else's links",
    'Show stats older than 7 days',
  ]
  return `<h2 id="what-it-can-do">What it does</h2>
        <div class="mt-4 grid gap-4 sm:grid-cols-2">
          ${box('It can', can)}
          ${box("It can't", cannot)}
        </div>
        <p>The <a href="${ctx.html.APP_URL}">app</a> does the rest.</p>`
}

function fairUse(ctx: PageContext): string {
  const l = ctx.values.limits
  const rows: [string, number][] = [
    ['Calls per minute', l.mcpCallsPerMemberPerMinute],
    ['Calls per hour', l.mcpCallsPerMemberPerHour],
    ['Calls per day', l.mcpCallsPerMemberPerDay],
    ['Click stats calls per day', l.mcpStatsCallsPerMemberPerDay],
    ['Connected apps', l.mcpConnectionsPerMember],
    ['New links per day', l.linksPerUserPerDay],
    ['Link safety checks per day', l.linkChecksPerMemberPerDay],
  ]
  const body = rows
    .map(([label, value]) => `<tr><th scope="row">${label}</th><td>${count(value)}</td></tr>`)
    .join('')
  return `<h2 id="fair-use">Limits</h2>
        <div class="mt-4 overflow-x-auto rounded-xl border border-base-300">
          <table class="table">
            <thead><tr><th scope="col">Limit</th><th scope="col">Per member</th></tr></thead>
            <tbody>${body}</tbody>
          </table>
        </div>
        <p>The same limits apply to everyone. Disconnect an app any time from Account → Connected apps in the <a href="${ctx.html.APP_URL}">app</a>.</p>
        <p>It's for personal use through an AI app: no bulk automation or scraping. Abuse leads to losing access.</p>`
}

function privacy(): string {
  return `<h2 id="privacy">Privacy</h2>
        <p>For each connected app we keep a hash of its tokens (never the tokens themselves), the app's name and domain, and when it was connected and last used. We don't keep IP addresses.</p>
        <p>Blocking or deleting an account disconnects all its apps. More in the <a href="/privacy">privacy policy</a>.</p>`
}

export function renderMcpPage(ctx: PageContext): string {
  const { mcp } = ctx.values
  if (!mcp) throw new Error('mcp.html needs MCP to be published')
  const mcpAddress = escapeHtml(`https://${mcp.host}/mcp`)
  const site = ctx.html.SITE_NAME
  return `<section class="mx-auto mb-20 max-w-6xl px-4 pt-16">
      <div class="mx-auto max-w-3xl">
        <p class="text-sm font-semibold uppercase tracking-widest text-base-content/50">AI apps</p>
        <h1 class="mt-2 text-4xl font-extrabold tracking-tight text-balance sm:text-5xl">Use ${site} from your AI app</h1>
        ${pausedAlert(ctx)}
        <div class="legal mt-6">
        <p class="text-lg">Connect your AI app to your ${site} account to create links, manage them and see clicks from the last 7 days. It only sees your own links, and new links get the same safety checks as in the app.</p>
        ${address(mcpAddress)}
        ${appTabs(ctx, mcpAddress)}
        ${capabilities(ctx)}
        ${fairUse(ctx)}
        ${privacy()}
        </div>
      </div>
      <p class="sr-only" role="status" data-copy-status></p>
    </section>
    <script src="/site/assets/copy.js" defer></script>`
}

export function renderTermsMcp(ctx: PageContext): string {
  if (!ctx.values.mcp) return ''
  return `<p>You may use ${ctx.html.SITE_NAME} through an AI app for your own links. The limits on the <a href="/mcp#fair-use">AI apps page</a> apply to everyone.</p>`
}

export function renderPrivacyMcp(ctx: PageContext): string {
  if (!ctx.values.mcp) return ''
  return `<h2 id="ai-apps">AI apps</h2>
          <p>When you connect an AI app, we keep hashed tokens, the app's name and domain, and when it was connected and last used. We do not keep IP addresses. You can disconnect an app in Account. Blocking or deleting an account disconnects every app.</p>`
}
