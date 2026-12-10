import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadGameClasses() {
  const htmlPath = path.resolve(process.cwd(), 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const match = html.match(/<script id="game-engine">([\s\S]*?)<\/script>/);
  assert.ok(match, 'Expected <script id="game-engine"> inside index.html');

  const sandbox: Record<string, unknown> = {
    Math,
    Date,
    Float32Array,
    Set,
    Array,
    Object,
    Number,
    String,
    Boolean,
    JSON,
    console,
    performance: { now: () => 0 },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(match[1], sandbox);
  const exported = sandbox.__GRAVITY_FLIP_CLASSES__ as Record<string, any>;
  assert.ok(exported, 'Expected __GRAVITY_FLIP_CLASSES__ export from index.html');
  return exported;
}

const G = loadGameClasses();

test('exports all required ES6+ architecture classes and 10 campaign stages', () => {
  const required = ['Game', 'PhysicsWorld', 'LevelGenerator', 'Player', 'ParticleEngine', 'SynthAudio', 'UI'];
  for (const name of required) {
    assert.equal(typeof G[name], 'function', `Missing class ${name}`);
  }
  assert.equal(G.CAMPAIGN_STAGES.length, 10);
  assert.ok(G.SKINS.length >= 6);
  assert.ok(G.PALETTES.length >= 5);
});

test('survives opening 3.5 seconds with zero player input (safe runway guarantee)', () => {
  const player = new G.Player();
  const level = new G.LevelGenerator();
  const world = new G.PhysicsWorld(player, level);
  world.reset('endless', 0, 12345);

  const steps = Math.round(3.5 / G.CONFIG.FIXED_DT);
  for (let i = 0; i < steps; i++) {
    world.step(G.CONFIG.FIXED_DT, false);
  }
  assert.equal(player.alive, true, 'Player should survive first 3.5 seconds without input');
  assert.ok(world.distanceMeters > 50, 'Player should advance smoothly along the tunnel');
});

test('gravity flip launches player from floor to ceiling cleanly and lands grounded', () => {
  const player = new G.Player();
  const level = new G.LevelGenerator();
  const world = new G.PhysicsWorld(player, level);
  world.reset('endless', 0, 999);
  level.rails = []; // Clear rails so runner goes straight to ceiling

  assert.equal(player.gravityDir, 1);
  assert.equal(player.grounded, true);

  player.queueFlip();
  let landedOnCeiling = false;
  for (let i = 0; i < 120; i++) {
    const events = world.step(G.CONFIG.FIXED_DT, false);
    if (events.some((e: any) => e.type === 'land') && player.groundedSurface === 'ceil') {
      landedOnCeiling = true;
      break;
    }
  }
  assert.equal(player.gravityDir, -1);
  assert.equal(landedOnCeiling, true, 'Player should land cleanly on ceiling deck');
  assert.equal(player.y, G.CONFIG.CEIL_Y);
});

test('mid-air gravity rails support landing on both top and underside surfaces', () => {
  const player = new G.Player();
  const level = new G.LevelGenerator();
  const world = new G.PhysicsWorld(player, level);
  world.reset('endless', 0, 777);
  level.rails = [{ x: 200, y: 300, w: 900, h: 14 }];
  level.floorPits = [];
  level.ceilPits = [];

  // Flip up from floor to land on underside of mid-air rail
  player.queueFlip();
  let hitBottom = false;
  for (let i = 0; i < 100; i++) {
    world.step(G.CONFIG.FIXED_DT, false);
    if (player.grounded && player.groundedSurface === 'rail_bottom') {
      hitBottom = true;
      break;
    }
  }
  assert.equal(hitBottom, true, 'Player should land on underside of mid-air rail');
  assert.equal(player.y, 314);

  // Place player above rail and let gravity pull onto top surface
  player.y = 220;
  player.prevY = 220;
  player.gravityDir = 1;
  player.grounded = false;
  player.vy = 0;
  let hitTop = false;
  for (let i = 0; i < 100; i++) {
    world.step(G.CONFIG.FIXED_DT, false);
    if (player.grounded && player.groundedSurface === 'rail_top') {
      hitTop = true;
      break;
    }
  }
  assert.equal(hitTop, true, 'Player should land on top surface of mid-air rail');
  assert.equal(player.y, 300 - G.CONFIG.PLAYER_H);
});

test('near-miss flip triggers CLOSE CALL bonus and increments combo multiplier', () => {
  const player = new G.Player();
  const level = new G.LevelGenerator();
  const world = new G.PhysicsWorld(player, level);
  world.reset('endless', 0, 555);

  // Place a floor pit just 40px ahead of player
  level.floorPits = [{ x: player.x + player.w + 40, w: 200, nearMissed: false }];
  player.queueFlip();
  const events = world.step(G.CONFIG.FIXED_DT, false);
  const nearMiss = events.find((e: any) => e.type === 'near_miss');
  assert.ok(nearMiss, 'Expected near_miss event on last-millisecond flip before pit');
  assert.equal(world.combo, 2);
  assert.equal(world.closeCalls, 1);
  assert.equal(nearMiss.points, G.CONFIG.CLOSE_CALL_POINTS * 2);
});

test('collapsing tile triggers on contact and falls after fuse expires', () => {
  const player = new G.Player();
  const level = new G.LevelGenerator();
  const world = new G.PhysicsWorld(player, level);
  world.reset('endless', 0, 321);

  const tile = {
    x: player.x - 10,
    y: G.CONFIG.FLOOR_Y,
    w: 220,
    h: 16,
    side: 'floor',
    triggered: false,
    timer: 0.2,
    fallen: false,
    fallY: G.CONFIG.FLOOR_Y,
    vy: 0,
  };
  level.floorPits = [{ x: player.x - 15, w: 230, nearMissed: false }];
  level.collapsing = [tile];

  // Step once — tile triggers on foot contact
  world.step(G.CONFIG.FIXED_DT, false);
  assert.equal(tile.triggered, true);
  assert.equal(tile.fallen, false);

  // Advance 0.25s — tile collapses
  for (let i = 0; i < 30; i++) {
    world.step(G.CONFIG.FIXED_DT, false);
  }
  assert.equal(tile.fallen, true);
});

test('phase-shift lets player smash through active lasers and saw-drones safely', () => {
  const player = new G.Player();
  const level = new G.LevelGenerator();
  const world = new G.PhysicsWorld(player, level);
  world.reset('endless', 0, 888);

  player.phaseTimer = 3.0;
  level.lasers = [{
    x: player.x + 24,
    y1: G.CONFIG.CEIL_Y,
    y2: G.CONFIG.FLOOR_Y,
    period: 2,
    phase: 0,
    duty: 1,
    warnDur: 0.2,
    state: 'active',
    nearMissed: false,
    shattered: false,
  }];
  level.drones = [{
    x: player.x + 60,
    baseY: player.y + player.h * 0.5,
    y: player.y + player.h * 0.5,
    r: 22,
    amp: 0,
    speed: 0,
    phase: 0,
    angle: 0,
    nearMissed: false,
    shattered: false,
  }];

  let smashCount = 0;
  for (let i = 0; i < 35; i++) {
    const events = world.step(G.CONFIG.FIXED_DT, false);
    smashCount += events.filter((e: any) => e.type === 'phase_smash').length;
  }
  assert.equal(player.alive, true, 'Phased player must survive laser and saw-drone');
  assert.equal(smashCount, 2, 'Both laser and saw-drone should shatter on phase contact');
});

test('campaign stage includes 2 checkpoints and triggers victory at final escape core', () => {
  const player = new G.Player();
  const level = new G.LevelGenerator();
  const world = new G.PhysicsWorld(player, level);
  world.reset('campaign', 0, 101);

  assert.equal(level.checkpoints.length, 2);
  level.ensureAhead(level.stageEndX + 500);
  assert.ok(level.escapeCore, 'Campaign stage must spawn an Escape Core at the end');

  // Jump player just in front of Escape Core
  player.x = level.escapeCore.x - 50;
  player.y = level.escapeCore.y - player.h * 0.5;
  level.lasers = [];
  level.drones = [];
  level.floorPits = [];
  level.ceilPits = [];

  let won = false;
  for (let i = 0; i < 30; i++) {
    const events = world.step(G.CONFIG.FIXED_DT, false);
    if (events.some((e: any) => e.type === 'victory')) {
      won = true;
      break;
    }
  }
  assert.equal(won, true, 'Reaching the Escape Core must emit a victory event');
});
