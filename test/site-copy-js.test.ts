import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { SITE_DIR } from '../lib/site-bucket.js'

const source = readFileSync(join(SITE_DIR, 'assets/copy.js'), 'utf8')

interface FakeButton {
  textContent: string
  hidden: boolean
  click: () => void
}

function load(clipboard: { writeText?: (text: string) => Promise<void> } | undefined) {
  const status = { textContent: '' }
  const selected: string[] = []
  const timers: (() => void)[] = []
  const box = (text: string): FakeButton => {
    const code = { textContent: text }
    const button: FakeButton & { parentElement: unknown; addEventListener: unknown } = {
      textContent: 'Copy',
      hidden: true,
      click: () => undefined,
      parentElement: { querySelector: (selector: string) => (selector === 'code' ? code : null) },
      addEventListener: (type: string, listener: () => void) => {
        if (type === 'click') button.click = listener
      },
    }
    return button
  }
  const buttons = [box('https://mcp.example.com/mcp'), box('claude mcp add example')]
  let range: { node?: { textContent: string } } = {}
  runInNewContext(source, {
    document: {
      querySelector: (selector: string) => (selector === '[data-copy-status]' ? status : null),
      querySelectorAll: (selector: string) => (selector === '[data-copy]' ? buttons : []),
      createRange: () => {
        range = {}
        return {
          selectNodeContents: (node: { textContent: string }) => {
            range.node = node
          },
        }
      },
    },
    window: {
      getSelection: () => ({
        removeAllRanges: () => undefined,
        addRange: () => selected.push(range.node?.textContent ?? ''),
      }),
    },
    navigator: clipboard === undefined ? {} : { clipboard },
    setTimeout: (run: () => void) => timers.push(run),
    clearTimeout: () => undefined,
  })
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  return { buttons, status, selected, timers, settle }
}

describe('copy.js', () => {
  it('has no unsafe DOM or code calls', () => {
    expect(source).not.toMatch(/innerHTML|eval\(|document\.write/)
  })

  it('shows each Copy button once its click handler is attached', () => {
    const { buttons } = load({ writeText: () => Promise.resolve() })
    expect(buttons.map((button) => button.hidden)).toEqual([false, false])
  })

  it('copies the text of its own code box and says Copied for a moment', async () => {
    const written: string[] = []
    const page = load({
      writeText: (text) => {
        written.push(text)
        return Promise.resolve()
      },
    })
    const [address, command] = page.buttons
    command?.click()
    await page.settle()
    expect(written).toEqual(['claude mcp add example'])
    expect(command?.textContent).toBe('Copied')
    expect(page.status.textContent).toBe('Copied')
    expect(address?.textContent).toBe('Copy')
    for (const run of page.timers) run()
    expect(command?.textContent).toBe('Copy')
    expect(page.status.textContent).toBe('')
  })

  it('selects the text to copy by hand when the clipboard refuses', async () => {
    const page = load({ writeText: () => Promise.reject(new Error('denied')) })
    page.buttons[0]?.click()
    await page.settle()
    expect(page.selected).toEqual(['https://mcp.example.com/mcp'])
    expect(page.buttons[0]?.textContent).toBe('Press ⌘C / Ctrl+C')
    expect(page.status.textContent).toBe('Press ⌘C / Ctrl+C')
  })

  it('selects the text to copy by hand when there is no clipboard', () => {
    const page = load(undefined)
    page.buttons[1]?.click()
    expect(page.selected).toEqual(['claude mcp add example'])
    expect(page.buttons[1]?.textContent).toBe('Press ⌘C / Ctrl+C')
  })
})
