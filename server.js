// 쭘 수업 서버 — Vercel 서울(icn1) 단일 함수. 정적 파일은 CDN 이 public/ 에서 먼저 서빙한다.
const express = require('express');
const app = express();

// 서비스 계정 값이 읽히는지만 본다(값은 절대 내보내지 않는다). JSON 또는 base64 JSON — AIroom lib/zzoom/fb.js 와 같은 규칙.
function serviceAccountOk(raw = process.env.FIREBASE_SERVICE_ACCOUNT) {
    if (!raw) return false;
    try {
        const sa = JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
        return !!(sa.private_key && sa.client_email && sa.project_id === process.env.FIREBASE_PROJECT_ID);
    } catch { return false; }
}

app.get('/api/health', (req, res) => {
    res.set('Cache-Control', 'no-store').json({
        ok: true,
        app: 'zzoom-class',
        region: process.env.VERCEL_REGION || 'local',
        serviceAccount: serviceAccountOk(),
        at: Date.now()
    });
});

app.use(express.static('public'));

if (require.main === module) {
    const port = process.env.PORT || 3300;
    app.listen(port, () => console.log(`zzoom-class http://localhost:${port}`));
}
module.exports = app;
module.exports.serviceAccountOk = serviceAccountOk;
