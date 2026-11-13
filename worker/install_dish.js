const fs = require('fs');
const path = require('path');
const { fitGlbToDiameter } = require('../server/services/glb');
const { optimizeGlb } = require('../server/services/optimize');

const [src, dishDir, diameterCm] = process.argv.slice(2);
(async () => {
  const target = path.join(dishDir, 'model.glb');
  const backup = path.join(dishDir, 'model.prev.glb');
  if (fs.existsSync(target) && !fs.existsSync(backup)) fs.copyFileSync(target, backup);
  const fitted = await fitGlbToDiameter(await optimizeGlb(fs.readFileSync(src)), Number(diameterCm));
  fs.writeFileSync(target, fitted);
  console.log('installed', target, (fitted.length / 1e6).toFixed(1), 'MB');
})();
