const fs = require('fs'), os = require('os'), path = require('path');
const dirs = [];
process.on('exit', () => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
module.exports = (nombre) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), nombre + '-')); dirs.push(d); return d; };
