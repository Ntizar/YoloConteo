/* api/probe.js — sondeo temporal: ¿qué huella pasa con la key real? (key por POST) */
const { execFile } = require('node:child_process');

module.exports = async (req, res) => {
  const key = (req.body && req.body.key) || process.env.NAN_API_KEY || 'sin-clave';
  const out = { key: key.slice(0, 7) + '…' + key.slice(-4) };
  out.fetch_status = await fetch('https://api.nan.builders/v1/models',
    { headers: { Authorization: '***' + key, 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64)' } })
    .then(x => x.status).catch(e => 'ERR ' + e.message);
  out.curl_status = await new Promise(r => execFile('curl',
    ['-s', '-o', '/dev/null', '-w', '%{http_code}', '-H', 'Authorization: Bearer ' + key,
     '-A', 'Mozilla/5.0 (X11; Linux x86_64)', 'https://api.nan.builders/v1/models'],
    (e, so) => r(e ? 'ERR ' + e.message : so)));
  res.status(200).json(out);
};