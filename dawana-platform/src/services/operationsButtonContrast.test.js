import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import postcss from 'postcss'

const css = postcss.parse(fs.readFileSync(new URL('../pages/Operations.css', import.meta.url), 'utf8'))
const selectorRule = selector => {
  const matches = []
  css.walkRules(rule => { if (rule.selectors.includes(selector)) matches.push(rule) })
  assert.ok(matches.length > 0, selector)
  return Object.fromEntries(matches.flatMap(rule => rule.nodes.filter(node => node.type === 'decl').map(node => [node.prop, node.value])))
}
function luminance(hex) {
  assert.match(hex, /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i)
  let value = hex.slice(1)
  if (value.length === 3) value = [...value].map(ch => ch.repeat(2)).join('')
  const channels = [0, 2, 4].map(offset => parseInt(value.slice(offset, offset + 2), 16) / 255)
    .map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (values[1] + .05) / (values[0] + .05)
}

test('Camp Management secondary hover cannot override primary action styling', () => {
  const hover = selectorRule('.ops-app .cm-page button[type="button"]:not(.ops-button-primary):hover:not(:disabled)')
  assert.equal(hover.background, 'var(--panel-green)')
  css.walkRules(rule => {
    if (rule.nodes.some(node => node.type === 'decl' && node.prop === 'background' && node.value === 'var(--panel-green)')) {
      for (const selector of rule.selectors) {
        if (selector.includes('.cm-page button') && selector.includes(':hover')) assert.ok(selector.includes(':not(.ops-button-primary)'), selector)
      }
    }
  })
})

test('Camp Management primary buttons retain a high-contrast foreground/background pair on hover in Light and Dark', () => {
  const base = selectorRule('.ops-app.ops-executive .cm-page .ops-button-primary')
  const hover = selectorRule('.ops-app.ops-executive .cm-page .ops-button-primary:hover:not(:disabled)')
  assert.equal(base.background, 'var(--ops-ex-accent)')
  assert.equal(base.color, 'var(--ops-ex-on-accent)')
  assert.equal(base['border-color'], base.background)
  assert.equal(hover.background, 'var(--ops-ex-accent-hover)')
  assert.equal(hover.color, 'var(--ops-ex-on-accent)')
  assert.equal(hover['border-color'], hover.background)
  const light = selectorRule('.ops-app.ops-executive')
  const dark = {...light, ...selectorRule('[data-theme="dark"] .ops-app.ops-executive')}
  for (const [theme, palette] of Object.entries({light, dark})) {
    for (const key of ['--ops-ex-accent', '--ops-ex-accent-hover']) {
      assert.ok(contrast(palette['--ops-ex-on-accent'], palette[key]) >= 4.5, theme + ' ' + key)
    }
  }
})
