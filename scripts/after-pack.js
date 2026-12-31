// Normalize packaged permissions; chrome-sandbox needs setuid 4755.
const fs = require('fs');
const path = require('path');
function walk(dir) {
  fs.chmodSync(dir, 0o755);
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) walk(p);
    else if (e.isFile()) {
      if (e.name === 'chrome-sandbox') { fs.chmodSync(p, 0o4755); continue; }
      const mode = fs.statSync(p).mode;
      fs.chmodSync(p, (mode & 0o111) ? 0o755 : 0o644);
    }
  }
}
exports.default = async (context) => { walk(context.appOutDir); };
exports.walk = walk;
