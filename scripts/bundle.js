// Build the single-file copy of the app (used for the hosted claude.ai page).
// Usage: node scripts/bundle.js <output-dir>
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const dist = process.argv[2] || path.join(root, 'dist');
fs.mkdirSync(dist, { recursive: true });
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'css/style.css'), 'utf8');
const scripts = [...html.matchAll(/<script src="(js\/[^"?]+)(?:\?[^"]*)?"><\/script>/g)].map(m => m[1]);
const bodyClean = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>')).replace(/<script[\s\S]*?<\/script>/g, '').trim();
const js = scripts.map(f => `/* ---- ${f} ---- */\n` + fs.readFileSync(path.join(root, f), 'utf8')).join('\n;\n');
if (js.includes('</script')) throw new Error('bundle unsafe: script content contains </script>');
const fontLink = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=EB+Garamond:ital,wght@0,500;0,600;0,700;1,500&display=swap">';
let sampleJs = '';
const soundsDir = path.join(root, 'sounds');
if (fs.existsSync(soundsDir)) {
  const entries = [];
  for (let m = 40; m <= 79; m++) {
    const f = path.join(soundsDir, 'n' + m + '.mp3');
    if (fs.existsSync(f)) entries.push(`n${m}:"data:audio/mpeg;base64,${fs.readFileSync(f).toString('base64')}"`);
  }
  if (entries.length) sampleJs = `<script>window.HG_SAMPLES={${entries.join(',')}};</script>\n`;
}
const out = `<title>Evening Hymns</title>\n${fontLink}\n<style>\n${css}\n</style>\n${bodyClean}\n${sampleJs}<script>\n${js}\n</script>\n`;
fs.writeFileSync(path.join(dist, 'evening-hymns.html'), out);
console.log('bundle:', path.join(dist, 'evening-hymns.html'), Math.round(out.length / 1024) + ' KB,', scripts.length, 'scripts');
