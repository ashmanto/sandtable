import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import type { ComposerDraft } from '../shared/types'
import type { Handlers, SendChannel, VIEWER_CHANNELS } from '../shared/api'
import { ORCHESTRATOR_CHANNELS, type OrchestratorChannel, type WaitingChannel } from './channels'
import type { Orchestrator } from './orchestrator'
import type { Terminals } from './terminal'

/** The handlers for the `terminal.*` channels, backed by one set of terminals. */
export const terminalHandlers = (
  t: Terminals
): Pick<Handlers, Extract<WaitingChannel, `terminal.${string}`>> => ({
  'terminal.open': t.open,
  'terminal.write': t.write,
  'terminal.resize': t.resize,
  'terminal.close': t.close
})

/** One viewer's handlers for the `VIEWER_CHANNELS`. */
export type ViewerHandlers = Pick<Handlers, (typeof VIEWER_CHANNELS)[number]>

/** A viewer's own board watch, conversation watches, and draft saves, and a release for when it goes away. */
export function viewerHandlers(
  deps: {
    orch: Pick<Orchestrator, 'watch' | 'unwatch' | 'watchConversation' | 'unwatchConversation'>
    saveDraft: (key: string, patch: Partial<ComposerDraft>, viewer: string) => void
  },
  viewer: string
): { handlers: ViewerHandlers; release(): void } {
  const { orch } = deps
  const watched: string[] = []
  return {
    handlers: {
      'board.watch': (projectId, shown) => orch.watch(projectId, shown, viewer),
      'sessions.watchConversation': (sessionId) => {
        watched.push(sessionId)
        return orch.watchConversation(sessionId)
      },
      'sessions.unwatchConversation': async (sessionId) => {
        const i = watched.indexOf(sessionId)
        if (i < 0) return
        watched.splice(i, 1)
        await orch.unwatchConversation(sessionId)
      },
      'app.saveDraft': (key, patch) => deps.saveDraft(key, patch, viewer)
    },
    release() {
      for (const sessionId of watched.splice(0)) void orch.unwatchConversation(sessionId)
      orch.unwatch(viewer)
    }
  }
}

const waitingHandlers = (
  orch: Orchestrator,
  terminals: Terminals
): Pick<Handlers, WaitingChannel> => {
  const methods: { [C in OrchestratorChannel as (typeof ORCHESTRATOR_CHANNELS)[C]]: Handlers[C] } =
    orch
  return {
    ...(Object.fromEntries(
      Object.entries(ORCHESTRATOR_CHANNELS).map(([channel, method]) => [channel, methods[method]])
    ) as Pick<Handlers, OrchestratorChannel>),
    ...terminalHandlers(terminals)
  }
}

/** The app's own handlers; unlike the orchestrator and terminal ones, they answer without waiting for the store to load. */
export type AppHandlers = Omit<Handlers, WaitingChannel | keyof ViewerHandlers>

const sends: Record<SendChannel, true> = {
  'board.watch': true,
  'terminal.write': true,
  'terminal.resize': true,
  'terminal.close': true,
  'app.saveView': true,
  'app.setSidebarHidden': true,
  'app.setSidebarWidth': true,
  'app.saveDraft': true
}

/** Whether an IPC message came from its window's top frame rather than an embedded one. */
export const isMainFrame = (e: IpcMainInvokeEvent | IpcMainEvent): boolean =>
  e.senderFrame !== null && e.senderFrame === e.sender.mainFrame

/** Whether to reload a renderer that went away for `reason`, given when a crash last reloaded it. */
export const reloadAfterCrash = (reason: string, lastReload: number, now: number): boolean =>
  reason !== 'clean-exit' && now - lastReload >= 10_000

/** Every channel's handler, and the channels that wait for the store to load. */
export function buildHandlers(deps: {
  orch: Orchestrator
  terminals: Terminals
  viewer: ViewerHandlers
  app: AppHandlers
}): { handlers: Handlers; waiting: Set<string> } {
  const waiting = waitingHandlers(deps.orch, deps.terminals)
  return {
    handlers: { ...waiting, ...deps.viewer, ...deps.app },
    waiting: new Set(Object.keys(waiting))
  }
}

/** Runs a channel's handler with `args`, first waiting for `ready` on a waiting channel. */
export async function callHandler(
  h: { handlers: Handlers; waiting: Set<string> },
  channel: string,
  args: unknown[],
  ready: Promise<void>
): Promise<unknown> {
  if (!Object.hasOwn(h.handlers, channel)) throw new Error(`Unknown call ${channel}`)
  const fn = (h.handlers as Record<string, (...args: unknown[]) => unknown>)[channel]
  if (h.waiting.has(channel)) await ready
  return fn(...args)
}

/** Registers the IPC handlers behind `window.sandtable` and returns them for the phone server. */
export function registerIpc(deps: {
  orch: Orchestrator
  terminals: Terminals
  viewer: ViewerHandlers
  ready: Promise<void>
  app: AppHandlers
}): ReturnType<typeof buildHandlers> {
  const h = buildHandlers(deps)
  for (const [channel, fn] of Object.entries(h.handlers) as [
    keyof Handlers,
    (...args: unknown[]) => unknown
  ][]) {
    if (channel in sends)
      ipcMain.on(channel, (e, ...args) => {
        if (!isMainFrame(e)) return
        if (!h.waiting.has(channel)) return void fn(...args)
        void deps.ready
          .then(
            () => fn(...args),
            () => undefined
          )
          .catch((err) => console.error(`Sandtable could not handle ${channel}`, err))
      })
    else
      ipcMain.handle(channel, async (e, ...args) => {
        if (!isMainFrame(e))
          throw new Error(`Sandtable refused ${channel} from a frame other than its window`)
        return callHandler(h, channel, args, deps.ready)
      })
  }
  return h
}
