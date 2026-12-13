'use strict';
// Redis: 쭘과 같은 Upstash 를 함께 쓰므로 모든 키에 class: 접두사를 강제한다.
const crypto = require('node:crypto');
const hashRateLimitId = id => crypto.createHash('sha256').update('class:rl:id:' + String(id)).digest('hex');
const LUA = {
    incrEx: `-- zz:incr_ex
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1])) end
return n`
};
function createRedisFromEnv(env = process.env) {
    const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL, token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
    if (!url || !token) return null;
    const { Redis } = require('@upstash/redis');
    return new Redis({ url, token });
}
// 키 이름 모으기 — 여기 말고 다른 곳에서 키 문자열을 만들지 않는다
const K = {
    code: h => `class:code:${h}`,                    // 학생 코드 HMAC 색인 → {rid,no,ver}
    pt: h => `class:pt:${h}`,                        // 학생 출입증 해시 → {rid,no,sid,ver,at}
    block: (rid, no) => `class:block:${rid}:${no}`, // 퇴장 24시간 막힘
    rl: (id, bucket, w) => `class:rl:${bucket}:${hashRateLimitId(id)}:${w}`,
    strokes: (lid, scope) => `class:strokes:${lid}:${scope}`,  // 판서 장부(scope: shared | sid)
    roomCodes: rid => `class:roomcodes:${rid}`,      // 반의 학생 코드 색인 목록(해시: 번호 → 코드 HMAC)
    roomKeys: rid => `class:roomkeys:${rid}`,        // 반이 만든 그 밖의 Redis 키 목록
    lessonKeys: lid => `class:lessonkeys:${lid}`,    // 수업이 만든 그 밖의 Redis 키 목록
    purgeStage: id => `class:purge:stage:${id}`,     // 정리 작업 단계와 위치
    purge: 'class:purge',
    purgeRedisMigration: 'class:purge:redis:migration:complete',
    purgeRedisMigrationState: 'class:purge:redis:migration:state'
};
const incrEx = (redis, key, ttlSec) => redis.eval(LUA.incrEx, [key], [String(Math.max(1, Math.ceil(ttlSec)))]).then(Number);
module.exports = { LUA, K, incrEx, createRedisFromEnv };
