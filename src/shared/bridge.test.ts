import { describe, expect, it, vi } from 'vitest'
import { buildApi, type Transport } from './bridge'

const keys = {
  projects: [
    'list',
    'save',
    'setEditor',
    'remove',
    'groups',
    'arrange',
    'statusOptions',
    'linearTeams',
    'linearWorkspaces',
    'jiraAccounts',
    'jiraSignIn',
    'jiraProjects',
    'jiraBoards',
    'boardRepos',
    'autoMerge',
    'me',
    'pickFolder',
    'pickEditor',
    'usage'
  ],
  accounts: ['list', 'add', 'remove', 'folders', 'signedIn'],
  board: ['get', 'sync', 'watch', 'onChange'],
  tickets: [
    'start',
    'checkStart',
    'checkOverlap',
    'checkReady',
    'triage',
    'applyTriage',
    'planQueue',
    'applyQueuePlan',
    'chat',
    'sendChat',
    'draftComment',
    'saveDraft',
    'postComment',
    'discardDraft',
    'clearChat',
    'stopChat',
    'onChatSteps',
    'create',
    'move',
    'details',
    'usage'
  ],
  sessions: [
    'resume',
    'removeWorktree',
    'endAndRemove',
    'create',
    'firstMessage',
    'rename',
    'activity',
    'onActivity',
    'status',
    'onStatus',
    'watchConversation',
    'unwatchConversation',
    'onConversation',
    'liveUsage',
    'onLiveUsage',
    'raiseCap',
    'changes',
    'openFolder',
    'findings',
    'addFinding',
    'updateFinding',
    'removeFinding',
    'sendFindings',
    'review',
    'pullRequests',
    'addCheck',
    'addThread',
    'setAutoReview',
    'setContinueAfterLimit',
    'summarize',
    'end',
    'setRemoteControl',
    'setModel',
    'send',
    'image',
    'interrupt',
    'compact',
    'prompt',
    'commands',
    'suggestion',
    'answer',
    'clearNeedsYou',
    'snooze',
    'leftovers',
    'endUnknown'
  ],
  routines: ['list', 'save', 'remove', 'start', 'history', 'chat', 'stopChat', 'onChatSteps'],
  setup: ['progress', 'cancel', 'suggest', 'hint', 'hideHint', 'onProgress'],
  terminal: ['open', 'write', 'resize', 'close', 'onData'],
  app: [
    'onOpen',
    'pendingOpen',
    'tools',
    'lastTools',
    'theme',
    'setTheme',
    'keepAwake',
    'setKeepAwake',
    'notifications',
    'setNotifications',
    'openNotificationSettings',
    'remoteControl',
    'setRemoteControl',
    'awake',
    'onAwake',
    'onSettings',
    'lastView',
    'saveView',
    'frame',
    'onFrame',
    'onSwipe',
    'setSidebarHidden',
    'setSidebarWidth',
    'draft',
    'saveDraft',
    'onDraft'
  ],
  phone: ['newCode', 'devices', 'removeDevice', 'status', 'setOn', 'pushKey', 'subscribe']
}

const sends = new Set([
  'board.watch',
  'terminal.write',
  'terminal.resize',
  'terminal.close',
  'app.saveView',
  'app.setSidebarHidden',
  'app.setSidebarWidth',
  'app.saveDraft'
])

function fake(): Transport & { calls: [string, string, unknown[]][] } {
  const calls: [string, string, unknown[]][] = []
  const stop = vi.fn()
  return {
    calls,
    invoke: async (channel, args) => (calls.push(['invoke', channel, args]), channel),
    send: (channel, args) => void calls.push(['send', channel, args]),
    listen: (channel, cb) => (calls.push(['listen', channel, [cb]]), stop)
  }
}

describe('buildApi', () => {
  it('maps every channel', async () => {
    const t = fake()
    const api = buildApi(t) as unknown as Record<
      string,
      Record<string, (...a: unknown[]) => unknown>
    >
    expect(Object.keys(api)).toEqual(Object.keys(keys))
    for (const [group, methods] of Object.entries(keys)) {
      expect(Object.keys(api[group])).toEqual(methods)
      for (const method of methods) {
        const channel = `${group}.${method}`
        t.calls.length = 0
        if (method.startsWith('on')) {
          const cb = (): void => {}
          expect(typeof api[group][method](cb)).toBe('function')
          expect(t.calls).toEqual([['listen', channel, [cb]]])
        } else if (sends.has(channel)) {
          expect(api[group][method]('a', 1)).toBeUndefined()
          expect(t.calls).toEqual([['send', channel, ['a', 1]]])
        } else {
          await expect(api[group][method]('a', 1)).resolves.toBe(channel)
          expect(t.calls).toEqual([['invoke', channel, ['a', 1]]])
        }
      }
    }
  })
})
