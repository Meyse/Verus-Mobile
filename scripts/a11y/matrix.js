#!/usr/bin/env node
// `corepack pnpm a11y:matrix`: the accessibility matrix of src/redesign. One row per screen, one
// column per rule of .claude/skills/accessibility/SKILL.md, for iOS and for Android.
//   Tool rules come from the same checks as `corepack pnpm a11y` (run.js, staticCheck.js).
//   Hand rules come from docs/accessibility/hand-checks.json.
//   Screens and rule levels: scripts/a11y/screens.js.
// Writes build/a11y-matrix.html (one page, data inside). `--json` prints the data instead.
// It reports; it never fails. The gate stays `corepack pnpm a11y`.
const fs = require('fs');
const path = require('path');
const {execSync} = require('child_process');
const staticCheck = require('./staticCheck');
const {pairResults, lint} = require('./run');
const {RULES, SCREENS, WHERE} = require('./screens');

const ROOT = path.resolve(__dirname, '../..');
const PLATFORMS = ['ios', 'android'];
const RANK = {fail: 0, floor: 1, top: 2};
const worst = (states) => states.reduce((a, b) => (a == null || RANK[b] < RANK[a] ? b : a), null);

// The screen that owns a file: the longest matching path; else Shared parts.
const owners = SCREENS.flatMap((s) => s.files.map((f) => ({id: s.id, f}))).sort((a, b) => b.f.length - a.f.length);
function screenOf(file, unmapped) {
  const hit = owners.find((o) => (o.f.endsWith('/') ? file.startsWith(o.f) : file === o.f));
  if (hit) return hit.id;
  unmapped.add(`file ${file}`);
  return 'shared';
}

// A static finding on a platform: rule 4 values name the platform ("ios 40 x 40 (needs 44); android ...").
function platformsOf(f) {
  if (f.rule !== 4) return PLATFORMS;
  const v = String(f.value);
  const p = PLATFORMS.filter((x) => v.includes(x));
  return p.length ? p : PLATFORMS;
}

// Findings that state an accepted exception (an `a11y-reason:`), not a lower level.
const isException = (f) => f.level === 'warn' && /a11y-reason/.test(f.message);

function collect() {
  const unmapped = new Set();
  const items = []; // {screen, rule, platforms, state, kind, text, ref}

  for (const p of pairResults()) {
    const rule = p.kind === 'graphic' ? 2 : 1;
    const target = p.target ? `, target ${p.target}:1` : '';
    for (const seg of p.where.split('; ')) {
      const i = seg.indexOf(': ');
      const label = i < 0 ? seg : seg.slice(0, i);
      const ids = WHERE[label] ?? (unmapped.add(`contrast pair "${label}"`), ['shared']);
      const platforms = label.startsWith('Android') ? ['android'] : PLATFORMS;
      for (const screen of ids) {
        items.push({screen, rule, platforms, state: p.level, kind: 'pair', text: `${p.ratio.toFixed(2)}:1 (needs ${p.minimum}:1${target}). ${p.what}`, ref: `${p.file}:${p.line}`});
      }
    }
  }

  const findings = [...lint(), ...staticCheck.run()];
  for (const f of findings) {
    if (f.rule <= 2 && !isException(f)) continue; // contrast is measured from the pairs above
    const screen = screenOf(f.file, unmapped);
    const state = f.level === 'fail' ? 'fail' : isException(f) ? null : 'floor';
    items.push({screen, rule: f.rule, platforms: platformsOf(f), state, kind: state ? 'finding' : 'exception', text: `${f.value ? `${f.value}. ` : ''}${f.message}`, ref: `${f.file}:${f.line}`});
  }

  const hand = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/accessibility/hand-checks.json'), 'utf8')).checks;
  for (const h of hand) {
    if (!SCREENS.some((s) => s.id === h.screen)) unmapped.add(`hand check screen "${h.screen}"`);
  }
  return {items, hand, unmapped: [...unmapped].sort()};
}

function cell(screen, rule, platform, items, hand) {
  const mine = items.filter((x) => x.screen === screen.id && x.rule === rule.no && x.platforms.includes(platform));
  const checks = hand.filter((h) => h.screen === screen.id && h.rule === rule.no && (h.platform === platform || h.platform === 'both'));
  if (checks.some((h) => h.result === 'na')) return {state: 'na', items: mine, checks};

  let tool = null;
  if (rule.tool) {
    const states = mine.map((x) => x.state).filter(Boolean);
    // Contrast is known only for the pairs in the table; other tool rules scan the screen's files.
    tool = rule.no <= 2 ? worst(states) : worst(['top', ...states]);
  }
  let handState = null;
  if (rule.hand && checks.length) {
    handState = worst(checks.map((h) => (h.result === 'fail' ? 'fail' : h.level && h.level !== rule.top ? 'floor' : 'top')));
  }
  const known = [tool, handState].filter(Boolean);
  if (!known.length) return {state: 'unchecked', items: mine, checks};
  // A rule that needs a person too is "open" until a hand check exists.
  const open = rule.hand && rule.tool && !handState;
  return {state: worst(known), open, items: mine, checks};
}

function score(cells) {
  const applicable = cells.filter((c) => c.state !== 'na');
  const checked = applicable.filter((c) => c.state !== 'unchecked');
  const top = checked.filter((c) => c.state === 'top').length;
  return {
    fails: applicable.filter((c) => c.state === 'fail').length,
    applicable: applicable.length,
    checked: checked.length,
    complete: checked.filter((c) => !c.open).length,
    top,
    target: checked.length ? Math.round((top / checked.length) * 100) : 0,
    coverage: applicable.length ? Math.round((checked.filter((c) => !c.open).length / applicable.length) * 100) : 0,
  };
}

function build() {
  const {items, hand, unmapped} = collect();
  const platforms = {};
  for (const platform of PLATFORMS) {
    const rows = SCREENS.map((s) => ({id: s.id, cells: RULES.map((r) => cell(s, r, platform, items, hand))}));
    const all = rows.flatMap((r) => r.cells);
    platforms[platform] = {
      rows,
      total: score(all),
      rules: RULES.map((r, i) => score(rows.map((row) => row.cells[i]))),
    };
  }
  let commit = '';
  try {
    commit = execSync('git rev-parse --short HEAD', {cwd: ROOT, encoding: 'utf8'}).trim();
    if (execSync('git status --porcelain -- src/redesign docs/accessibility', {cwd: ROOT, encoding: 'utf8'}).trim()) commit += ' + uncommitted changes';
  } catch (e) {}
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const made = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  return {made, commit, rules: RULES, screens: SCREENS.map(({id, area, name}) => ({id, area, name})), platforms, unmapped};
}

function main() {
  const data = build();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  const template = fs.readFileSync(path.join(__dirname, 'matrixPage.html'), 'utf8');
  // The data goes in a JSON script tag; "<" is escaped so no text in it can end the tag.
  const html = template.replace('__DATA__', () => JSON.stringify(data).replace(/</g, '\\u003c'));
  const out = path.join(ROOT, 'build/a11y-matrix.html');
  fs.mkdirSync(path.dirname(out), {recursive: true});
  fs.writeFileSync(out, html);
  for (const p of PLATFORMS) {
    const t = data.platforms[p].total;
    console.log(`${p}: ${t.fails} below the floor, ${t.target} % of checked cells at the top level, ${t.coverage} % of cells fully checked`);
  }
  if (data.unmapped.length) console.log(`Not in scripts/a11y/screens.js (counted under Shared parts): ${data.unmapped.join(', ')}`);
  console.log(`Wrote ${path.relative(ROOT, out)}`);
}

if (require.main === module) main();

module.exports = {build};
