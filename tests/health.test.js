const test = require('node:test');
const assert = require('node:assert');
const app = require('../server');

test('/api/health 가 200 과 ok 를 돌려준다', async () => {
    const srv = app.listen(0);
    try {
        const { port } = srv.address();
        const r = await fetch(`http://127.0.0.1:${port}/api/health`);
        assert.strictEqual(r.status, 200);
        const j = await r.json();
        assert.strictEqual(j.ok, true);
        assert.strictEqual(j.app, 'zzoom-class');
    } finally { srv.close(); }
});
