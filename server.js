// 쭘 수업 서버 — Vercel 서울(icn1) 단일 함수. 정적 파일은 CDN 이 public/ 에서 먼저 서빙한다.
const express = require('express');
const app = express();

app.get('/api/health', (req, res) => {
    res.set('Cache-Control', 'no-store').json({
        ok: true,
        app: 'zzoom-class',
        region: process.env.VERCEL_REGION || 'local',
        at: Date.now()
    });
});

app.use(express.static('public'));

if (require.main === module) {
    const port = process.env.PORT || 3300;
    app.listen(port, () => console.log(`zzoom-class http://localhost:${port}`));
}
module.exports = app;
