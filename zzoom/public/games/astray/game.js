// 3D 미로 — Astray(wwwtyro, 퍼블릭 도메인) 원작의 게임 고리를 쭘 수업용으로 고쳐 씀.
// 바뀐 점: jQuery, 키보드 입력을 뺐다. 공은 화면 방향 단추로만 움직이고, 단추는 바깥(수업 앱)이 준 "움직일 수 있는 횟수"가 있을 때만 쓸 수 있다.
// 바깥과는 postMessage 로만 이야기한다. 받는 것: {type:'step'} 한 번 맞힘(횟수 늘림), {type:'pause'}, {type:'resume'}.
// 보내는 것: {type:'ready'}, {type:'moves', left}, {type:'level', level}. 문제와 정답은 이 게임에 오지 않는다.
'use strict';
(function () {
    var STEP_MOVES = 3;        // 한 번 맞힐 때 늘어나는 움직임 횟수
    var PUSH_FRAMES = 18;      // 단추 한 번에 힘을 주는 프레임 수(약 0.3초)
    var params = new URLSearchParams(location.search);
    // 이 게임을 띄운 수업 앱의 출처. 이 출처에서 온 신호만 받는다. 출처가 없거나 모양이 이상하면 아무 신호도 받지 않는다(T02 D-T02-5)
    var HOST = (function (h) {
        try { var u = new URL(h); return (u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1'))) && u.origin === h ? h : ''; }
        catch (e) { return ''; }
    })(params.get('host') || '');

    var camera, scene, renderer, light, maze, mazeMesh, planeMesh, ballMesh;
    var mazeDimension = 11, ballRadius = 0.25, gameState, wWorld, wBall;
    var push = { axis: [0, 0], frames: 0 };
    var movesLeft = 0, paused = false;
    var T = THREE.ImageUtils;
    var ironTexture = T.loadTexture(window.ASTRAY_TEX.ball),
        planeTexture = T.loadTexture(window.ASTRAY_TEX.concrete),
        brickTexture = T.loadTexture(window.ASTRAY_TEX.brick);
    var b2World = Box2D.Dynamics.b2World, b2FixtureDef = Box2D.Dynamics.b2FixtureDef, b2BodyDef = Box2D.Dynamics.b2BodyDef,
        b2Body = Box2D.Dynamics.b2Body, b2CircleShape = Box2D.Collision.Shapes.b2CircleShape,
        b2PolygonShape = Box2D.Collision.Shapes.b2PolygonShape, b2Vec2 = Box2D.Common.Math.b2Vec2;

    var $ = function (id) { return document.getElementById(id); };
    function tell(msg) { if (!HOST) return; try { window.parent.postMessage(msg, HOST); } catch (e) { /* 부모가 없으면 무시 */ } }

    function createPhysicsWorld() {
        wWorld = new b2World(new b2Vec2(0, 0), true);
        var bodyDef = new b2BodyDef();
        bodyDef.type = b2Body.b2_dynamicBody;
        bodyDef.position.Set(1, 1);
        wBall = wWorld.CreateBody(bodyDef);
        var fixDef = new b2FixtureDef();
        fixDef.density = 1.0; fixDef.friction = 0.0; fixDef.restitution = 0.25;
        fixDef.shape = new b2CircleShape(ballRadius);
        wBall.CreateFixture(fixDef);
        bodyDef.type = b2Body.b2_staticBody;
        fixDef.shape = new b2PolygonShape();
        fixDef.shape.SetAsBox(0.5, 0.5);
        for (var i = 0; i < maze.dimension; i++) for (var j = 0; j < maze.dimension; j++) {
            if (maze[i][j]) { bodyDef.position.x = i; bodyDef.position.y = j; wWorld.CreateBody(bodyDef).CreateFixture(fixDef); }
        }
    }

    function mazeMeshOf(field) {
        var dummy = new THREE.Geometry();
        for (var i = 0; i < field.dimension; i++) for (var j = 0; j < field.dimension; j++) {
            if (field[i][j]) {
                var m = new THREE.Mesh(new THREE.CubeGeometry(1, 1, 1, 1, 1, 1));
                m.position.x = i; m.position.y = j; m.position.z = 0.5;
                THREE.GeometryUtils.merge(dummy, m);
            }
        }
        return new THREE.Mesh(dummy, new THREE.MeshPhongMaterial({ map: brickTexture }));
    }

    function createRenderWorld() {
        scene = new THREE.Scene();
        light = new THREE.PointLight(0xffffff, 1);
        light.position.set(1, 1, 1.3);
        scene.add(light);
        ballMesh = new THREE.Mesh(new THREE.SphereGeometry(ballRadius, 32, 16), new THREE.MeshPhongMaterial({ map: ironTexture }));
        ballMesh.position.set(1, 1, ballRadius);
        scene.add(ballMesh);
        camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 1, 1000);
        camera.position.set(1, 1, 5);
        scene.add(camera);
        mazeMesh = mazeMeshOf(maze);
        scene.add(mazeMesh);
        var g = new THREE.PlaneGeometry(mazeDimension * 10, mazeDimension * 10, mazeDimension, mazeDimension);
        planeTexture.wrapS = planeTexture.wrapT = THREE.RepeatWrapping;
        planeTexture.repeat.set(mazeDimension * 5, mazeDimension * 5);
        planeMesh = new THREE.Mesh(g, new THREE.MeshPhongMaterial({ map: planeTexture }));
        planeMesh.position.set((mazeDimension - 1) / 2, (mazeDimension - 1) / 2, 0);
        planeMesh.rotation.set(Math.PI / 2, 0, 0);
        scene.add(planeMesh);
    }

    function updatePhysicsWorld() {
        var lv = wBall.GetLinearVelocity();
        lv.Multiply(0.95);
        wBall.SetLinearVelocity(lv);
        if (push.frames > 0) {
            var f = new b2Vec2(push.axis[0] * wBall.GetMass() * 0.25, push.axis[1] * wBall.GetMass() * 0.25);
            wBall.ApplyImpulse(f, wBall.GetPosition());
            push.frames--;
        }
        wWorld.Step(1 / 60, 8, 3);
    }

    function updateRenderWorld() {
        var stepX = wBall.GetPosition().x - ballMesh.position.x;
        var stepY = wBall.GetPosition().y - ballMesh.position.y;
        ballMesh.position.x += stepX;
        ballMesh.position.y += stepY;
        var t = new THREE.Matrix4();
        t.makeRotationAxis(new THREE.Vector3(0, 1, 0), stepX / ballRadius);
        t.multiplySelf(ballMesh.matrix);
        ballMesh.matrix = t;
        t = new THREE.Matrix4();
        t.makeRotationAxis(new THREE.Vector3(1, 0, 0), -stepY / ballRadius);
        t.multiplySelf(ballMesh.matrix);
        ballMesh.matrix = t;
        ballMesh.rotation.getRotationFromMatrix(ballMesh.matrix);
        camera.position.x += (ballMesh.position.x - camera.position.x) * 0.1;
        camera.position.y += (ballMesh.position.y - camera.position.y) * 0.1;
        camera.position.z += (5 - camera.position.z) * 0.1;
        light.position.x = camera.position.x;
        light.position.y = camera.position.y;
        light.position.z = camera.position.z - 3.7;
    }

    function gameLoop() {
        switch (gameState) {
            case 'initialize':
                maze = generateSquareMaze(mazeDimension);
                maze[mazeDimension - 1][mazeDimension - 2] = false;
                createPhysicsWorld();
                createRenderWorld();
                light.intensity = 0;
                var level = Math.floor((mazeDimension - 1) / 2 - 4);
                $('level').textContent = level + '단계';
                tell({ type: 'level', level: level });
                gameState = 'fade in';
                break;
            case 'fade in':
                light.intensity += 0.1 * (1.0 - light.intensity);
                renderer.render(scene, camera);
                if (Math.abs(light.intensity - 1.0) < 0.05) { light.intensity = 1.0; gameState = 'play'; }
                break;
            case 'play':
                if (!paused) { updatePhysicsWorld(); updateRenderWorld(); }
                renderer.render(scene, camera);
                var mx = Math.floor(ballMesh.position.x + 0.5), my = Math.floor(ballMesh.position.y + 0.5);
                if (mx === mazeDimension && my === mazeDimension - 2) { mazeDimension += 2; gameState = 'fade out'; }
                break;
            case 'fade out':
                updatePhysicsWorld(); updateRenderWorld();
                light.intensity += 0.1 * (0.0 - light.intensity);
                renderer.render(scene, camera);
                if (Math.abs(light.intensity) < 0.1) { light.intensity = 0.0; renderer.render(scene, camera); gameState = 'initialize'; }
                break;
        }
        requestAnimationFrame(gameLoop);
    }

    function showMoves() {
        $('moves').textContent = '움직일 수 있는 횟수 ' + movesLeft;
        var off = paused || movesLeft <= 0;
        var bs = document.querySelectorAll('#pad button');
        for (var i = 0; i < bs.length; i++) bs[i].disabled = off;
        var n = $('notice');
        if (paused) { n.textContent = '잠깐 멈췄어요.'; n.style.display = ''; }
        else if (movesLeft <= 0) { n.textContent = '문제를 맞히면 공을 움직일 수 있어요.'; n.style.display = ''; }
        else n.style.display = 'none';
    }

    var DIRS = { up: [0, 1], down: [0, -1], left: [-1, 0], right: [1, 0] };
    function move(dir) {
        if (paused || movesLeft <= 0 || gameState !== 'play' || !DIRS[dir]) return;
        movesLeft--;
        push.axis = DIRS[dir].slice(0);
        push.frames = PUSH_FRAMES;
        showMoves();
        tell({ type: 'moves', left: movesLeft });
    }

    // 바깥 신호: 띄운 수업 앱(부모 창, 지정한 출처)에서 온 것만, 정해진 세 종류만
    window.addEventListener('message', function (ev) {
        if (ev.source !== window.parent) return;
        if (!HOST || ev.origin !== HOST) return;   // 허용한 부모 출처가 분명할 때만
        var d = ev.data;
        if (!d || typeof d !== 'object') return;
        if (d.type === 'step') { movesLeft = Math.min(movesLeft + STEP_MOVES, 30); }
        else if (d.type === 'pause') { paused = true; }
        else if (d.type === 'resume') { paused = false; }
        else return;
        showMoves();
        tell({ type: 'moves', left: movesLeft });
    });

    function onResize() {
        renderer.setSize(window.innerWidth, window.innerHeight);
        if (camera) { camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix(); }
    }

    function start() {
        renderer = new THREE.WebGLRenderer();
        renderer.setSize(window.innerWidth, window.innerHeight);
        document.body.insertBefore(renderer.domElement, document.body.firstChild);
        var bs = document.querySelectorAll('#pad button');
        for (var i = 0; i < bs.length; i++) (function (b) {
            b.addEventListener('pointerdown', function (e) { e.preventDefault(); move(b.getAttribute('data-dir')); });
        })(bs[i]);
        window.addEventListener('resize', onResize);
        gameState = 'initialize';
        showMoves();
        requestAnimationFrame(gameLoop);
        tell({ type: 'ready' });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
