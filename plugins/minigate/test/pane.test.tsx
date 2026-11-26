import { expect, test } from 'claude-code/testing'
import type { PaneView } from '../types/index'

const PANE = {
  plugin: 'minigate',
  component: 'Pane',
  requestId: 'minigate',
  props: {
    title: 'minigate',
    isFocused: true,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

function model(nativeModel: string, selected = false) {
  return { nativeModel, id: `claude-mg-opencode-${nativeModel}[1m]`, selected, isNew: false }
}

const VIEW: PaneView = {
  turnedOff: false,
  providers: [{
    provider: 'opencode',
    auth: 'key',
    enabled: true,
    login: { status: 'present' },
    models: [
      model('glm-5', true),
      model('deepseek-v4.1-flash'),
      model('gpt-6-luna'),
    ],
  }],
}

function seedView(on: any) {
  on('state.get', ($: any, e: any, next: any) => e.key === 'view' ? { value: { value: VIEW, version: 1 } } : next(e))
}

async function modelRows(ui: any): Promise<string[]> {
  return (await ui.findAll({ type: 'Button' }))
    .filter((b: any) => b.key?.startsWith('m:'))
    .map((b: any) => b.key)
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the search field narrows the model list by name (${surface})`, async ($, on) => {
    seedView(on)
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await modelRows(ui)).toHaveLength(3)

    await ui.input({ key: 'search', text: 'DEEP', kind: 'change' })

    // The selected model stays in view whatever the search says.
    expect(await modelRows(ui)).toEqual(['m:opencode:glm-5', 'm:opencode:deepseek-v4.1-flash'])

    await ui.input({ key: 'search', text: '', kind: 'change' })
    expect(await modelRows(ui)).toHaveLength(3)
    await ui.unmount()
  })

  test(`a search that matches nothing says so (${surface})`, async ($, on) => {
    seedView(on)
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.input({ key: 'search', text: 'nothing-like-this', kind: 'change' })

    expect(await modelRows(ui)).toEqual(['m:opencode:glm-5'])
    expect(await ui.find({ type: 'Text', text: /no other model matches/ })).toBeDefined()
    await ui.unmount()
  })
}

function seedOpenCode(on: any, extra: object) {
  const view = { ...VIEW, providers: [{ ...VIEW.providers[0], ...extra }] }
  on('state.get', ($: any, e: any, next: any) => e.key === 'view' ? { value: { value: view, version: 1 } } : next(e))
}

test('a Provider whose models are an earlier copy of its list says how old the copy is', async ($, on) => {
  seedOpenCode(on, { catalogCopy: { readAt: Date.now() - 3 * 60 * 60 * 1000, reason: "cannot read OpenCode Go's model list at x: ECONNREFUSED" } })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ type: 'Text', text: /ECONNREFUSED.*the list read 3 h ago/ })).toBeDefined()
  expect(await modelRows(ui)).toHaveLength(3)
  await ui.unmount()
})

test('a Provider whose list cannot be read at all shows why under its name', async ($, on) => {
  seedOpenCode(on, { models: [], catalogError: "cannot read OpenCode Go's model list at x: ECONNREFUSED, and minigate has no earlier copy of it" })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ type: 'Text', text: /no earlier copy/ })).toBeDefined()
  await ui.unmount()
})
