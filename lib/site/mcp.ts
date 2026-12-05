import { escapeHtml } from './html.js'
import type { PageContext } from './sections.js'

interface AppSteps {
  name: string
  steps: string[]
}

const count = (value: number): string => escapeHtml(value.toLocaleString('en-US'))

function appSteps(ctx: PageContext, address: string): AppSteps[] {
  const site = ctx.html.SITE_NAME
  const label = ctx.html.SITE_LABEL
  const signIn = `Sign in with Google as your ${site} account and approve the app.`
  return [
    {
      name: 'Claude',
      steps: [
        'Open <strong>Customize</strong>, then <strong>Connectors</strong>.',
        'Choose <strong>Add</strong>, then <strong>Add custom connector</strong>, paste the address and continue.',
        `Keep <strong>OAuth</strong> as the sign-in method, then connect. ${signIn}`,
      ],
    },
    {
      name: 'ChatGPT',
      steps: [
        'Open <strong>Plugins</strong> (custom servers depend on your ChatGPT plan).',
        'Choose <strong>+</strong>, then <strong>Add custom MCP server</strong>, and paste the address under Connection.',
        'Choose OAuth for authentication, accept the warning and create it.',
        `Connect it. ${signIn}`,
      ],
    },
    {
      name: 'Cursor',
      steps: [
        'Open the MCP settings and add a new server.',
        `Or add it to <code>mcp.json</code>: <code>"${label}": { "url": "${address}" }</code>.`,
        `Choose the sign-in prompt next to the server. ${signIn}`,
      ],
    },
    {
      name: 'VS Code',
      steps: [
        'Run <strong>MCP: Add Server</strong> from the Command Palette.',
        `Choose <strong>HTTP</strong>, paste the address and give it an ID such as <code>${label}</code>.`,
        `Trust the server when asked. ${signIn}`,
      ],
    },
    {
      name: 'Claude Code',
      steps: [
        `Run <code>claude mcp add --transport http ${label} ${address}</code>.`,
        'In a session, run <code>/mcp</code> and pick the server.',
        `Choose sign in. ${signIn}`,
      ],
    },
    {
      name: 'Any app that supports MCP with sign-in',
      steps: [
        'Add a remote MCP server (HTTP, also called Streamable HTTP) with the address.',
        'Choose OAuth if the app asks how to sign in; it finds the rest on its own.',
        signIn,
      ],
    },
  ]
}

function pausedAlert(ctx: PageContext): string {
  if (!ctx.values.mcp?.paused) return ''
  return `<div role="status" class="alert alert-warning mt-6">The connector is paused right now. Your links keep working.</div>`
}

function setup(ctx: PageContext, address: string): string {
  const apps = appSteps(ctx, address)
    .map(
      ({ name, steps }) => `<div class="card-soft p-5">
            <h3 class="font-bold">${name}</h3>
            <ol class="mt-2 list-decimal space-y-1 pl-5 text-sm text-base-content/75">${steps.map((step) => `<li>${step}</li>`).join('')}</ol>
          </div>`,
    )
    .join('\n          ')
  return `<h2 id="add-it">Add it to your app</h2>
        <p>Use this address:</p>
        <pre class="overflow-x-auto rounded-xl border border-base-300 bg-base-200 px-4 py-3 text-sm"><code>${address}</code></pre>
        <p>Apps that run inside a web page (browser-based MCP clients) are refused, because the connector only accepts requests that don't come from another website. Desktop, command-line and hosted apps work.</p>
        <div class="mt-4 grid gap-4 sm:grid-cols-2">
          ${apps}
        </div>`
}

function capabilities(ctx: PageContext): string {
  return `<h2 id="what-it-can-do">What it can do</h2>
        <ul>
          <li>Create a short link.</li>
          <li>List your links and look one up.</li>
          <li>Change where a link goes, or pause and resume it.</li>
          <li>Delete a link, and restore it within ${ctx.html.DELETED_LINK_RECOVERY_DAYS}.</li>
          <li>Show a link's clicks for the last 7 days.</li>
          <li>Make a QR code file for a link.</li>
        </ul>
        <p>What it can't do: choose custom short codes, see or change anyone else's links, do admin work, or show stats older than 7 days. The <a href="${ctx.html.APP_URL}">app</a> does the rest.</p>`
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
  return `<h2 id="fair-use">Fair use</h2>
        <p>Each member has these limits:</p>
        <div class="overflow-x-auto rounded-xl border border-base-300">
          <table class="table">
            <thead><tr><th scope="col">Limit</th><th scope="col">Per member</th></tr></thead>
            <tbody>${body}</tbody>
          </table>
        </div>
        <ul>
          <li>It's for personal use through an AI app.</li>
          <li>No bulk automation or scraping.</li>
          <li>The limits apply to everyone, the admin included.</li>
          <li>Abuse leads to losing access.</li>
        </ul>`
}

function privacy(ctx: PageContext): string {
  return `<h2 id="privacy">Privacy</h2>
        <p>For each connected app we keep a hash of its tokens (never the tokens themselves), the app's name and domain, and when it was connected and last used. We don't keep IP addresses.</p>
        <p>You can disconnect an app any time in Account in the <a href="${ctx.html.APP_URL}">app</a>. Blocking or deleting an account disconnects all its apps. More in the <a href="/privacy">privacy policy</a>.</p>`
}

export function renderMcpPage(ctx: PageContext): string {
  const { mcp } = ctx.values
  if (!mcp) throw new Error('mcp.html needs MCP to be published')
  const address = escapeHtml(`https://${mcp.host}/mcp`)
  const site = ctx.html.SITE_NAME
  return `<section class="mx-auto mb-20 max-w-6xl px-4 pt-16">
      <div class="mx-auto max-w-3xl">
        <p class="text-sm font-semibold uppercase tracking-widest text-base-content/50">AI apps</p>
        <h1 class="mt-2 text-4xl font-extrabold tracking-tight text-balance sm:text-5xl">Use ${site} from your AI app</h1>
        ${pausedAlert(ctx)}
        <div class="legal mt-6">
        <p class="text-lg">Connect your AI app to your ${site} account to create links, manage them and see clicks from the last 7 days. It only sees your own links, and new links get the same safety checks as in the app.</p>
        ${setup(ctx, address)}
        ${capabilities(ctx)}
        ${fairUse(ctx)}
        ${privacy(ctx)}
        </div>
      </div>
    </section>`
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
