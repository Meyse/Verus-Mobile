// Load an ES module of src/redesign/theme in plain Node (React Native stubbed: tokens.js only reads
// Platform.OS). Used by run.js (contrast report) and staticCheck.js (colour table check).
const path = require('path');
const babel = require('@babel/core');

const cache = {};
function load(file) {
  if (cache[file]) return cache[file].exports;
  const {code} = babel.transformFileSync(file, {babelrc: false, configFile: false, plugins: ['@babel/plugin-transform-modules-commonjs']});
  const mod = {exports: {}};
  cache[file] = mod;
  const req = (id) => {
    if (id === 'react-native') return {Platform: {OS: 'ios', select: (o) => o.ios ?? o.default}};
    if (id.startsWith('.')) return load(path.resolve(path.dirname(file), id.endsWith('.js') ? id : `${id}.js`));
    return require(id);
  };
  new Function('exports', 'require', 'module', code)(mod.exports, req, mod);
  return mod.exports;
}

module.exports = {load};
