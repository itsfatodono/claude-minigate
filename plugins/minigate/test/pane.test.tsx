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

function model(nativeModel: string, name: string, selected = false) {
  return { nativeModel, id: `claude-mg-opencode-${name}[1m]`, name, selected, isNew: false }
}

const VIEW: PaneView = {
  turnedOff: false,
  providers: [{
    provider: 'opencode',
    auth: 'key',
    enabled: true,
    login: { status: 'present' },
    models: [
      model('opencode-go/glm-5', 'glm-5', true),
      model('opencode-go/deepseek-v4.1-flash', 'deepseek-v4.1-flash'),
      model('opencode-go/gpt-6-luna', 'gpt-6-luna'),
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
    expect(await modelRows(ui)).toEqual(['m:opencode:opencode-go/glm-5', 'm:opencode:opencode-go/deepseek-v4.1-flash'])

    await ui.input({ key: 'search', text: '', kind: 'change' })
    expect(await modelRows(ui)).toHaveLength(3)
    await ui.unmount()
  })

  test(`a search that matches nothing says so (${surface})`, async ($, on) => {
    seedView(on)
    const ui = await $.ui.mount({ ...PANE, surface })

    await ui.input({ key: 'search', text: 'nothing-like-this', kind: 'change' })

    expect(await modelRows(ui)).toEqual(['m:opencode:opencode-go/glm-5'])
    expect(await ui.find({ type: 'Text', text: /no other model matches/ })).toBeDefined()
    await ui.unmount()
  })
}
