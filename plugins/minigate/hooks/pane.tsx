// The /minigate pane. It only draws: what it shows comes from `minigate pane
// view` and every change goes through a `minigate pane` command (a Login
// streams `pane login` first), which write State and run the Reconciler
// (lib/pane-commands.js, lib/power.js).
import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'
import type { PaneLoginFlow, PaneModel, PanePending, PaneProvider, PaneProviderAction, PaneReconciled, PaneView, ProxyRestart } from '../types/index'

const PANE = 'minigate'
const REFRESH_KEY = 'refresh'
const TURN_OFF_KEY = 'turn-off'
const TURN_ON_KEY = 'turn-on'
const SEARCH_KEY = 'search'
const RESTART_TEXT = 'restart required: restart Claude Code to see the change in /model'

const viewAtom = atom({ plugin: 'minigate', key: 'view' } as const, null as PaneView | null)
const busyAtom = atom({ plugin: 'minigate', key: 'busy' } as const, '')
const errorAtom = atom({ plugin: 'minigate', key: 'error' } as const, '')
const restartAtom = atom({ plugin: 'minigate', key: 'isRestartRequired' } as const, false)
const pendingAtom = atom({ plugin: 'minigate', key: 'pending' } as const, [] as PanePending[])
const loginAtom = atom({ plugin: 'minigate', key: 'login' } as const, null as PaneLoginFlow | null)
const searchAtom = atom({ plugin: 'minigate', key: 'search' } as const, '')

const LOGIN_LINES = 12

let focusedKey: string | undefined
// The running login flow; a module reload kills it, as it does every spawned child.
let loginChild: { return?: (value: undefined) => unknown } | undefined

// One minigate command at a time: each is its own process, and State updates
// are serialised only within one process.
let queue: Promise<unknown> = Promise.resolve()

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task)
  queue = run.catch(() => {})
  return run
}

function minigateArgv($: any, args: string[]): string[] {
  return ['node', `${$.plugin.root}/bin/minigate.js`, 'pane', ...args]
}

// `stdin` carries a key: an argument would show in the process list.
async function minigate($: any, args: string[], stdin?: string): Promise<any> {
  const result = await $.process.run(minigateArgv($, args), { timeoutMs: 120000, ...(stdin == null ? {} : { stdin }) })
  if (result.exitCode !== 0) throw new Error(result.stderr.trim().replace(/^minigate: /, '') || `minigate ${args[0]} exited with ${result.exitCode}`)
  return JSON.parse(result.stdout)
}

async function showError($: any, error: unknown) {
  await update($, errorAtom, () => String((error as Error).message ?? error))
}

async function showProblems($: any, problems: string[]) {
  await update($, errorAtom, () => problems.join(' · '))
}

// The pane's top scrolls away under a long list; the status line under the prompt stays.
async function markRestartRequired($: any) {
  await update($, restartAtom, () => true)
  $.ui.status(RESTART_TEXT)
}

function samePending(a: PanePending, b: PanePending): boolean {
  return a.kind === b.kind && a.provider === b.provider
    && (a.kind === 'model' ? a.nativeModel === (b as typeof a).nativeModel : a.action === (b as typeof a).action)
}

function isPending(pending: PanePending[], change: PanePending): boolean {
  return pending.some((p) => samePending(p, change))
}

// Runs `task` with `change` shown as on its way; a change already on its way is not started again.
async function withPending($: any, change: PanePending, task: () => Promise<void>) {
  if (isPending(await read($, pendingAtom), change)) return
  await update($, pendingAtom, (pending) => [...pending, change])
  try {
    await task()
  } catch (error) {
    await showError($, error)
  } finally {
    await update($, pendingAtom, (pending) => pending.filter((p) => !samePending(p, change)))
  }
}

async function refresh($: any) {
  await update($, busyAtom, () => 'reading the model list…')
  try {
    const view = await enqueue(() => minigate($, ['view']))
    await update($, viewAtom, () => view)
    await update($, errorAtom, () => '')
  } catch (error) {
    await showError($, error)
  } finally {
    await update($, busyAtom, () => '')
  }
}

async function toggle($: any, provider: string, nativeModel: string, isSelected: boolean) {
  await withPending($, { kind: 'model', provider, nativeModel }, async () => {
    const result = await enqueue(() => minigate($, [isSelected ? 'deselect' : 'select', provider, nativeModel]))
    await update($, viewAtom, (view) => view && {
      ...view,
      providers: view.providers.map((p) => p.provider !== provider ? p : {
        ...p,
        models: p.models.map((m) => ({ ...m, selected: result.selected.includes(m.nativeModel) })),
      }),
    })
    await markRestartRequired($)
    await showProblems($, problemsOf(result))
  })
}

// What a command that changed State and reconciled leaves for the user to know.
function problemsOf(result: PaneReconciled & { proxy?: ProxyRestart }): string[] {
  return [
    result.proxy?.outcome === 'failed' ? `the proxy was not restarted: ${result.proxy.error}` : '',
    result.reconcileError ? `saved, but not applied yet: ${result.reconcileError}` : '',
    ...(result.agentsNotWritten ?? []).map((why) => `no agent written for ${why}`),
  ].filter(Boolean)
}

// Saving a key, Logout and Enable/Disable change what the Provider offers,
// so the whole view is read again afterwards.
async function providerAction($: any, provider: PaneProvider, action: PaneProviderAction, stdin?: string) {
  await withPending($, { kind: 'provider', provider: provider.provider, action }, async () => {
    const result = await enqueue(() => minigate($, [action, provider.provider], stdin))
    await showProblems($, problemsOf(result))
    if (provider.models.some((m) => m.selected)) await markRestartRequired($)
  })
  await refresh($)
}

type LoginSlot = 'login' | 'stop' | 'logout'
type Control = { kind: 'key'; key: string } | { kind: 'enable'; key: string } | { kind: 'login-slot'; key: string; slot: LoginSlot }

// The controls under a Provider's heading, in draw order. An OAuth Provider
// logs in and out in the login slot; a key-based one logs in through its key
// field and only logs out there. The slot keeps one key whatever it reads,
// so the focus stays on it when a press changes its label.
function controlsOf(provider: PaneProvider, flow: PaneLoginFlow | null): Control[] {
  const p = provider.provider
  const usesKey = provider.auth === 'key'
  const slot: LoginSlot | null = !usesKey && flow?.provider === p && flow.status === 'running' ? 'stop'
    : provider.login.status === 'present' ? 'logout'
    : usesKey ? null : 'login'
  return [
    ...(usesKey ? [{ kind: 'key' as const, key: `key:${p}` }] : []),
    { kind: 'enable' as const, key: `enable:${p}` },
    ...(slot ? [{ kind: 'login-slot' as const, key: `login:${p}`, slot }] : []),
  ]
}

const LOGIN_SLOT_LABELS = { login: 'Login', stop: 'Stop login', logout: 'Logout' }

// Top-level, so `claude plugin validate` accepts the `$` it passes on.
function providerControls($: any, e: any, provider: PaneProvider, pending: PanePending[], flow: PaneLoginFlow | null) {
  const { Box, Button, Input, Text } = $.ui.resolve(e)
  const p = provider.provider
  const busy = (...actions: PaneProviderAction[]) => actions.some((action) => isPending(pending, { kind: 'provider', provider: p, action })) ? ' …' : ''
  const controls = controlsOf(provider, flow)
  const keyInput = controls.find((c) => c.kind === 'key')
  const enable = controls.find((c) => c.kind === 'enable')!
  const slot = controls.find((c): c is Extract<Control, { kind: 'login-slot' }> => c.kind === 'login-slot')
  const enableLabel = `${provider.enabled ? 'Disable' : 'Enable'}${busy('enable', 'disable')}`
  const slotLabel = slot ? `${LOGIN_SLOT_LABELS[slot.slot]}${busy('logout')}` : ''
  const pressSlot = () => {
    if (slot?.slot === 'login') void startLogin($, p)
    else if (slot?.slot === 'stop') void stopLogin($)
    else void providerAction($, provider, 'logout')
  }
  return (
    <Box flexDirection="column">
      {keyInput ? (
        <Input key={keyInput.key} label={`${p} key`} submitLabel="save"
          placeholder={`${provider.login.status === 'present' ? 'paste a new key' : 'paste your key'} · shown while typed${busy('key')}`}
          onSubmit={(value: string) => { if (value.trim()) void providerAction($, provider, 'key', value) }} />
      ) : null}
      <Box flexDirection="row" flexWrap="wrap" gap={1}>
        <Button key={enable.key} label={enableLabel} onPress={() => { void providerAction($, provider, provider.enabled ? 'disable' : 'enable') }}>{enableLabel}</Button>
        {slot ? <Button key={slot.key} label={slotLabel} onPress={pressSlot}>{slotLabel}</Button> : null}
      </Box>
      {/* Not fitted: the URL and code must stay whole, so they wrap. */}
      {flow?.provider === p ? (
        <Box flexDirection="column">
          {flow.lines.map((line, i) => <Text key={`login-line:${i}`}>{line}</Text>)}
          <Text color={flow.status === 'failed' ? 'error' : undefined}>{loginFlowText(flow)}</Text>
        </Box>
      ) : null}
    </Box>
  )
}

// The proxy's login flow runs with no TTY; its URL and device code are drawn
// as they come. Detached: a device flow waits minutes for the user.
async function startLogin($: any, provider: string) {
  if (loginChild) {
    const running = (await read($, loginAtom))?.provider
    await update($, errorAtom, () => `a ${running} login is still running; stop it first`)
    return
  }
  await update($, loginAtom, () => ({ provider, lines: [], status: 'running' as const }))
  const child = $.process.spawn({ argv: minigateArgv($, ['login', provider]) })
  loginChild = child
  void followLogin($, provider, child)
}

async function followLogin($: any, provider: string, child: any) {
  let partial = ''
  let code: number | null = null
  try {
    while (true) {
      const step = await child.next()
      if (step.done) {
        code = step.value?.code ?? null
        break
      }
      const parts = (partial + step.value.text).split('\n')
      partial = parts.pop() ?? ''
      await appendLoginLines($, parts.filter(Boolean))
    }
    await appendLoginLines($, [partial].filter(Boolean))
  } catch (error) {
    await appendLoginLines($, [`could not run the login: ${String((error as Error).message ?? error)}`])
  }
  // Stopped from the pane: stopLogin already said so.
  if (loginChild !== child) return
  loginChild = undefined
  // Once logged in the heading says so and the code is spent; a failure keeps the proxy's reason in view.
  await update($, loginAtom, (flow) => code === 0 ? null : flow && { ...flow, status: 'failed' as const })
  const shown = (await read($, viewAtom))?.providers.find((p) => p.provider === provider)
  // A Login enables the Provider.
  if (code === 0 && shown) await providerAction($, shown, 'enable')
  else await refresh($)
}

async function appendLoginLines($: any, lines: string[]) {
  if (lines.length > 0) await update($, loginAtom, (flow) => flow && { ...flow, lines: [...flow.lines, ...lines].slice(-LOGIN_LINES) })
}

async function stopLogin($: any) {
  const child = loginChild
  loginChild = undefined
  child?.return?.(undefined)
  await update($, loginAtom, (flow) => flow && { ...flow, status: 'stopped' as const })
}

function loginFlowText(flow: PaneLoginFlow): string {
  return flow.status === 'running' ? 'waiting for the login to finish…'
    : flow.status === 'stopped' ? 'login stopped'
    : 'login failed'
}

// Either way requests follow at once; the /model list only after a restart.
async function turn($: any, command: 'turn-off' | 'turn-on') {
  if (await read($, busyAtom)) return
  await update($, busyAtom, () => command === 'turn-off' ? 'turning off…' : 'turning on…')
  try {
    const result = await enqueue(() => minigate($, [command]))
    await markRestartRequired($)
    await showProblems($, problemsOf(result))
  } catch (error) {
    await showError($, error)
  } finally {
    await update($, busyAtom, () => '')
  }
  await refresh($)
  await $.ui.focus({ requestId: PANE, key: REFRESH_KEY })
}

function turnOffButton($: any, Button: any) {
  return <Button key={TURN_OFF_KEY} label="Turn off minigate" onPress={() => { void turn($, 'turn-off') }}>Turn off minigate</Button>
}

// All a turned-off minigate shows: its choices wait in State for turning it back on.
function turnedOffView($: any, ui: any, error: string) {
  const { Box, Text, Button } = ui
  return (
    <Box flexDirection="column">
      <Text weight="bold">minigate · off</Text>
      {error ? <Text color="error">{error}</Text> : null}
      <Text>Claude models go to Anthropic as before; minigate's models are refused. The /model list changes after a restart.</Text>
      <Text>Your logins and model choices are kept for turning minigate back on.</Text>
      {refreshButton($, Button)}
      <Button key={TURN_ON_KEY} label="Turn on minigate" onPress={() => { void turn($, 'turn-on') }}>Turn on minigate</Button>
    </Box>
  )
}

// The first focus is always Refresh: a stray Enter (the newline after the one
// that ran /minigate) must not change anything.
function refreshButton($: any, Button: any) {
  return <Button key={REFRESH_KEY} label="Refresh" autoFocus onPress={() => { void refresh($) }}>Refresh</Button>
}

// A selected model stays in view whatever the search says, so a search never hides a choice.
function visibleModels(provider: PaneProvider, search: string): PaneModel[] {
  const query = search.trim().toLowerCase()
  if (!query) return provider.models
  return provider.models.filter((m) => m.selected || m.name.toLowerCase().includes(query) || m.nativeModel.toLowerCase().includes(query))
}

function modelKey(provider: string, nativeModel: string) {
  return `m:${provider}:${nativeModel}`
}

// Every focusable element, in draw order.
function focusOrder(view: PaneView | null, flow: PaneLoginFlow | null, search: string): string[] {
  if (view?.turnedOff) return [REFRESH_KEY, TURN_ON_KEY]
  return [REFRESH_KEY, TURN_OFF_KEY, SEARCH_KEY, ...(view?.providers ?? []).flatMap((p) => [...controlsOf(p, flow).map((c) => c.key), ...visibleModels(p, search).map((m) => modelKey(p.provider, m.nativeModel))])]
}

function loginText(provider: PaneProvider): string {
  const login = provider.login.status === 'present' ? 'logged in'
    : provider.login.status === 'absent' ? 'not logged in'
    : `login unknown: ${provider.login.detail ?? 'error'}`
  return `${provider.provider} · ${login}${provider.enabled ? '' : ' · disabled'}`
}

function fit(text: string, columns: number): string {
  return text.length <= columns ? text : `${text.slice(0, Math.max(0, columns - 1))}…`
}

export const register: Register = (on) => {
  on('command.run', { command: 'minigate' }, async ($) => {
    // A new pane starts with an empty field, so the search starts over too.
    await update($, searchAtom, () => '')
    await $.ui.open({ id: PANE, title: 'minigate', focus: true, closeOnEscape: true })
    void refresh($)
    return {}
  })

  on('ui.focus', { requestId: PANE }, async ($, e, next) => {
    focusedKey = e.element
    return next(e)
  })

  // A list taller than the pane makes the arrows scroll it instead of
  // walking the rows; a key's scroll becomes a move to the neighbouring row,
  // and the pane keeps the focused row in view. Several presses in flight
  // arrive summed, hence `by` rows.
  on('ui.scroll', { requestId: PANE }, async ($, e, next) => {
    if (e.origin.kind !== 'person' || e.pointer || Math.abs(e.by) >= e.bodyRows) return next(e)
    const order = focusOrder(await read($, viewAtom), await read($, loginAtom), await read($, searchAtom))
    const from = focusedKey ? order.indexOf(focusedKey) : -1
    const key = order[Math.min(order.length - 1, Math.max(0, from + e.by))]
    if (key) await $.ui.focus({ requestId: PANE, key })
    // The header above the first control holds the warnings: show it with that control.
    if (key === order[0]) await $.ui.scroll({ to: 'start', in: PANE })
    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input } = $.ui.resolve(e)
    const view = await read($, viewAtom)
    const search = await read($, searchAtom)
    const busy = await read($, busyAtom)
    const error = await read($, errorAtom)
    const isRestartRequired = await read($, restartAtom)
    const pending = await read($, pendingAtom)
    const flow = await read($, loginAtom)
    const columns = Math.max(10, e.props.bodyColumns)
    if (view?.turnedOff) return turnedOffView($, $.ui.resolve(e), error)

    return (
      <Box flexDirection="column">
        <Text weight="bold">{`minigate${busy ? ` · ${busy}` : ''}`}</Text>
        {isRestartRequired ? <Text color="warning">{`⚠ ${RESTART_TEXT}`}</Text> : null}
        {error ? <Text color="error">{error}</Text> : null}
        {view?.catalogError ? <Text color="error">{view.catalogError}</Text> : null}
        {refreshButton($, Button)}
        {turnOffButton($, Button)}
        {/* Enter does nothing here: a stray one must not change anything. */}
        <Input key={SEARCH_KEY} label="search" placeholder="filter models by name" submitLabel="filter"
          onInput={(value: string) => { void update($, searchAtom, () => value) }}
          onSubmit={(value: string) => { void update($, searchAtom, () => value) }} />
        {(view?.providers ?? []).flatMap((provider) => {
          const models = visibleModels(provider, search)
          const hidden = provider.models.length - models.length
          return [
          <Text weight="bold">{fit(loginText(provider), columns)}</Text>,
          providerControls($, e, provider, pending, flow),
          ...models.map((m) => {
            const changing = isPending(pending, { kind: 'model', provider: provider.provider, nativeModel: m.nativeModel })
            const label = fit(`${m.selected ? '[x]' : '[ ]'} ${m.name}${m.isNew ? ' · new' : ''}${changing ? ' …' : ''}`, columns - 4)
            return (
              <Button key={modelKey(provider.provider, m.nativeModel)} label={label}
                onPress={() => { void toggle($, provider.provider, m.nativeModel, m.selected) }}>
                {label}
              </Button>
            )
          }),
          hidden > 0 && models.every((m) => m.selected) ? <Text dimColor>{fit(`no other model matches "${search.trim()}"`, columns)}</Text> : null,
        ]
        })}
      </Box>
    )
  })

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    try {
      await $.command.register({ name: 'minigate', description: 'Choose which non-Claude models minigate brings into Claude Code', immediate: true })
    } catch (error) {
      $.ui.log(`minigate: could not register /minigate: ${String(error)}`, { to: 'debug' })
    }
    // $.state outlives a module reload; the status line does not.
    if (await read($, restartAtom)) $.ui.status(RESTART_TEXT)
    return started
  })
}
