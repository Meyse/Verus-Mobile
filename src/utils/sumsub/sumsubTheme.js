// Theme for the native Sumsub screens (identity check), from the Valu design tokens
// (src/redesign/theme/tokens.js, DESIGN.md "Colour", "Radii", "Typography").
// Keys: https://docs.sumsub.com/docs/plugins-customization
//
// The app is dark only, so every colour has the same value for light and dark.
// Keys that sit under text get solid colours: the alpha tokens are blended onto #292929
// (for example the border #FFFFFF1A becomes #3E3E3E).

const colour = (hex) => ({light: hex, dark: hex});

const colors = {
  // Common
  navigationBarItem: '#FFFFFFFF',
  alertTint: '#1F89FAFF',

  // Backgrounds
  backgroundCommon: '#292929FF',
  backgroundNeutral: '#1F1F1FFF',
  backgroundCritical: '#4B3434FF', // error at 16 % on the surface
  backgroundSuccess: '#2D4631FF', // success at 16 % on the surface
  backgroundWarning: '#4B4534FF', // highlight at 16 % on the surface
  backgroundInfo: '#27384AFF', // accent at 16 % on the surface
  bottomSheetBackground: '#292929FF',
  bottomSheetHandle: '#737373FF',

  // Content
  cameraBackground: '#000000FF',
  cameraBackgroundOverlay: '#00000080', // scanner scrim, black at 50 %
  cameraContent: '#FFFFFFFF',
  cardBorderedBackground: '#1F1F1FFF',
  cardPlainBackground: '#1F1F1FFF',
  contentStrong: '#FFFFFFFF',
  contentNeutral: '#EBEBEBFF',
  contentWeak: '#737373FF',
  contentLink: '#1F89FAFF',
  contentInfo: '#1F89FAFF',
  contentSuccess: '#42DF5EFF',
  contentWarning: '#FFD56FFF',
  contentCritical: '#FF6B6BFF',

  // Fields
  fieldBackground: '#272727FF',
  fieldBackgroundInvalid: '#412F2FFF',
  fieldBorder: '#3E3E3EFF',
  fieldContent: '#FFFFFFFF',
  fieldPlaceholder: '#7D7D7DFF', // white at 40 % on the field
  fieldTint: '#1F89FAFF',

  // List
  listSelectedItemBackground: '#3D3D3DFF',
  listSeparator: '#3E3E3EFF',

  // Primary button: white fill, dark label
  primaryButtonBackground: '#FAFAFAFF',
  primaryButtonBackgroundHighlighted: '#E3E3E3FF',
  primaryButtonBackgroundDisabled: '#3D3D3DFF',
  primaryButtonContent: '#3D3D3DFF',
  primaryButtonContentHighlighted: '#3D3D3DFF',
  primaryButtonContentDisabled: '#737373FF',

  // Secondary button: the round icon button fill (white at 10 %) on the surface
  secondaryButtonBackground: '#3E3E3EFF',
  secondaryButtonBackgroundHighlighted: '#4B4B4BFF',
  secondaryButtonBackgroundDisabled: '#333333FF',
  secondaryButtonContent: '#FFFFFFFF',
  secondaryButtonContentHighlighted: '#FFFFFFFF',
  secondaryButtonContentDisabled: '#737373FF',
};

const iosColors = {
  toolbarTint: '#FFFFFFFF',
  toolbarBackground: '#292929FF',
};

const androidColors = {
  statusBarColor: '#292929FF',
};

const metrics = {
  buttonCornerRadius: 24,
  buttonHeight: 50,
  fieldCornerRadius: 30,
  cardCornerRadius: 24,
  bottomSheetCornerRadius: 24,
};

// Inter is bundled natively and registered on iOS (Info.plist UIAppFonts), so the iOS SDK can
// find it by name. Android keeps the SDK fonts: the plugin's Android font loading for React
// Native is not documented, and Inter is only an asset file there.
const iosFonts = {
  headline1: {name: 'Inter18pt-SemiBold', size: 28},
  headline2: {name: 'Inter18pt-SemiBold', size: 20},
  subtitle1: {name: 'Inter18pt-SemiBold', size: 16},
  subtitle2: {name: 'Inter18pt-SemiBold', size: 14},
  body: {name: 'Inter18pt-Regular', size: 14},
  caption: {name: 'Inter18pt-Regular', size: 12},
};

const mapColours = (map) =>
  Object.fromEntries(Object.entries(map).map(([key, hex]) => [key, colour(hex)]));

export const sumsubTheme = {
  universal: {
    colors: mapColours(colors),
    metrics,
  },
  ios: {
    colors: mapColours(iosColors),
    fonts: iosFonts,
  },
  android: {
    colors: mapColours(androidColors),
  },
};
