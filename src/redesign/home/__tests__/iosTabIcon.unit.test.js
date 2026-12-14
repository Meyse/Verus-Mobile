// The iOS tab icon: iOS 15 to 18 shows a filled icon for the selected tab (accessibility rule 3);
// iOS 26 and later keeps the line icon (the system capsule marks the selected tab).
import {TAB_ICONS, iosTabIcon} from '../tabs';

describe('iosTabIcon', () => {
  it('iOS below 26: selected tab filled, other tabs line', () => {
    expect(iosTabIcon('Home', 'a', true, false)).toEqual({
      type: 'image',
      source: TAB_ICONS.Home.imageFilled,
    });
    expect(iosTabIcon('Home', 'a', false, false)).toEqual({
      type: 'image',
      source: TAB_ICONS.Home.image,
    });
    expect(TAB_ICONS.Money.imageFilled).not.toBe(TAB_ICONS.Money.image);
  });

  it('iOS 26 and later: always the line image', () => {
    expect(iosTabIcon('Money', 'a', true, true).source).toBe(
      TAB_ICONS.Money.image,
    );
    expect(iosTabIcon('Money', 'a', false, true).source).toBe(
      TAB_ICONS.Money.image,
    );
  });

  it('Account below iOS 26: filled symbol when selected, plain symbol when not', () => {
    expect(iosTabIcon('Account', 'M', true, false)).toEqual({
      type: 'sfSymbol',
      name: 'm.circle.fill',
    });
    expect(iosTabIcon('Account', 'M', false, false)).toEqual({
      type: 'sfSymbol',
      name: 'm.circle',
    });
    expect(iosTabIcon('Account', '7', true, false).name).toBe(
      'person.crop.circle.fill',
    );
    expect(iosTabIcon('Account', '7', false, false).name).toBe(
      'person.crop.circle',
    );
    expect(iosTabIcon('Account', undefined, false, false).name).toBe(
      'person.crop.circle',
    );
  });

  it('Account on iOS 26 and later: filled symbol as before, selected or not', () => {
    expect(iosTabIcon('Account', 'M', false, true).name).toBe('m.circle.fill');
    expect(iosTabIcon('Account', '7', false, true).name).toBe(
      'person.crop.circle.fill',
    );
  });
});
