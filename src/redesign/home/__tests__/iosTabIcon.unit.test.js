// The iOS tab icon: the selected tab has a filled icon and the others a line icon, on every iOS
// version (accessibility rule 3: colour is not the only sign).
import {TAB_ICONS, iosTabIcon} from '../tabs';

describe('iosTabIcon', () => {
  it('selected tab filled, other tabs line', () => {
    expect(iosTabIcon('Home', 'a', true)).toEqual({type: 'image', source: TAB_ICONS.Home.imageFilled});
    expect(iosTabIcon('Home', 'a', false)).toEqual({type: 'image', source: TAB_ICONS.Home.image});
    expect(TAB_ICONS.Money.imageFilled).not.toBe(TAB_ICONS.Money.image);
  });

  it('Account: filled symbol when selected, plain symbol when not', () => {
    expect(iosTabIcon('Account', 'M', true)).toEqual({type: 'sfSymbol', name: 'm.circle.fill'});
    expect(iosTabIcon('Account', 'M', false)).toEqual({type: 'sfSymbol', name: 'm.circle'});
    expect(iosTabIcon('Account', '7', true).name).toBe('person.crop.circle.fill');
    expect(iosTabIcon('Account', '7', false).name).toBe('person.crop.circle');
    expect(iosTabIcon('Account', undefined, false).name).toBe('person.crop.circle');
  });
});
