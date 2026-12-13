'use strict';
// public/shapes.js(ES 모듈, 원본) → lib/shapes.js(서버용 사본). Vercel 함수는 require(esm)을 못 한다(2026-12-12 실제로 겪음).
// public/shapes.js 를 고치면: node scripts/build-shapes.js   (tests/server.test.js 가 두 파일이 같은지 본다)
const fs = require('node:fs'), path = require('node:path');
const root = path.join(__dirname, '..');
function build() {
    const src = fs.readFileSync(path.join(root, 'public/shapes.js'), 'utf8').replace(/\r\n/g, '\n');
    const names = [];
    const body = src.replace(/^export (const|class|function) (\w+)/gm, (m, k, n) => { names.push(n); return `${k} ${n}`; });
    if (/^(export|import) /m.test(body)) throw new Error('바꾸지 못한 import/export 가 있다');
    return `'use strict';\n// 자동 생성(scripts/build-shapes.js). 손으로 고치지 말고 public/shapes.js 를 고친 뒤 다시 만든다.\n${body.trimEnd()}\nmodule.exports = { ${names.join(', ')} };\n`;
}
module.exports = { build };
if (require.main === module) { fs.writeFileSync(path.join(root, 'lib/shapes.js'), build()); console.log('lib/shapes.js 만듦'); }
