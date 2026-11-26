// What `minigate pane view` prints (lib/pane-commands.js readPaneView).
export type PaneModel = { nativeModel: string; id: string; name: string; selected: boolean; isNew: boolean }
export type PaneLogin = { status: 'present' | 'absent' | 'error'; detail?: string }
export type PaneProvider = { provider: string; auth: 'key' | 'oauth'; enabled: boolean; login: PaneLogin; models: PaneModel[] }
export type PaneView = { turnedOff: boolean; providers: PaneProvider[]; catalogError?: string }
// What every pane command that reconciles adds to its answer (lib/reconciler.js reconcileReporting).
export type PaneReconciled = { reconcileError?: string; agentsNotWritten?: string[] }
// What a key change or Logout says about the proxy restart (lib/gateway-start.js restartProxy).
export type ProxyRestart = { outcome: 'restarted' | 'turned-off' | 'gateway-not-running' } | { outcome: 'failed'; error: string }
// A `minigate pane login` run that has not logged in: the last lines it printed (URL, device code, reason).
export type PaneLoginFlow = { provider: string; lines: string[]; status: 'running' | 'failed' | 'stopped' }
export type PaneProviderAction = 'key' | 'logout' | 'enable' | 'disable'
// A change on its way: a model row's selection, or a Provider control's action.
export type PanePending = { kind: 'model'; provider: string; nativeModel: string } | { kind: 'provider'; provider: string; action: PaneProviderAction }

declare module 'claude-code' {
  interface PluginState {
    minigate: {
      view: PaneView | null
      // What runs now ('reading the model list…', ...), shown in the header.
      busy: string
      error: string
      // Set by any change of selection in this Claude Code process.
      isRestartRequired: boolean
      pending: PanePending[]
      // The running OAuth login flow, or the last one that failed or was stopped, so its reason stays in view.
      login: PaneLoginFlow | null
      // What the pane's search field holds; it narrows the model rows by name.
      search: string
    }
  }
}
