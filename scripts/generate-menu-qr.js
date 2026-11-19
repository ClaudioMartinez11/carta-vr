const fs = require('node:fs/promises');
const path = require('node:path');
const QRCode = require('qrcode');

async function main() {
  const siteUrl = process.env.DEPLOY_PRIME_URL || process.env.URL || 'https://carta-vr.netlify.app';
  const menuUrl = new URL('/menu/demo', siteUrl).toString();
  const outputPath = path.join(__dirname, '..', 'public', 'img', 'menu-demo-qr.svg');
  const svg = await QRCode.toString(menuUrl, {
    type: 'svg',
    errorCorrectionLevel: 'Q',
    margin: 1,
    width: 240,
    color: { dark: '#15100c', light: '#ffffff' },
  });

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, svg, 'utf8');
  console.log(`Generated menu QR for ${menuUrl}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
