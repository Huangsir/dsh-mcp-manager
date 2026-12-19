/**
 * MCP management settings section, browser half. Registers the
 * `settings.mcpManager` dictionaries and the one `settings.section` entry that
 * presents both faces of the plugin: the MCP server roster with its loading
 * mode and per-row tool filters, and the context-budget policy that decides how
 * much of a tool list enters a request.
 *
 * The section reads and writes the `mcp-manager` namespace the Host
 * `dsh-mcp-manager` plugin owns, so the surface and the loading
 * behavior share one setting. The roster it renders comes from that plugin's
 * own `listMcps` Remote, which never waits for an MCP row's activation.
 * @module dsh-mcp-manager/client
 */

import type { Context } from '@deepseek-ai/cordis'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: the configuration-form service merge (ctx.configForms) and slot types.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: the slot registry Context merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: the Remote namespace map (ctx.remote), declared by the generated
// remote-client augmentation of `dsh-api-remotes/client`.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { mcpPresetName } from './preset-name.ts'
import { McpSection, McpPanelIcon, McpPanel } from './McpSection.tsx'
import { en, NS, zh, type McpSectionKey } from './locales.ts'
import {
  MCP_SETTINGS_NS,
  McpSettingsController,
  mapMcpServers,
  type McpAuthoringActions,
  type McpPresetOption,
  type McpRosterView,
  type McpSettingsFlags,
} from './settings-controller.ts'
import { TYPERT_REMOTE, REMOTE_NAMESPACE } from '../remote.ts'
import type {
  AddMcpRequest,
  ClearMcpCatalogRequest,
  ClearMcpCatalogResult,
  DescribeMcpRequest,
  DescribeMcpResult,
  DisableMcpRequest,
  EditMcpRequest,
  EnableGlobalPlaneRequest,
  EnableGlobalPlaneResult,
  ListMcpToolsRequest,
  ListMcpToolsResult,
  ListMcpsRequest,
  ListMcpsResult,
  ReadMcpToolsCacheRequest,
  ReadMcpToolsCacheResult,
  McpCatalogStateRequest,
  McpCatalogStateResult,
  McpGateStateRequest,
  McpGateStateResult,
  McpMutationResult,
  RefreshMcpCatalogRequest,
  RefreshMcpCatalogResult,
  RemoveMcpRequest,
  RemoveMcpResult,
} from '../types.ts'

export type { McpSectionProps } from './McpSection.tsx'
export type { McpOptimizeSectionProps } from './McpOptimizeSection.tsx'
export type { McpSectionFace, McpSectionState, McpServer } from './settings-controller.ts'
export { NS } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  // These two shell slots are supplied by DSH's layout and sidebar plugins.
  interface SlotMap {
    'main': { kind: 'keyed'; scope: 'root' }
    'sidebar.panellist': { kind: 'list'; scope: 'root'; owner: { size: number; active: boolean } }
  }
  interface LocaleNamespaceMap {
    /** This plugin's MCP management settings copy. */
    'settings.mcpManager': McpSectionKey
  }
}

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'configForms', 'remote']

/** The namespace service this plugin mounts itself — fetched via `ctx.get`, never injected. */
interface McpManagerNamespace {
  addMcp(request: AddMcpRequest): Promise<RemoteResult<McpMutationResult>>
  editMcp(request: EditMcpRequest): Promise<RemoteResult<McpMutationResult>>
  disableMcp(request: DisableMcpRequest): Promise<RemoteResult<McpMutationResult>>
  removeMcp(request: RemoveMcpRequest): Promise<RemoteResult<RemoveMcpResult>>
  describeMcp(request: DescribeMcpRequest): Promise<RemoteResult<DescribeMcpResult>>
  listMcps(request: ListMcpsRequest): Promise<RemoteResult<ListMcpsResult>>
  enableGlobalPlane(request: EnableGlobalPlaneRequest): Promise<RemoteResult<EnableGlobalPlaneResult>>
  listMcpTools(request: ListMcpToolsRequest): Promise<RemoteResult<ListMcpToolsResult>>
  readMcpToolsCache(request: ReadMcpToolsCacheRequest): Promise<RemoteResult<ReadMcpToolsCacheResult>>
  gateState(request: McpGateStateRequest): Promise<RemoteResult<McpGateStateResult>>
  catalogState(request: McpCatalogStateRequest): Promise<RemoteResult<McpCatalogStateResult>>
  refreshCatalog(request: RefreshMcpCatalogRequest): Promise<RemoteResult<RefreshMcpCatalogResult>>
  clearCatalog(request: ClearMcpCatalogRequest): Promise<RemoteResult<ClearMcpCatalogResult>>
}

/**
 * Unwrap a Typert `RemoteResult` or surface the Host failure.
 *
 * The Host's typed details often carry the one thing that says what actually
 * went wrong — `spawn uvx ENOENT`, a refused connection, a database that would
 * not open — while its message stays a generic sentence. They survive the wire,
 * so the thrown error carries the reason along and the page shows it beside its
 * own localized line instead of a sentence with no cause in it.
 */
async function unwrapRemote<T>(call: () => Promise<RemoteResult<T>>): Promise<T> {
  const result = await call()
  if (result.ok) return result.value
  const reason = (result.error.details as { reason?: unknown } | undefined)?.reason
  const failure = new Error(result.error.message)
  throw typeof reason === 'string' && reason !== '' ? Object.assign(failure, { reason }) : failure
}

/**
 * Register the dictionaries and the MCP management settings section.
 * @param ctx - client root context.
 */
export async function apply(ctx: Context): Promise<void> {
  const disposeMount = await ctx.remote.$mount(TYPERT_REMOTE)
  ctx.effect(() => () => disposeMount(), 'mcp-manager: remote mount')

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-mcp-manager: dictionaries')
  const t = ctx.locale.bind(NS)
  const agentPresetCopy = ctx.locale.bind('settings.agentPreset')
  const presetName = (preset: McpPresetOption): string => mcpPresetName(preset, agentPresetCopy)
  const mcpMgr = (): McpManagerNamespace => {
    const namespace = ctx.get(`remote.${REMOTE_NAMESPACE}`) as McpManagerNamespace | undefined
    if (namespace === undefined) {
      throw new Error(`${REMOTE_NAMESPACE} namespace service is not mounted`)
    }
    return namespace
  }
  // The roster read answers from declarations and live fibers, so it never waits
  // for an MCP child process: a server that is still starting shows its own
  // phase instead of holding the settings page open.
  const readRoster = (): Promise<ListMcpsResult> => unwrapRemote(() => mcpMgr().listMcps({}))
  const mcps = async (): Promise<McpRosterView> => {
    const roster = await readRoster()
    return {
      servers: mapMcpServers(roster),
      // The same read carries the preset names, so the agent plane's filter
      // labels its options without asking the Host a second time.
      presets: roster.presets.map(({ id, name }) => ({ id, ...name === undefined ? {} : { name } })),
      globalWritable: roster.globalWritable,
      ...roster.globalReason === undefined ? {} : { globalReason: roster.globalReason },
    }
  }
  const authoring: McpAuthoringActions = {
    addMcp: request => unwrapRemote(() => mcpMgr().addMcp(request)),
    editMcp: request => unwrapRemote(() => mcpMgr().editMcp(request)),
    disableMcp: request => unwrapRemote(() => mcpMgr().disableMcp(request)),
    removeMcp: request => unwrapRemote(() => mcpMgr().removeMcp(request)),
    enableGlobalPlane: () => unwrapRemote(() => mcpMgr().enableGlobalPlane({})),
    describeMcp: request => unwrapRemote(() => mcpMgr().describeMcp(request)),
    listMcpTools: request => unwrapRemote(() => mcpMgr().listMcpTools(request)),
    readMcpToolsCache: request => unwrapRemote(() => mcpMgr().readMcpToolsCache(request)),
    catalogState: request => unwrapRemote(() => mcpMgr().catalogState(request)),
    refreshCatalog: request => unwrapRemote(() => mcpMgr().refreshCatalog(request)),
    clearCatalog: request => unwrapRemote(() => mcpMgr().clearCatalog(request)),
  }
  const presets = async (): Promise<readonly McpPresetOption[]> => {
    const roster = await readRoster()
    return roster.presets.map(({ id, name }) => ({ id, ...name === undefined ? {} : { name } }))
  }
  const suppressedMcps = async (): Promise<readonly string[]> =>
    unwrapRemote(() => mcpMgr().gateState({}))
      .then(state => state.suppressed)
  const controller = new McpSettingsController(
    ctx.configForms.get<McpSettingsFlags>(MCP_SETTINGS_NS),
    mcps,
    authoring,
    presets,
    suppressedMcps,
    presetName,
  )
  ctx.effect(() => () => { controller.dispose() }, 'ui-mcp-manager: settings form')

  const face = controller.inject()
  const store = face.hooks.mcpSettings
  const label = () => t('nav')
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: MCP_SETTINGS_NS,
    order: 14,
    label,
    locale: NS,
    inject: () => face,
  }, McpSection))

  // Only offer the navigation row while its target exists. The settings
  // dialog stays available even when the main panel is selected.
  ctx.slots.inject('main', () => {
    let remove: (() => void) | undefined
    const sync = () => {
      if (store.getSnapshot().position !== 'sidebar') {
        const dispose = remove
        remove = undefined
        dispose?.()
        return
      }
      if (remove) return
      const panel = ctx.slots.register({ name: 'main', key: MCP_SETTINGS_NS, locale: NS, inject: () => face }, McpPanel)
      let row: () => void
      try {
        row = ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: MCP_SETTINGS_NS, order: 3, label,
        }, McpPanelIcon))
      } catch (error) {
        panel()
        throw error
      }
      remove = () => {
        const layout = ctx.get('layout') as { panelInfo: { getSnapshot(): { activePanelId: string | null } }; selectPanel(id: null): void } | undefined
        if (layout?.panelInfo.getSnapshot().activePanelId === MCP_SETTINGS_NS) layout.selectPanel(null)
        row()
        panel()
      }
    }
    sync()
    const unsubscribe = store.subscribe(sync)
    return () => {
      unsubscribe()
      const dispose = remove
      remove = undefined
      dispose?.()
    }
  })
}
