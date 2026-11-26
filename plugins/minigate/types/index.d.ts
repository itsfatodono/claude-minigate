// What `minigate pane view` prints (lib/pane-commands.js readPaneView).
export type PaneModel = { nativeModel: string; id: string; selected: boolean; isNew: boolean }
export type PaneLogin = { status: 'present' | 'absent' | 'error'; detail?: string }
// `catalogCopy`: the models are the last good read of the Provider's list (`readAt`, ms), which `reason` says cannot be read now.
export type PaneProvider = { provider: string; auth: 'key' | 'oauth'; enabled: boolean; login: PaneLogin; models: PaneModel[]; catalogError?: string; catalogCopy?: { readAt: number; reason: string } }
export type PaneView = { turnedOff: boolean; providers: PaneProvider[]; proxyCatalogError?: string }
// What every pane command that reconciles adds to its answer (lib/reconciler.js reconcileReporting).
export type PaneReconciled = { reconcileError?: string; agentsNotWritten?: string[] }
export type PaneLoginFlow = { provider: string; lines: string[]; status: 'running' | 'failed' | 'stopped' }
export type PaneProviderAction = 'key' | 'logout' | 'enable' | 'disable'
export type PanePending = { kind: 'model'; provider: string; nativeModel: string } | { kind: 'provider'; provider: string; action: PaneProviderAction }

declare module 'claude-code' {
  interface PluginState {
    minigate: {
      view: PaneView | null
      busy: string
      error: string
      // Set by any change of selection in this Claude Code process.
      isRestartRequired: boolean
      pending: PanePending[]
      // Also the last flow that failed or was stopped, so its reason stays in view.
      login: PaneLoginFlow | null
      search: string
    }
  }
}
