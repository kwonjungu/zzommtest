'use strict';
// 그림 검사: SVG 는 금지 요소(스크립트, 외부 주소, 글자, foreignObject)와 크기, 비트맵은 형식과 크기. 고리 관문(scripts/loop-check.sh)이 부른다
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', 'public', 'assets');
const bad = [];
(function walk(d) {
    for (const f of fs.readdirSync(d)) {
        const p = path.join(d, f), st = fs.statSync(p);
        if (st.isDirectory()) { walk(p); continue; }
        const rel = path.relative(root, p);
        if (/\.svg$/i.test(f)) {
            const s = fs.readFileSync(p, 'utf8');
            if (/<script|\son\w+\s*=|<foreignObject|<image|href\s*=\s*["']https?:|url\(\s*["']?https?:|@import|<text[\s>]/i.test(s)) bad.push(rel + ': 금지 요소');
            if (st.size > 30 * 1024) bad.push(rel + `: ${Math.round(st.size / 1024)}KB(SVG 는 30KB 이하)`);
        } else if (/\.(webp|png|jpe?g)$/i.test(f)) {
            if (st.size > 150 * 1024) bad.push(rel + `: ${Math.round(st.size / 1024)}KB(비트맵은 150KB 이하)`);
            if (!/\.webp$/i.test(f)) bad.push(rel + ': 비트맵은 WebP 로');
        } else if (!/\.(md|html)$/i.test(f)) bad.push(rel + ': 모르는 형식');
    }
})(root);
if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
console.log('그림 검사 통과');
