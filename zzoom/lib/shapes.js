'use strict';
// 자동 생성(scripts/build-shapes.js). 손으로 고치지 말고 public/shapes.js 를 고친 뒤 다시 만든다.
// 판서 한 획의 검사와 도형 꼭짓점 계산 — 서버(lib/shapes.js 가 그대로 require)와 화면이 같은 규칙을 쓴다(설계서 7-1).
// 좌표는 모두 쪽 너비와 높이에 대한 비율(0~1). 도형은 점 대신 모양 값만 저장한다.

// 판서 색: 쭘과 같은 펜 3색과 형광펜 3색. 도형은 펜 색을 쓴다.
const PALETTE = { pen: ['#E5484D', '#2F6FEB', '#1d1d1f'], hl: ['#FFE14D', '#9BE15D', '#FF8AD8'] };
const KINDS = ['line', 'arrow', 'rect', 'ellipse', 'tri', 'poly'];
const LIMIT = { pts: 4500, wMin: 0.001, wMax: 0.05, pageMax: 200, polyMin: 5, polyMax: 8, group: 40 };

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const r4 = v => Math.round(v * 10000) / 10000;
const unit = v => isNum(v) && v >= 0 && v <= 1;

class StrokeError extends Error {
    constructor(code, message) { super(message); this.code = code; }
}
const need = (cond, code, message) => { if (!cond) throw new StrokeError(code, message); };

// 한 획을 검사하고 저장할 모양으로 다듬어 돌려준다. 틀리면 StrokeError.
// 입력: {page, epoch, tool:'pen'|'hl'|'shape', color, w, pts?(펜, 형광펜), kind, x1, y1, x2, y2, n?, rot?, fill?(도형), group?}
function cleanStroke(s) {
    need(s && typeof s === 'object', 'bad_stroke', '선 값이 없습니다.');
    need(Number.isInteger(s.page) && s.page >= 1 && s.page <= LIMIT.pageMax, 'bad_page', `쪽은 1~${LIMIT.pageMax} 입니다.`);
    need(Number.isInteger(s.epoch) && s.epoch >= 0, 'bad_epoch', 'epoch 가 필요합니다.');
    need(['pen', 'hl', 'shape'].includes(s.tool), 'bad_tool', 'tool 은 pen, hl, shape 입니다.');
    const pal = PALETTE[s.tool === 'hl' ? 'hl' : 'pen'];
    const color = pal.find(c => c.toLowerCase() === String(s.color || '').toLowerCase());
    need(color, 'bad_color', '쓸 수 없는 색입니다.');
    need(isNum(s.w) && s.w >= LIMIT.wMin && s.w <= LIMIT.wMax, 'bad_width', '굵기는 쪽 너비 비율(0.001~0.05)입니다.');
    const o = { page: s.page, epoch: s.epoch, tool: s.tool, color, w: r4(s.w) };
    if (s.group !== undefined) {
        need(typeof s.group === 'string' && s.group.length <= LIMIT.group, 'bad_group', 'group 은 40자 이하 문자열입니다.');
        o.group = s.group;
    }
    if (s.tool === 'shape') {
        need(KINDS.includes(s.kind), 'bad_kind', 'kind 는 line, arrow, rect, ellipse, tri, poly 입니다.');
        for (const k of ['x1', 'y1', 'x2', 'y2']) need(unit(s[k]), 'bad_coord', '도형 좌표는 0~1 입니다.');
        need(!(s.x1 === s.x2 && s.y1 === s.y2), 'bad_coord', '시작점과 끝점이 같습니다.');
        Object.assign(o, { kind: s.kind, x1: r4(s.x1), y1: r4(s.y1), x2: r4(s.x2), y2: r4(s.y2) });
        if (s.kind === 'poly') {
            need(Number.isInteger(s.n) && s.n >= LIMIT.polyMin && s.n <= LIMIT.polyMax, 'bad_n', '정다각형 변 수는 5~8 입니다.');
            o.n = s.n;
        } else need(s.n === undefined, 'bad_n', 'n 은 정다각형에만 씁니다.');
        if (s.rot !== undefined) { need(isNum(s.rot) && s.rot >= -360 && s.rot <= 360, 'bad_rot', 'rot 는 -360~360 도입니다.'); o.rot = r4(s.rot); }
        if (s.fill !== undefined) {
            need(typeof s.fill === 'boolean', 'bad_fill', 'fill 은 참거짓입니다.');
            need(!s.fill || !['line', 'arrow'].includes(s.kind), 'bad_fill', '선과 화살표는 채울 수 없습니다.');
            if (s.fill) o.fill = true;
        }
        need(s.pts === undefined, 'bad_pts', '도형에는 pts 를 쓰지 않습니다.');
    } else {
        need(Array.isArray(s.pts) && s.pts.length >= 6 && s.pts.length <= LIMIT.pts && s.pts.length % 3 === 0, 'bad_pts', `pts 는 [x,y,p,...] 길이 3의 배수, 6~${LIMIT.pts} 입니다.`);
        o.pts = s.pts.map(v => { need(unit(v), 'bad_pts', '좌표와 필압은 0~1 입니다.'); return r4(v); });
        need(s.kind === undefined, 'bad_kind', '펜 획에는 kind 를 쓰지 않습니다.');
    }
    return o;
}

// 도형 꼭짓점(비율 좌표). 사각형과 원은 둘러싼 상자, 삼각형과 정다각형은 (x1,y1)=중심, (x2,y2)=꼭짓점 하나.
// aspect = 쪽 높이/너비 (비율 좌표를 실제 모양으로 돌릴 때 정다각형이 찌그러지지 않게)
function shapePoints(s, aspect = 1) {
    const { kind } = s;
    if (kind === 'line' || kind === 'arrow') return [[s.x1, s.y1], [s.x2, s.y2]];
    if (kind === 'rect') {
        const pts = [[s.x1, s.y1], [s.x2, s.y1], [s.x2, s.y2], [s.x1, s.y2]];
        return s.rot ? rotate(pts, (s.x1 + s.x2) / 2, (s.y1 + s.y2) / 2, s.rot, aspect) : pts;
    }
    if (kind === 'ellipse') {
        const cx = (s.x1 + s.x2) / 2, cy = (s.y1 + s.y2) / 2, rx = Math.abs(s.x2 - s.x1) / 2, ry = Math.abs(s.y2 - s.y1) / 2;
        const out = []; for (let i = 0; i < 48; i++) { const a = i / 48 * Math.PI * 2; out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]); }
        return s.rot ? rotate(out, cx, cy, s.rot, aspect) : out;
    }
    const n = kind === 'tri' ? 3 : s.n;
    const dx = s.x2 - s.x1, dy = (s.y2 - s.y1) * aspect;
    const r = Math.hypot(dx, dy), a0 = Math.atan2(dy, dx) + (s.rot || 0) * Math.PI / 180;
    const out = [];
    for (let i = 0; i < n; i++) { const a = a0 + i * 2 * Math.PI / n; out.push([s.x1 + r * Math.cos(a), s.y1 + r * Math.sin(a) / aspect]); }
    return out;
}
function rotate(pts, cx, cy, deg, aspect) {
    const t = deg * Math.PI / 180, c = Math.cos(t), sn = Math.sin(t);
    return pts.map(([x, y]) => { const dx = x - cx, dy = (y - cy) * aspect; return [cx + dx * c - dy * sn, cy + (dx * sn + dy * c) / aspect]; });
}

// 정형(Shift 또는 두 손가락): 정사각형과 정원, 직선과 화살표는 15도 단위. 화면 비율 aspect 를 고려해 실제 모양이 정형이 되게.
function constrain(kind, x1, y1, x2, y2, aspect = 1) {
    if (kind === 'line' || kind === 'arrow') {
        const dx = x2 - x1, dy = (y2 - y1) * aspect, len = Math.hypot(dx, dy);
        const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12);
        return [x1, y1, x1 + len * Math.cos(a), y1 + len * Math.sin(a) / aspect];
    }
    if (kind === 'rect' || kind === 'ellipse') {
        const dx = x2 - x1, dy = (y2 - y1) * aspect, d = Math.max(Math.abs(dx), Math.abs(dy));
        return [x1, y1, x1 + Math.sign(dx || 1) * d, y1 + Math.sign(dy || 1) * d / aspect];
    }
    // 삼각형, 정다각형은 꼭짓점 각도를 15도 단위로
    const dx = x2 - x1, dy = (y2 - y1) * aspect, r = Math.hypot(dx, dy);
    const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12);
    return [x1, y1, x1 + r * Math.cos(a), y1 + r * Math.sin(a) / aspect];
}

// 모눈 맞춤: 쪽 너비의 1/step 칸에 맞춘다(높이 칸은 aspect 를 곱해 정사각 모눈).
function snap(x, y, step = 20, aspect = 1) {
    const gx = 1 / step, gy = gx / aspect;
    const c = v => Math.min(1, Math.max(0, v));
    return [c(Math.round(x / gx) * gx), c(Math.round(y / gy) * gy)];
}

// 도형 값을 코드로 계산(설계서 7-5: 도형 과제 채점은 AI 대신 코드). 넓이는 비율 좌표 기준.
function shapeArea(s, aspect = 1) {
    if (s.kind === 'line' || s.kind === 'arrow') return 0;
    const p = shapePoints(s, aspect);
    let a = 0; for (let i = 0; i < p.length; i++) { const [x1, y1] = p[i], [x2, y2] = p[(i + 1) % p.length]; a += x1 * y2 * aspect - x2 * y1 * aspect; }
    return Math.abs(a) / 2;
}
module.exports = { PALETTE, KINDS, LIMIT, StrokeError, cleanStroke, shapePoints, constrain, snap, shapeArea };
