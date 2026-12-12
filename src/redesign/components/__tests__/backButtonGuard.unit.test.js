// Guard for the rule in DESIGN.md "Platform: iOS": a pushed screen of the redesign draws no back
// button of its own on iOS. It uses BackButton or TopBar, which hand the icon and the action to the
// one fixed glass button above the stack (SharedBack in Layout.js). Only the close button of an iOS
// system sheet keeps its own glass (BackButton systemSheet). This is a check of the source: it finds
// a new screen that makes its own glass button, not every way to draw a circle with an arrow.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
// The close button of these iOS system sheets keeps its own glass.
const SYSTEM_SHEETS = ['credentials/SheetScreen.js', 'credentials/ScanRequest.js'];
// Glass that is not a back button: the Home scan button (a tab root, no back button there).
const OWN_GLASS = ['components/Layout.js', 'components/GlassSurface.js', 'components/GlassSurface.ios.js', 'home/HomeScreen.js'];

function sources(dir) {
  return fs.readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(full);
    return /\.js$/.test(entry.name) ? [full] : [];
  });
}

const files = sources(ROOT).map(full => ({
  file: path.relative(ROOT, full).split(path.sep).join('/'),
  text: fs.readFileSync(full, 'utf8'),
}));

describe('iOS back button rule', () => {
  it('only the system sheets give BackButton its own glass', () => {
    // Each <BackButton ... /> element, up to its end.
    const own = files
      .filter(({text}) => (text.match(/<BackButton\b[\s\S]*?\/>/g) ?? []).some(tag => /\bsystemSheet\b/.test(tag)))
      .map(({file}) => file);
    expect(own.sort()).toEqual([...SYSTEM_SHEETS].sort());
  });

  it('no screen draws a glass button of its own', () => {
    const glass = files
      .filter(({text}) => /\bGlassIconButton\b|from '[./]*\/?(components\/)?GlassSurface'/.test(text))
      .map(({file}) => file);
    expect(glass.filter(file => !OWN_GLASS.includes(file))).toEqual([]);
  });

  it('the removed ownGlass prop is gone', () => {
    expect(files.filter(({text}) => /\bownGlass\b/.test(text)).map(({file}) => file)).toEqual([]);
  });
});
