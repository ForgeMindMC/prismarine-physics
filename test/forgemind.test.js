/* eslint-env mocha */

const { Physics, PlayerState } = require('prismarine-physics')
const { Vec3 } = require('vec3')
const expect = require('expect')

const version = '1.21.6'
const mcData = require('minecraft-data')(version)
const Block = require('prismarine-block')(version)

const idleControls = {
  forward: false,
  back: false,
  left: false,
  right: false,
  jump: false,
  sprint: false,
  sneak: false
}

function makeWorld (blockAt) {
  return {
    getBlock: (pos) => {
      const floored = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z))
      const res = blockAt(floored)
      if (res === null) return null
      if (res instanceof Block) {
        res.position = floored
        return res
      }
      const type = res ?? (floored.y < 60 ? mcData.blocksByName.stone.id : mcData.blocksByName.air.id)
      const b = new Block(type, 0, 0)
      b.position = floored
      return b
    }
  }
}

function makePlayer (pos, overrides = {}) {
  return {
    entity: {
      position: pos.clone(),
      velocity: new Vec3(0, 0, 0),
      onGround: true,
      isInWater: false,
      isInLava: false,
      isInWeb: false,
      isCollidedHorizontally: false,
      isCollidedVertically: false,
      elytraFlying: false,
      yaw: Math.PI, // +z
      pitch: 0,
      effects: {},
      attributes: {},
      ...overrides.entity
    },
    jumpTicks: 0,
    jumpQueued: false,
    fireworkRocketDuration: 0,
    usingHeldItem: overrides.usingHeldItem ?? false,
    food: overrides.food ?? 20,
    version,
    inventory: {
      slots: overrides.slots ?? []
    }
  }
}

describe('forgemind-1.21.6 physics parity (P1, P2, P3, P4, P5, P9, P10, P15, P17)', () => {
  describe('P1: movement_speed normalization, sprint deduplication, and attribute cloning', () => {
    it('supports both minecraft:movement_speed and generic.movement_speed and never double-stacks minecraft:sprinting', () => {
      const world = makeWorld(() => undefined)
      const physics = Physics(mcData, world)

      // Player with server-supplied 1.21+ minecraft:sprinting modifier under minecraft:movement_speed
      const liveAttrs = {
        'minecraft:movement_speed': {
          value: 0.1,
          modifiers: [
            { uuid: 'minecraft:sprinting', amount: 0.3, operation: 2 }
          ]
        }
      }
      const p1 = makePlayer(new Vec3(0.5, 60, 0.5), { entity: { attributes: liveAttrs } })
      const p2 = makePlayer(new Vec3(0.5, 60, 0.5), {
        entity: {
          attributes: {
            'generic.movement_speed': {
              value: 0.1,
              modifiers: [
                { id: 'minecraft:sprinting', amount: 0.3, operation: 2 }
              ]
            }
          }
        }
      })
      const pBaseline = makePlayer(new Vec3(0.5, 60, 0.5))

      const sprintControls = { ...idleControls, forward: true, sprint: true }
      const s1 = new PlayerState(p1, sprintControls)
      const s2 = new PlayerState(p2, sprintControls)
      const sBase = new PlayerState(pBaseline, sprintControls)

      physics.simulatePlayer(s1, world)
      physics.simulatePlayer(s2, world)
      physics.simulatePlayer(sBase, world)

      // Exact match to single-sprint baseline (no 1.69x double-stack)
      expect(s1.pos.z).toBeCloseTo(sBase.pos.z, 6)
      expect(s2.pos.z).toBeCloseTo(sBase.pos.z, 6)

      // Live bot.entity.attributes and its modifiers array must never be mutated by simulation
      expect(liveAttrs['minecraft:movement_speed'].modifiers).toHaveLength(1)
      expect(liveAttrs['minecraft:movement_speed'].modifiers[0].uuid).toBe('minecraft:sprinting')
      expect(s1.attributes).not.toBe(liveAttrs)
      expect(s1.attributes['minecraft:movement_speed'].modifiers).not.toBe(liveAttrs['minecraft:movement_speed'].modifiers)
    })
  })

  describe('P2: 1.21.6 velocityBlocksOnTop and block-under-feet lookup on Soul Sand & Honey Block', () => {
    it('slows walking on Soul Sand (height 0.875) and Honey Block (height 0.9375) in 1.21.6', () => {
      const soulSandWorld = makeWorld((pos) => {
        if (pos.y === 59) return mcData.blocksByName.soul_sand.id
        if (pos.y < 59) return mcData.blocksByName.stone.id
        return mcData.blocksByName.air.id
      })
      const honeyWorld = makeWorld((pos) => {
        if (pos.y === 59) return mcData.blocksByName.honey_block.id
        if (pos.y < 59) return mcData.blocksByName.stone.id
        return mcData.blocksByName.air.id
      })
      const stoneWorld = makeWorld(() => undefined)

      const walk = { ...idleControls, forward: true }
      const pSoul = makePlayer(new Vec3(0.5, 59.875, 0.5))
      const pHoney = makePlayer(new Vec3(0.5, 59.9375, 0.5))
      const pStone = makePlayer(new Vec3(0.5, 60, 0.5))

      const physSoul = Physics(mcData, soulSandWorld)
      const physHoney = Physics(mcData, honeyWorld)
      const physStone = Physics(mcData, stoneWorld)

      const sSoul = new PlayerState(pSoul, walk)
      const sHoney = new PlayerState(pHoney, walk)
      const sStone = new PlayerState(pStone, walk)

      for (let i = 0; i < 10; i++) {
        physSoul.simulatePlayer(sSoul, soulSandWorld)
        physHoney.simulatePlayer(sHoney, honeyWorld)
        physStone.simulatePlayer(sStone, stoneWorld)
      }

      // With 0.4x post-move slowdown, 10-tick travel is ~0.63x of stone (steady state ~0.58x) vs 1.0x without fix
      expect(sSoul.pos.z - 0.5).toBeLessThan((sStone.pos.z - 0.5) * 0.7)
      expect(sHoney.pos.z - 0.5).toBeLessThan((sStone.pos.z - 0.5) * 0.7)
      expect(sSoul.vel.z).toBeLessThan(sStone.vel.z * 0.4)
      expect(sHoney.vel.z).toBeLessThan(sStone.vel.z * 0.4)
    })

    it('reduces jump velocity on Honey Block in 1.21.6', () => {
      const honeyWorld = makeWorld((pos) => {
        if (pos.y === 59) return mcData.blocksByName.honey_block.id
        if (pos.y < 59) return mcData.blocksByName.stone.id
        return mcData.blocksByName.air.id
      })
      const phys = Physics(mcData, honeyWorld)
      const player = makePlayer(new Vec3(0.5, 59.9375, 0.5))
      const state = new PlayerState(player, { ...idleControls, jump: true })
      phys.simulatePlayer(state, honeyWorld)
      // 0.42 * 0.4 = 0.168 initial jump velocity (well below normal 0.42)
      expect(state.pos.y - 59.9375).toBeCloseTo(Math.fround(0.42) * 0.4, 4)
    })
  })

  describe('P3: sneak-off-edge protection with overhangs / head-height blocks', () => {
    it('prevents walking off an edge while sneaking even when a solid overhang exists overhead', () => {
      // Single platform block at (0, 59, 0), air everywhere else at y<=59, plus solid overhang at y=62
      const cliffWorld = makeWorld((pos) => {
        if (pos.x === 0 && pos.y === 59 && pos.z === 0) return mcData.blocksByName.stone.id
        if (pos.y === 62) return mcData.blocksByName.stone.id // solid roof overhang above head
        return mcData.blocksByName.air.id
      })
      const physics = Physics(mcData, cliffWorld)
      const player = makePlayer(new Vec3(0.5, 60, 0.5))
      const state = new PlayerState(player, { ...idleControls, forward: true, sneak: true })

      for (let i = 0; i < 40; i++) {
        physics.simulatePlayer(state, cliffWorld)
      }

      // Player must stay supported on block (0,59,0) and never fall off
      expect(state.pos.y).toBe(60)
      expect(state.onGround).toBe(true)
      expect(state.pos.z).toBeLessThanOrEqual(1.31)
    })
  })

  describe('P4: usingHeldItem 0.2x movement slowdown', () => {
    it('slows forward/strafe acceleration to 0.2x when bot.usingHeldItem is true', () => {
      const world = makeWorld(() => undefined)
      const physics = Physics(mcData, world)
      const walk = { ...idleControls, forward: true }

      const pNormal = makePlayer(new Vec3(0.5, 60, 0.5), { usingHeldItem: false })
      const pUsing = makePlayer(new Vec3(0.5, 60, 0.5), { usingHeldItem: true })

      const sNormal = new PlayerState(pNormal, walk)
      const sUsing = new PlayerState(pUsing, walk)

      physics.simulatePlayer(sNormal, world)
      physics.simulatePlayer(sUsing, world)

      expect(sUsing.isUsingItem).toBe(true)
      expect((sUsing.pos.z - 0.5) / (sNormal.pos.z - 0.5)).toBeCloseTo(0.2, 5)
    })
  })

  describe('P5: water sprint drag, Depth Strider 1.21.6 components & player speed target, flowing lava push', () => {
    it('uses 0.9 horizontal inertia when sprint-swimming in water', () => {
      const waterWorld = makeWorld((pos) => {
        if (pos.y < 55) return mcData.blocksByName.stone.id
        if (pos.y < 65) return mcData.blocksByName.water.id
        return mcData.blocksByName.air.id
      })
      const physics = Physics(mcData, waterWorld)

      const pWalk = makePlayer(new Vec3(0.5, 60, 0.5), { entity: { onGround: false, velocity: new Vec3(0, 0, 0.1) } })
      const pSprint = makePlayer(new Vec3(0.5, 60, 0.5), { entity: { onGround: false, velocity: new Vec3(0, 0, 0.1) } })

      const sWalk = new PlayerState(pWalk, { ...idleControls, forward: true })
      const sSprint = new PlayerState(pSprint, { ...idleControls, forward: true, sprint: true })

      physics.simulatePlayer(sWalk, waterWorld)
      physics.simulatePlayer(sSprint, waterWorld)

      expect(sWalk.isInWater).toBe(true)
      expect(sSprint.isInWater).toBe(true)
      // Same initial vel + 0.02 accel, damped by 0.8 vs 0.9
      expect(sSprint.vel.z / sWalk.vel.z).toBeCloseTo(0.9 / 0.8, 5)
    })

    it('reads Depth Strider from 1.21.6 boots.enchants and interpolates toward player speed (0.1), not 0.7', () => {
      const waterWorld = makeWorld((pos) => {
        if (pos.y < 60) return mcData.blocksByName.stone.id
        if (pos.y < 65) return mcData.blocksByName.water.id
        return mcData.blocksByName.air.id
      })
      const physics = Physics(mcData, waterWorld)

      const slots = []
      slots[8] = {
        name: 'diamond_boots',
        enchants: [{ name: 'depth_strider', lvl: 3 }]
      }
      const pBoots = makePlayer(new Vec3(0.5, 60, 0.5), { slots })
      const state = new PlayerState(pBoots, { ...idleControls, forward: true })
      expect(state.depthStrider).toBe(3)

      physics.simulatePlayer(state, waterWorld)
      // With DS 3 on ground, acceleration = playerSpeed (0.1), horizontalInertia = 0.546.
      // Move distance on tick 1 is ~0.098 (0.98 * 0.1), NOT ~0.686 (which old mob 0.7 produced).
      expect(state.pos.z - 0.5).toBeCloseTo(0.098, 3)
    })

    it('applies flowing lava push in 1.21.6', () => {
      const lavaId = mcData.blocksByName.lava.id
      const lavaFlowWorld = makeWorld((pos) => {
        if (pos.y < 60) return mcData.blocksByName.stone.id
        if (pos.y === 60 && pos.z >= 0 && pos.z <= 4 && pos.x === 0) {
          // Flowing lava sloping down in +z direction (metadata 0 -> 1 -> 2 -> 3 -> 4)
          return new Block(lavaId, 0, pos.z)
        }
        return mcData.blocksByName.air.id
      })
      const physics = Physics(mcData, lavaFlowWorld)
      const player = makePlayer(new Vec3(0.5, 60, 1.5), { entity: { onGround: true } })
      const state = new PlayerState(player, idleControls)
      physics.simulatePlayer(state, lavaFlowWorld)

      expect(state.isInLava).toBe(true)
      expect(state.pos.z).toBeGreaterThan(1.5)
    })
  })

  describe('P9: crouch (1.5) and swim/elytra (0.6) hitbox height with ceiling clearance', () => {
    it('lowers hitbox to 1.5 while crouching and keeps 1.5 under a 1.6-block ceiling after releasing sneak', () => {
      // Floor at y=59 (top 60), ceiling at y=62? No, top slab at y=61 gives clearance 1.5 (60.0 to 61.5).
      // Use a full block ceiling at y=61 at x=1? Wait: full block at y=61 leaves clearance 1.0 (only swim 0.6).
      // For 1.5 clearance, use a top slab at y=61 (minY=61.5, maxY=62.0) at z=1!
      const topSlabStateId = mcData.blocksByName.stone_slab.minStateId // type=top is minStateId in 1.21
      const slabSample = Block.fromStateId(topSlabStateId, 0)
      const topSlabMinY = slabSample.shapes[0][1]
      expect(topSlabMinY).toBeCloseTo(0.5, 3)

      const lowCeilingWorld = makeWorld((pos) => {
        if (pos.y < 60) return mcData.blocksByName.stone.id
        if (pos.y === 61 && pos.z >= 1 && pos.z <= 2) return Block.fromStateId(topSlabStateId, 0)
        return mcData.blocksByName.air.id
      })
      const physics = Physics(mcData, lowCeilingWorld)
      const player = makePlayer(new Vec3(0.5, 60, 0.5))
      const state = new PlayerState(player, { ...idleControls, forward: true, sneak: true })

      // Crouch into the 1.5-tall tunnel at z=1..2
      for (let i = 0; i < 30; i++) {
        physics.simulatePlayer(state, lowCeilingWorld)
      }
      expect(state.height).toBe(1.5)
      expect(state.pos.z).toBeGreaterThan(1.1)

      // Release sneak while still under the 1.5-tall slab ceiling -> must stay at 1.5
      state.control = { ...idleControls }
      physics.simulatePlayer(state, lowCeilingWorld)
      expect(state.height).toBe(1.5)

      // Walk out past z=3 into open air -> must stand back up to 1.8
      state.control = { ...idleControls, forward: true }
      for (let i = 0; i < 80; i++) {
        physics.simulatePlayer(state, lowCeilingWorld)
      }
      expect(state.pos.z).toBeGreaterThan(3.3)
      expect(state.height).toBe(1.8)
    })

    it('uses 0.6 height when pose is SWIMMING', () => {
      const world = makeWorld(() => undefined)
      const physics = Physics(mcData, world)
      const player = makePlayer(new Vec3(0.5, 60, 0.5), { entity: { pose: 3 } })
      const state = new PlayerState(player, idleControls)
      physics.simulatePlayer(state, world)
      expect(state.height).toBe(0.6)
    })
  })

  describe('P10: sweet_berry_bush, powder_snow, Nether/cave vines, 1.21 trapdoors, cave_air bubble column, scaffolding', () => {
    it('slows player inside sweet_berry_bush (0.8, 0.75, 0.8)', () => {
      const bushWorld = makeWorld((pos) => {
        if (pos.y < 60) return mcData.blocksByName.stone.id
        if (pos.y === 60) return mcData.blocksByName.sweet_berry_bush.id
        return mcData.blocksByName.air.id
      })
      const stoneWorld = makeWorld(() => undefined)
      const physBush = Physics(mcData, bushWorld)
      const physStone = Physics(mcData, stoneWorld)
      const walk = { ...idleControls, forward: true }

      const sBush = new PlayerState(makePlayer(new Vec3(0.5, 60, 0.5)), walk)
      const sStone = new PlayerState(makePlayer(new Vec3(0.5, 60, 0.5)), walk)
      for (let i = 0; i < 10; i++) {
        physBush.simulatePlayer(sBush, bushWorld)
        physStone.simulatePlayer(sStone, stoneWorld)
      }
      expect(sBush.pos.z - 0.5).toBeLessThan((sStone.pos.z - 0.5) * 0.5)
    })

    it('powder_snow supports players wearing leather_boots from above, and sinks players without them', () => {
      const snowWorld = makeWorld((pos) => {
        if (pos.y < 58) return mcData.blocksByName.stone.id
        if (pos.y >= 58 && pos.y <= 59) return mcData.blocksByName.powder_snow.id
        return mcData.blocksByName.air.id
      })
      const physics = Physics(mcData, snowWorld)

      const bootsSlots = []
      bootsSlots[8] = { name: 'leather_boots' }
      const sWithBoots = new PlayerState(makePlayer(new Vec3(0.5, 60, 0.5), { slots: bootsSlots }), idleControls)
      const sBarefoot = new PlayerState(makePlayer(new Vec3(0.5, 60, 0.5)), idleControls)

      for (let i = 0; i < 10; i++) {
        physics.simulatePlayer(sWithBoots, snowWorld)
        physics.simulatePlayer(sBarefoot, snowWorld)
      }

      expect(sWithBoots.pos.y).toBe(60)
      expect(sWithBoots.onGround).toBe(true)
      expect(sBarefoot.pos.y).toBeLessThan(59.8)
    })

    it('climbs Nether/cave vines and 1.21 copper trapdoor above ladder, and null-guards blockBelow', () => {
      for (const vineName of ['weeping_vines', 'twisting_vines', 'cave_vines']) {
        const vineWorld = makeWorld((pos) => {
          if (pos.y < 60) return mcData.blocksByName.stone.id
          if (pos.x === 0 && pos.z === 0 && pos.y >= 60 && pos.y <= 65) return mcData.blocksByName[vineName].id
          return mcData.blocksByName.air.id
        })
        const physics = Physics(mcData, vineWorld)
        const state = new PlayerState(makePlayer(new Vec3(0.5, 61, 0.5), { entity: { onGround: false } }), { ...idleControls, jump: true })
        physics.simulatePlayer(state, vineWorld)
        expect(state.vel.y).toBeGreaterThan(0)
      }

      // Open copper_trapdoor facing north directly above a ladder facing north
      const ladderBlock = Block.fromProperties(mcData.blocksByName.ladder.id, { facing: 'north' }, 0)
      const copperTrapdoor = Block.fromProperties(mcData.blocksByName.copper_trapdoor.id, { facing: 'north', open: true }, 0)
      const trapdoorWorld = makeWorld((pos) => {
        if (pos.y < 60) return mcData.blocksByName.stone.id
        if (pos.x === 0 && pos.z === 0 && pos.y === 60) return Block.fromStateId(ladderBlock.stateId, 0)
        if (pos.x === 0 && pos.z === 0 && pos.y === 61) return Block.fromStateId(copperTrapdoor.stateId, 0)
        return mcData.blocksByName.air.id
      })
      const physTrap = Physics(mcData, trapdoorWorld)
      const sTrap = new PlayerState(makePlayer(new Vec3(0.5, 61, 0.5), { entity: { onGround: false } }), { ...idleControls, jump: true })
      physTrap.simulatePlayer(sTrap, trapdoorWorld)
      expect(sTrap.vel.y).toBeGreaterThan(0)

      // Null-guard when blockBelow is null (unloaded chunk below trapdoor)
      const nullBelowWorld = makeWorld((pos) => {
        if (pos.x === 0 && pos.z === 0 && pos.y === 61) return Block.fromStateId(copperTrapdoor.stateId, 0)
        if (pos.y === 60) return null
        return mcData.blocksByName.air.id
      })
      const physNull = Physics(mcData, nullBelowWorld)
      const sNull = new PlayerState(makePlayer(new Vec3(0.5, 61, 0.5), { entity: { onGround: false } }), idleControls)
      expect(() => physNull.simulatePlayer(sNull, nullBelowWorld)).not.toThrow()
    })

    it('treats cave_air and void_air as surface air above bubble columns', () => {
      for (const airName of ['cave_air', 'void_air']) {
        const bubbleWorld = makeWorld((pos) => {
          if (pos.y < 60) return mcData.blocksByName.stone.id
          if (pos.y === 60) return new Block(mcData.blocksByName.bubble_column.id, 0, 1) // upward column (metadata=1 -> drag=false)
          return mcData.blocksByName[airName].id
        })
        const physics = Physics(mcData, bubbleWorld)
        const state = new PlayerState(makePlayer(new Vec3(0.5, 60.2, 0.5), { entity: { onGround: false } }), idleControls)
        physics.simulatePlayer(state, bubbleWorld)
        // Surface drag up is +0.1 (vs submerged +0.06), so after water inertia 0.8 and gravity/16:
        // vel.y = 0.1 * 0.8 - 0.08/16 = 0.075 (vs submerged 0.06 * 0.8 - 0.005 = 0.043)
        expect(state.vel.y).toBeGreaterThan(0.06)
      }
    })

    it('scaffolding is solid from above unless sneaking, and pass-through horizontally', () => {
      const scaffWorld = makeWorld((pos) => {
        if (pos.y < 60) return mcData.blocksByName.stone.id
        if (pos.x === 0 && pos.z === 1 && pos.y === 60) return mcData.blocksByName.scaffolding.id
        return mcData.blocksByName.air.id
      })
      const physics = Physics(mcData, scaffWorld)

      // Walk horizontally right into scaffolding at z=1
      const sWalkIn = new PlayerState(makePlayer(new Vec3(0.5, 60, 0.5)), { ...idleControls, forward: true })
      for (let i = 0; i < 10; i++) physics.simulatePlayer(sWalkIn, scaffWorld)
      expect(sWalkIn.pos.z).toBeGreaterThan(1.0)

      // Stand on top of scaffolding at y=61 without sneaking
      const sOnTop = new PlayerState(makePlayer(new Vec3(0.5, 61, 1.5)), idleControls)
      for (let i = 0; i < 5; i++) physics.simulatePlayer(sOnTop, scaffWorld)
      expect(sOnTop.pos.y).toBe(61)
      expect(sOnTop.onGround).toBe(true)

      // Sneak on top of scaffolding -> passes through downward
      sOnTop.control = { ...idleControls, sneak: true }
      for (let i = 0; i < 5; i++) physics.simulatePlayer(sOnTop, scaffWorld)
      expect(sOnTop.pos.y).toBeLessThan(61)
    })
  })

  describe('P15: unloaded chunk boundary guard', () => {
    it('treats null blocks from world.getBlock as solid walls so player cannot clip into unloaded chunks', () => {
      const borderWorld = makeWorld((pos) => {
        if (pos.z >= 1) return null // unloaded chunk starting at z=1
        if (pos.y < 60) return mcData.blocksByName.stone.id
        return mcData.blocksByName.air.id
      })
      const physics = Physics(mcData, borderWorld)
      const state = new PlayerState(makePlayer(new Vec3(0.5, 60, 0.5)), { ...idleControls, forward: true })

      for (let i = 0; i < 20; i++) {
        physics.simulatePlayer(state, borderWorld)
      }

      // Player half-width is 0.3, so front face stops cleanly at z=1.0 -> center <= 0.7
      expect(state.pos.z).toBeCloseTo(0.7, 5)
      expect(state.isCollidedHorizontally).toBe(true)
    })
  })

  describe('P17: axis collision order, sprint-jump guards, fallDistance, bed 0.66x bounce', () => {
    it('resolves larger horizontal delta axis first (|dx| < |dz| resolves Z before X)', () => {
      // Corner block at (1, 60, 1); player near (0.69, 60, 0.69) moving with |dz| > |dx|
      // Z-first resolves Z against (1,60,1)? Actually player is at x=0.65 (maxX=0.95 < 1.0) and z=0.65 (maxZ=0.95 < 1.0).
      // With dx = 0.08, dz = 0.20 (|dz| > |dx|):
      // Z-first moves Z to 0.85 (maxZ=1.15 > 1.0, still no overlap in X since maxX=0.95), THEN X collides at maxX=1.0 -> dx clamped to 0.05, dz stays 0.20!
      // X-first would move X to 0.73 (maxX=1.03), THEN Z would collide at maxZ=1.0 -> dz clamped to 0.05!
      const cornerWorld = makeWorld((pos) => {
        if (pos.y < 60) return mcData.blocksByName.stone.id
        if (pos.x === 1 && pos.y === 60 && pos.z === 1) return mcData.blocksByName.stone.id
        return mcData.blocksByName.air.id
      })
      const physics = Physics(mcData, cornerWorld)
      const player = makePlayer(new Vec3(0.65, 60, 0.65), {
        entity: { velocity: new Vec3(0.08, 0, 0.20) }
      })
      const state = new PlayerState(player, idleControls)
      physics.simulatePlayer(state, cornerWorld)

      // Because |dz| > |dx|, Z moved freely (0.65 + 0.20 = 0.85) and X was clamped at 0.70
      expect(state.pos.z).toBeCloseTo(0.85, 5)
      expect(state.pos.x).toBeCloseTo(0.70, 5)
    })

    it('disallows sprint-jump boost when sneaking, moving backward, or food <= 6', () => {
      const world = makeWorld(() => undefined)
      const physics = Physics(mcData, world)

      // Baseline sprint-jump with food = 20
      const pBoost = makePlayer(new Vec3(0.5, 60, 0.5), { food: 20 })
      const sBoost = new PlayerState(pBoost, { ...idleControls, forward: true, sprint: true, jump: true })
      physics.simulatePlayer(sBoost, world)

      // Low food (food = 6) -> no sprint-jump boost
      const pHungry = makePlayer(new Vec3(0.5, 60, 0.5), { food: 6 })
      const sHungry = new PlayerState(pHungry, { ...idleControls, forward: true, sprint: true, jump: true })
      physics.simulatePlayer(sHungry, world)

      // Sneaking while already sprinting -> no sprint-jump boost
      const pSneak = makePlayer(new Vec3(0.5, 60, 0.5), { food: 20, entity: { isSprinting: true } })
      const sSneak = new PlayerState(pSneak, { ...idleControls, forward: true, sprint: true, sneak: true, jump: true })
      physics.simulatePlayer(sSneak, world)

      // Moving backward -> no sprint-jump boost
      const pBack = makePlayer(new Vec3(0.5, 60, 0.5), { food: 20, entity: { isSprinting: true } })
      const sBack = new PlayerState(pBack, { ...idleControls, back: true, sprint: true, jump: true })
      physics.simulatePlayer(sBack, world)

      // Sprint jump adds +0.2 in +z; none of the disallowed cases should receive it
      expect(sBoost.pos.z - 0.5).toBeGreaterThan(0.25)
      expect(sHungry.pos.z - 0.5).toBeLessThan(0.15)
      expect(sSneak.pos.z - 0.5).toBeLessThan(0.15)
      expect(sBack.pos.z - 0.5).toBeLessThan(0)
    })

    it('tracks fallDistance while falling and resets it on landing', () => {
      const world = makeWorld(() => undefined)
      const physics = Physics(mcData, world)
      const player = makePlayer(new Vec3(0.5, 70, 0.5), { entity: { onGround: false } })
      const state = new PlayerState(player, idleControls)

      let maxFallDistance = 0
      for (let i = 0; i < 40 && !state.onGround; i++) {
        physics.simulatePlayer(state, world)
        if (!state.onGround) maxFallDistance = Math.max(maxFallDistance, state.fallDistance)
      }
      expect(maxFallDistance).toBeGreaterThan(8)
      expect(state.onGround).toBe(true)
      expect(state.fallDistance).toBe(0)
    })

    it('honors bed 0.66x landing bounce unless sneaking', () => {
      const bedWorld = makeWorld((pos) => {
        if (pos.y < 60) return mcData.blocksByName.stone.id
        if (pos.y === 60 && pos.x === 0 && pos.z === 0) return mcData.blocksByName.red_bed.id
        return mcData.blocksByName.air.id
      })
      const physics = Physics(mcData, bedWorld)

      // Drop onto bed from y=65 without sneaking
      const stateBounce = new PlayerState(makePlayer(new Vec3(0.5, 65, 0.5), { entity: { onGround: false } }), idleControls)
      let impactVy = 0
      let bouncedVy = 0
      for (let i = 0; i < 40; i++) {
        const prevVy = stateBounce.vel.y
        physics.simulatePlayer(stateBounce, bedWorld)
        if (stateBounce.onGround) {
          impactVy = prevVy
          bouncedVy = stateBounce.vel.y
          break
        }
      }
      expect(impactVy).toBeLessThan(-0.5)
      // After bounce (-impactVy * 0.66), gravity and airdrag apply at end of tick:
      // expected = ((-impactVy * 0.66) - 0.08) * airdrag
      const expected = ((-impactVy * 0.66) - physics.gravity) * physics.airdrag
      expect(bouncedVy).toBeCloseTo(expected, 5)
      expect(bouncedVy).toBeGreaterThan(0.2)

      // Drop onto bed while sneaking -> no bounce
      const stateSneak = new PlayerState(makePlayer(new Vec3(0.5, 65, 0.5), { entity: { onGround: false } }), { ...idleControls, sneak: true })
      for (let i = 0; i < 40; i++) {
        physics.simulatePlayer(stateSneak, bedWorld)
        if (stateSneak.onGround) break
      }
      expect(stateSneak.onGround).toBe(true)
      expect(stateSneak.vel.y).toBeLessThanOrEqual(0)
    })
  })
})
