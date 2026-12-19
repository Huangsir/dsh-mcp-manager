// build-client.mjs — bundle src/client into the DSH client-loader handoff format.
// window.__ModuleLoader__.load({ id, factory }). react + @deepseek-ai/* external.
// CSS modules compiled with lightningcss; `.module.css` -> hashed class map + <style> inject.
// A sheet's tag is named after its file and its bytes, and takes the place of
// whatever an earlier build left under that file's name.
import { rolldown } from 'rolldown'
import { transform } from 'lightningcss'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(fileURLToPath(import.meta.url))
// Protocol identity: this must stay equal to package.json `name`. The Host
// cache-busts changed client artifacts with their content revision.
const HANDOFF_ID = 'dsh-mcp-manager'
const VIRT = '\0dsh-css:'
const SUFFIX = '.mjs'

const banner = 'window.__ModuleLoader__.load({ id: ' + JSON.stringify(HANDOFF_ID) + ', factory: (require) => {'
const footer = 'return module.exports; } });'
const intro = 'var module = { exports: {} }; var exports = module.exports;'

const cssModulePlugin = {
  name: 'dsh-css-modules-inline',
  resolveId(source, importer) {
    if (!source.endsWith('.module.css')) return null
    const abs = importer ? join(dirname(importer), source) : source
    return VIRT + abs + SUFFIX
  },
  async load(id) {
    if (!id.startsWith(VIRT)) return null
    const fileId = id.slice(VIRT.length, -SUFFIX.length)
    this.addWatchFile?.(fileId)
    const css = await readFile(fileId)
    const { code, exports: cssExports } = transform({
      filename: fileId,
      code: css,
      cssModules: { pattern: '[hash]_[local]' },
      minify: true,
    })
    const classMap = {}
    // lightningcss's `exports` object carries no stable key order, so an
    // unsorted walk emits the same entries in a different sequence on every
    // build: behaviourally identical, but a different byte-for-byte artifact
    // and a spurious diff in the committed lib/. Sort the local names.
    for (const local of Object.keys(cssExports ?? {}).sort()) {
      classMap[local] = cssExports[local].name
    }
    const cssText = String(code)
    // The tag carries the sheet's bytes, not only its file name. The client
    // module is swapped in place when a plugin update lands on a page that is
    // not reloaded: a tag named after the file alone is already there, holding
    // the previous build's rules, and this build's would never be injected —
    // the new markup would render under the old stylesheet.
    const fileTag = HANDOFF_ID + '/' + fileId.split(/[\\/]/).pop()
    const tagId = fileTag + '@' + createHash('sha256').update(cssText).digest('hex').slice(0, 12)
    return [
      'const css = ' + JSON.stringify(cssText) + ';',
      'const tagId = ' + JSON.stringify(tagId) + ';',
      'const fileTag = ' + JSON.stringify(fileTag) + ';',
      "if (typeof document !== 'undefined' && document.querySelector('style[data-plugin-css=' + JSON.stringify(tagId) + ']') === null) {",
      // An earlier build's sheet for this file — unversioned or versioned —
      // gives way where it stands, so the order of stylesheets in the document
      // is the same as on a fresh load.
      "  const stale = [...document.querySelectorAll('style[data-plugin-css]')].filter((el) => {",
      '    const id = el.dataset.pluginCss;',
      "    return id === fileTag || id.startsWith(fileTag + '@');",
      '  });',
      "  const tag = document.createElement('style');",
      '  tag.dataset.pluginCss = tagId;',
      '  tag.textContent = css;',
      '  if (stale.length === 0) document.head.appendChild(tag);',
      '  else { stale[0].before(tag); for (const el of stale) el.remove(); }',
      '}',
      'export default ' + JSON.stringify(classMap) + ';',
    ].join('\n')
  },
}

const bundle = await rolldown({
  input: join(root, 'src', 'client', 'index.ts'),
  platform: 'browser',
  // This import-free static helper is shared source, not a dynamic Client plugin.
  external: [/^react$/, /^react\//, /^@deepseek-ai\/(?!dsh-agent-preset-registry\/display$)/],
  plugins: [cssModulePlugin],
})
await bundle.write({ format: 'cjs', file: join(root, 'lib', 'client.js'), banner, footer, intro, sourcemap: false })
console.log('lib/client.js written (ModuleLoader handoff bundle)')
