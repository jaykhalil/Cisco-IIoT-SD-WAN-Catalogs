const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'catalog-selector.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const assetRoot = process.env.CATALOG_SITE_DIR || path.join(root, 'docs');

// Run only the repository's own selector code, never catalog/archive content.
// This small DOM fixture exercises selection logic without browser dependencies.
function loadSelector() {
  const nodes = new Map();
  const radios = [];
  function element() {
    const classes = new Set();
    const number = { textContent: '' };
    return {
      style: {}, textContent: '', innerHTML: '', className: '',
      classList: {
        add: (...items) => items.forEach(item => classes.add(item)),
        remove: (...items) => items.forEach(item => classes.delete(item)),
        contains: item => classes.has(item),
        toggle(item, force) {
          const enabled = force === undefined ? !classes.has(item) : force;
          if (enabled) classes.add(item); else classes.delete(item);
          return enabled;
        }
      },
      querySelector: selector => {
        assert.equal(selector, '.step-number');
        return number;
      },
      querySelectorAll: () => []
    };
  }
  for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) nodes.set(id, element());
  for (const [tag] of html.matchAll(/<input\b[^>]*>/g)) {
    const attrs = new Map([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
    if (attrs.get('type') !== 'radio') continue;
    const radio = Object.assign(nodes.get(attrs.get('id')), {
      name: attrs.get('name'), value: attrs.get('value'), disabled: false,
      addEventListener: () => {}
    });
    let checked = /\bchecked\b/.test(tag);
    Object.defineProperty(radio, 'checked', {
      get: () => checked,
      set(value) {
        checked = value;
        if (value) radios.filter(other => other !== radio && other.name === radio.name)
          .forEach(other => { other.checked = false; });
      }
    });
    radios.push(radio);
  }
  const sectionGroups = {
    'solution-step': 'solution', 'deployment-step': 'deployment',
    'roadways-step': 'roadways_platform', 'roadways-cv-step': 'roadways_cv',
    'platform-step': 'platform', 'lte-step': 'lte',
    'single-lte-step': 'primary', 'single-mode-step': 'mode',
    'app-step': 'app_profile', 'dual-mode-step': 'dual_mode'
  };
  for (const [id, group] of Object.entries(sectionGroups)) {
    nodes.get(id).querySelectorAll = () => radios.filter(radio => radio.name === group);
  }
  function queryAll(selector) {
    if (selector === 'input[type="radio"]') return radios;
    const match = selector.match(/^input\[name="([^"]+)"\](?:\[value="([^"]+)"\])?(:checked)?$/);
    assert.ok(match, `Unsupported fixture selector: ${selector}`);
    return radios.filter(radio => radio.name === match[1] &&
      (match[2] === undefined || radio.value === match[2]) && (!match[3] || radio.checked));
  }
  const context = vm.createContext({
    document: {
      getElementById: id => { assert.ok(nodes.has(id), `Missing ID: ${id}`); return nodes.get(id); },
      querySelectorAll: queryAll,
      querySelector: selector => queryAll(selector)[0] || null
    }
  });
  vm.runInContext(script, context, { timeout: 1000 });
  return {
    nodes, radios, results: vm.runInContext('results', context),
    releases: vm.runInContext('catalogReleases', context),
    select(values) {
      for (const [name, value] of Object.entries(values)) {
        assert.ok(radios.some(radio => radio.name === name && radio.value === value), `${name}=${value}`);
        context.setRadioValue(name, value);
      }
      context.syncFlow();
      context.render();
      return nodes.get('result-card').innerHTML;
    }
  };
}

test('IR100x SD-Routing selects the refreshed export and existing minimum release', () => {
  const page = loadSelector();
  const result = page.select({ solution: 'sd_routing', platform: 'ir100x' });
  assert.equal(page.nodes.get('selection-platform').textContent, 'IR100x');
  assert.match(result, /CVP8N_SDR/);
  assert.match(result, /26\.2\.1/);
  assert.match(result, /\.\/IR100x\/CVP8N_SDR\/CVP8N-export-2026-12-10T18_22_18\.tar\.gz/);
  assert.equal(page.nodes.get('lte-step').classList.contains('hidden'), true);
  assert.equal(page.nodes.get('app-step').classList.contains('hidden'), true);
  for (const radio of page.radios) {
    if (radio.name === 'primary' && radio.value === 'cellular') assert.equal(radio.disabled, true);
    if (radio.name === 'mode' && radio.value === 'routed') assert.equal(radio.disabled, true);
  }
});

test('IR100x SD-WAN retains its three catalog choices', () => {
  for (const [primary, mode, title] of [
    ['ethernet', 'dia', 'CVP8N'], ['ethernet', 'routed', 'CVP8R'], ['cellular', 'dia', 'CVP8NX']
  ]) {
    const page = loadSelector();
    const result = page.select({ solution: 'sdwan', platform: 'ir100x', primary, mode });
    assert.match(result, new RegExp(`<h2>${title}</h2>`));
    assert.match(result, /\.\/IR100x\//);
    assert.equal(page.nodes.get('app-step').classList.contains('hidden'), true);
  }
});

test('switching back to SD-WAN re-enables supported alternatives', () => {
  const page = loadSelector();
  page.select({ solution: 'sd_routing', platform: 'ir100x' });
  page.select({ solution: 'sdwan', platform: 'ir1800' });
  assert.equal(page.radios.find(radio => radio.name === 'lte' && radio.value === 'dual').disabled, false);
  assert.equal(page.radios.find(radio => radio.name === 'primary' && radio.value === 'cellular').disabled, false);
  assert.equal(page.nodes.get('lte-step').classList.contains('hidden'), false);
});

test('every published catalog renders and resolves all local downloads', t => {
  const entries = Object.entries(loadSelector().results).filter(([, result]) => result.state === 'match');
  assert.ok(entries.length >= 26);
  t.diagnostic(`Checked ${entries.length} published catalog selections against ${assetRoot}`);
  for (const [key, expected] of entries) {
    const parts = key.split('|');
    const values = { solution: 'sdwan', deployment: 'standard' };
    if (parts[0] === 'sd_routing') values.solution = parts.shift();
    if (parts[0] === 'roadways') {
      values.deployment = parts.shift();
      [values.roadways_platform, values.roadways_cv] = parts;
    } else {
      [values.platform, values.lte] = parts;
      if (values.lte === 'dual') values.dual_mode = parts[2];
      else [values.primary, values.mode, values.app_profile = 'none'] = parts.slice(2);
    }
    const result = loadSelector().select(values);
    assert.ok(result.includes(`<h2>${expected.title}</h2>`), key);
    for (const [, href] of result.matchAll(/href="([^"]+)"/g)) {
      assert.ok(href.startsWith('./'), `Unexpected external path: ${href}`);
      const target = path.resolve(assetRoot, decodeURIComponent(href.split(/[?#]/)[0]));
      assert.ok(target.startsWith(path.resolve(assetRoot) + path.sep), `Out-of-root link: ${href}`);
      assert.ok(fs.existsSync(target), `${key}: missing ${target}`);
    }
  }
});

test('IR100x naming and publication paths are consistent', () => {
  for (const file of ['catalog-selector.html', 'CATALOGS.md', 'mkdocs.yml', 'docs/ir100x.md', 'docs/repo-browser.md']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /IR100[0-9]/i, file);
  }
  assert.equal(fs.readlinkSync(path.join(root, 'docs/IR100x')), '../IR100x');
});
