// The five tabs (Max, 2026-12-08): Home, Credentials, Money, Agents, Account. The Account tab shows
// a tile with the first letter of the open account (AccountTabIcon), not an icon of this table.
// Android draws the same Paper icons as animated parts (AndroidTabIcon.js). The iOS Liquid Glass bar takes SF Symbols or bitmap images,
// not SVG: it gets the same Paper icons as PNGs (assets/tabs, rendered from the SVGs in Icon.js),
// tinted by the bar.
export const TAB_ICONS = {
  Home: {
    icon: 'tabHome',
    image: require('../assets/tabs/tabHome.png'),
    imageFilled: require('../assets/tabs/tabHomeFilled.png'),
  },
  Credentials: {
    icon: 'tabCredentials',
    image: require('../assets/tabs/tabCredentials.png'),
    imageFilled: require('../assets/tabs/tabCredentialsFilled.png'),
  },
  Money: {
    icon: 'tabMoney',
    image: require('../assets/tabs/tabMoney.png'),
    imageFilled: require('../assets/tabs/tabMoneyFilled.png'),
  },
  Agents: {
    icon: 'tabAgents',
    image: require('../assets/tabs/tabAgents.png'),
    imageFilled: require('../assets/tabs/tabAgentsFilled.png'),
  },
  Account: {},
};

// iOS: the system tab bar takes SF Symbols, not views. A letter in a filled circle stands for the
// letter tile ("a.circle.fill" ... "z.circle.fill"); other first letters get a person symbol.
export const iosAccountSymbol = (initial, filled = true) => {
  const letter = String(initial ?? '').toLowerCase();
  const base = /^[a-z]$/.test(letter)
    ? `${letter}.circle`
    : 'person.crop.circle';
  return filled ? `${base}.fill` : base;
};

// The icon of an iOS tab (accessibility rule 3, WCAG 1.4.1: colour is not the only sign of the
// selected tab). On every iOS version the selected tab has a filled icon and the others a line
// icon (Max, 2026-12-14: also on iOS 26, on the system capsule).
export const iosTabIcon = (name, initial, focused) => {
  if (name === 'Account') {
    return {type: 'sfSymbol', name: iosAccountSymbol(initial, focused)};
  }
  const {image, imageFilled} = TAB_ICONS[name];
  return {type: 'image', source: focused ? imageFilled : image};
};

export const PLACEHOLDERS = {
  Credentials: 'Your credentials will show here.',
  Agents: 'Your agents will show here.',
};
