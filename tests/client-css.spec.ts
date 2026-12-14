/**
 * Mechanical guards on the settings section's browser styles and class names.
 *
 * Two classes of regression are cheap to introduce and silent at runtime: a
 * class name the TSX reads but the CSS module does not define (the value is
 * `undefined`, so the element loses its styling without any error), and a
 * styling value outside the plugin UI standard. This spec asserts both from the
 * source text; it is not a substitute for measuring the rendered box in a
 * browser.
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/** One stylesheet and the components that style themselves from it. */
interface StyleSheet {
  readonly name: string
  readonly cssPath: string
  readonly components: readonly string[]
  /**
   * Whether the sheet styles a raw form control of its own.
   *
   * Only such a sheet has to carry the focus ring itself: everything else
   * renders `@deepseek-ai/dsh-client-ui-primitives`, which owns its own.
   */
  readonly stylesRawControls: boolean
}

const SHEETS: readonly StyleSheet[] = [
  {
    name: 'McpSection.module.css',
    cssPath: '../src/client/McpSection.module.css',
    components: [
      '../src/client/McpSection.tsx',
      '../src/client/McpEditor.tsx',
      '../src/client/McpTargetSelect.tsx',
    ],
    stylesRawControls: true,
  },
  {
    // The auto-close group is built from the context-budget panel's blocks.
    name: 'McpOptimizeSection.module.css',
    cssPath: '../src/client/McpOptimizeSection.module.css',
    components: ['../src/client/McpOptimizeSection.tsx', '../src/client/McpLifecycleSection.tsx'],
    stylesRawControls: false,
  },
  {
    name: 'McpLifecycleControl.module.css',
    cssPath: '../src/client/McpLifecycleControl.module.css',
    components: ['../src/client/McpLifecycleControl.tsx'],
    stylesRawControls: false,
  },
]

/** Read one file next to this spec. */
function read(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8')
}

/** Source with comments blanked, so commented-out declarations never match. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Every class defined by the module, comments removed. */
function definedClasses(source: string): ReadonlySet<string> {
  const names = new Set<string>()
  for (const match of source.matchAll(/\.([A-Za-z][A-Za-z0-9_-]*)/g)) {
    const name = match[1]
    if (name !== undefined) names.add(name)
  }
  return names
}

/** Every `css.<name>` lookup one component performs. */
function referencedClasses(source: string): readonly string[] {
  return [...source.matchAll(/css\.([A-Za-z][A-Za-z0-9_]*)/g)]
    .map(match => match[1])
    .filter((name): name is string => name !== undefined)
}

/** Split a stylesheet into declaration bodies so per-rule rules can be checked. */
function ruleBodies(source: string): readonly string[] {
  return [...source.matchAll(/\{([^{}]*)\}/g)].map(match => match[1] ?? '')
}

describe.each(SHEETS)('$name class names', (sheet) => {
  const css = withoutComments(read(sheet.cssPath))
  const defined = definedClasses(css)

  it('defines every class the components look up', () => {
    for (const path of sheet.components) {
      const missing = referencedClasses(read(path)).filter(name => !defined.has(name))
      expect(missing, `${path} references classes the module does not define`).toEqual([])
    }
  })

  it('has no class the components never look up', () => {
    const referenced = new Set(sheet.components.flatMap(path => referencedClasses(read(path))))
    expect([...defined].filter(name => !referenced.has(name)).sort()).toEqual([])
  })
})

describe('the section container', () => {
  const text = (path: string): string => withoutComments(read(path))

  it('is queried by name only from the sheet that declares it', () => {
    // The build hashes a container name per style file, so `@container
    // mcp-manager` reaches the section's container from its own sheet alone:
    // written anywhere else, it names a container nothing declares. Another
    // sheet asks for a narrow-panel change through a custom property that the
    // declaring sheet sets on an element inside the container.
    const declares = SHEETS.filter(sheet => /container:\s*mcp-manager\b/.test(text(sheet.cssPath)))
    const queries = SHEETS.filter(sheet => /@container\s+mcp-manager\b/.test(text(sheet.cssPath)))
    expect(declares.map(sheet => sheet.name)).toEqual(['McpSection.module.css'])
    expect(queries.map(sheet => sheet.name)).toEqual(['McpSection.module.css'])
  })

  it('carries the switch another sheet reads for a narrow panel', () => {
    const section = text('../src/client/McpSection.module.css')
    const reading = SHEETS.filter(sheet => /var\(--mcp-row-head-wrap\b/.test(text(sheet.cssPath)))
    expect(reading.map(sheet => sheet.name)).toEqual(['McpOptimizeSection.module.css', 'McpLifecycleControl.module.css'])
    for (const sheet of reading) {
      // Read inside a rule of the narrow-panel block, not a query of its own.
      expect(text(sheet.cssPath)).not.toMatch(/@container/)
    }
    // Set inside the section's own narrow-panel block, which ends at the first
    // rule closed at the left margin — and on the panel inside the container,
    // not on the container: no element is styled by a query on its own size.
    const from = section.indexOf('@container mcp-manager (max-width: 480px) {')
    expect(from).toBeGreaterThanOrEqual(0)
    const block = section.slice(from, section.indexOf('\n}', from))
    expect(block).toMatch(/\.tabPanel \{\s*--mcp-row-head-wrap: wrap;/)
    expect(block).not.toMatch(/\.section\s*\{/)
    // The settings panel is inside the container, names itself a tab panel in
    // its own tag, and nothing closes it before the rows that read the switch.
    // Read from the panel's own tag to the tag's end: a match that may run on
    // would take a nested element, or the servers panel, for this one.
    const page = read('../src/client/McpSection.tsx')
    /** How few `<div` a piece of markup has open anywhere in it, and at its end. */
    const divDepths = (piece: string): { readonly lowest: number; readonly end: number } => {
      let depth = 0
      let lowest = 0
      // In order of appearance, and a self-closing `<div />` opens nothing.
      for (const token of piece.matchAll(/<div\b(?![^>]*\/>)|<\/div>/g)) {
        depth += token[0] === '</div>' ? -1 : 1
        lowest = Math.min(lowest, depth)
      }
      return { lowest, end: depth }
    }
    const container = page.indexOf('className={css.section}>')
    const panel = page.indexOf('id={`${tabsId}-settings-panel`}')
    const rows = page.indexOf('<McpOptimizeSection', panel)
    expect(container).toBeGreaterThanOrEqual(0)
    expect(panel).toBeGreaterThan(container)
    expect(rows).toBeGreaterThan(panel)
    expect(page.slice(panel, page.indexOf('>', panel))).toMatch(/className=\{css\.tabPanel\}/)
    expect(page.slice(panel, rows)).not.toMatch(/<\/div>/)
    // The container is still open where the panel begins, and never closed
    // in between: the one div left open is the panel's own. Had the container
    // closed first — for a new wrapper or for good — fewer than none would be.
    expect(divDepths(page.slice(container, panel))).toEqual({ lowest: 0, end: 1 })
  })
})

describe.each(SHEETS)('$name standard', (sheet) => {
  const css = withoutComments(read(sheet.cssPath))

  it('uses semantic alias tokens, never literal colours', () => {
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([])
    expect(css.match(/\brgba?\(|\bhsla?\(/g) ?? []).toEqual([])
  })

  it('never falls back to a literal colour inside var()', () => {
    expect(css.match(/var\(\s*--[a-z0-9-]+\s*,\s*(#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\()/g) ?? []).toEqual([])
  })

  it('always resolves the focus-ring colour with a fallback', () => {
    const rings = css.match(/var\(--dsw-focus-ring-color[^)]*\)/g) ?? []
    if (sheet.stylesRawControls) expect(rings.length).toBeGreaterThan(0)
    for (const ring of rings) expect(ring).toContain('--dsw-alias-state-business-primary')
  })

  it('pairs every font size with a line height', () => {
    for (const body of ruleBodies(css)) {
      if (!/font-size\s*:/.test(body)) continue
      expect(/line-height\s*:/.test(body) || /(^|[;{\s])font\s*:/.test(body), body).toBe(true)
    }
  })

  it('uses the role radius scale or a token, never a local value', () => {
    const allowed = new Set(['0', '0px', '50%', '100%', '999px', 'inherit', 'initial', 'unset', 'auto'])
    for (const body of ruleBodies(css)) {
      for (const declaration of body.matchAll(/border-radius\s*:\s*([^;]+)/g)) {
        for (const part of (declaration[1] ?? '').split(/[\s/]+/)) {
          const value = part.trim()
          if (value === '') continue
          if (allowed.has(value)) continue
          expect(value, `off-scale radius in ${body}`).toMatch(/var\(--dsw-radius-|calc\(|%$/)
        }
      }
    }
  })

  it('lists transitions per property and disables them under reduced motion', () => {
    expect(css.match(/transition:\s*[^;]*\ball\b/g) ?? []).toEqual([])
    if (/transition\s*:/.test(css)) expect(css).toMatch(/prefers-reduced-motion/)
  })

  it('never paints a thicker neutral hairline than the shared 0.5px', () => {
    const neutral = [...css.matchAll(/border(?:-(?:top|right|bottom|left))?\s*:\s*([0-9.]+)px\s+solid\s+var\(--dsw-alias-border-[a-z0-9-]+\)/g)]
    for (const declaration of neutral) expect(declaration[1]).toBe('0.5')
  })
})

describe('editor dialog sizing', () => {
  const section = withoutComments(read('../src/client/McpSection.module.css'))

  it('beats the host Modal default width regardless of stylesheet order', () => {
    // Host DocumentStyles can insert @deepseek-ai/dsh-client-ui-primitives
    // after this plugin's manual <style> tag; doubled class selectors keep
    // specificity (0,2,0) above Modal.module.css `.dialog` (0,1,0).
    expect(section).toMatch(/\.mcpEditorDialog\.mcpEditorDialog\s*\{[^}]*width:\s*min\(640px,\s*100%\);/s)
    expect(section).toMatch(/\.mcpEditorDialog\.mcpEditorDialog\s*\{[^}]*max-height:\s*100%;/s)
    expect(section).toMatch(/\.mcpEditorContent\.mcpEditorContent\s*\{[^}]*min-height:\s*0;/s)
  })

  it('widens and deepens the editor dialog when opened from the standalone sidebar panel', () => {
    expect(section).toMatch(/\.mcpEditorDialog\.mcpEditorDialogStandalone\s*\{[^}]*--mcp-editor-body-max:\s*min\(78dvh,\s*760px\);/s)
    expect(section).toMatch(/\.mcpEditorDialog\.mcpEditorDialogStandalone\s*\{[^}]*width:\s*min\(760px,\s*100%\);/s)
    expect(section).toMatch(/\.mcpEditorDialogStandalone\s+\.formJson\s*\{[^}]*min-height:\s*260px;/s)
  })
})
