const fs = require('fs');
const { optimizeGlb } = require('../server/services/optimize');
(async () => {
  const [src, dst] = process.argv.slice(2);
  const t = Date.now();
  const out = await optimizeGlb(fs.readFileSync(src));
  fs.writeFileSync(dst, out);
  console.log(dst, (out.length / 1e6).toFixed(1), 'MB', ((Date.now() - t) / 1000).toFixed(0), 's');
})();
