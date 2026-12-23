const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../showcase/index.html'), 'utf8');

test('each related tool has a demo and public source link', () => {
  const rows = [...html.matchAll(/<div class="tool-actions">([\s\S]*?)<\/div>/g)];
  assert.equal(rows.length, 5);
  for (const [, row] of rows) {
    assert.match(row, /href="https:\/\/[a-z-]+\.mohammed-km\.in\/?"[^>]*>View<\/a>/);
    assert.equal((row.match(/<a /g) || []).length, 2);
    assert.match(row, /class="mkm-view"/);
    assert.match(row, /class="mkm-gh-link" href="https:\/\/github\.com\/mohd-km(?:\/[a-z-]+|\?tab=repositories&amp;type=public)" target="_blank" rel="noopener noreferrer">\s*<svg width="15" height="15"[^>]*aria-hidden="true">.*<\/svg>\s*<span>GitHub<\/span>\s*<\/a>/);
  }
  assert.ok(html.indexOf('>Connected Tools</h2>') < html.indexOf('>Open-Source Repository</h2>'));
});

test('section links keep their target and support hash-free scrolling', () => {
  for (const [, id] of html.matchAll(/class="mkm-secnav-link[^"]*" href="#([^"]+)"/g)) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  assert.match(html, /<script defer src="\/section-nav\.js\?v=20261223-lg1"><\/script>/);
  const nav = fs.readFileSync(path.join(__dirname, '../showcase/section-nav.js'), 'utf8');
  assert.match(nav, /event\.preventDefault\(\)/);
  assert.match(nav, /history\.replaceState/);
  assert.match(nav, /window\.scrollTo/);
});
