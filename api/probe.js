/* api/probe.js — sondeo temporal: ¿hay curl en el runtime de Vercel y qué huella pasa? */
const { execFile } = require('node:child_process');

module.exports = async (req, res) => {
  const out = {};
  out.node = process.version;
  out.curl_version = await new Promise(r => execFile('curl', ['--version'], (e, so) => r(e ? 'ERR ' + e.message : so.split('\n')[0])));
  out.curl_path = await new Promise(r => execFile('sh', ['-c', 'command -v curl || echo none'], (e, so) => r(so.trim())));
  const key = process.env.NAN_API_KEY || 'sin-clave';
  out.fetch_status = await fetch('https://api.nan.builders/v1/models',
    { headers: { Authorization: '***' + key, 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64)' } })
    .then(x => x.status).catch(e => 'ERR ' + e.message);
  out.curl_status = await new Promise(r => execFile('curl',
    ['-s', '-o', '/dev/null', '-w', '%{http_code}', '-H', 'Authorization: Bearer ' + key,
     '-A', 'Mozilla/5.0 (X11; Linux x86_64)', 'https://api.nan.builders/v1/models'],
    (e, so) => r(e ? 'ERR ' + e.message : so)));
  res.status(200).json(out);
};