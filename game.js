// Pumpr - Snowboard pumping game
// Character modeled as mass on spring

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

// Canvas setup
canvas.width = 800;
canvas.height = 600;

// ============================================================
//  TUNABLE PARAMETERS
// ============================================================

// --- Physics ---
const PHYSICS_MODEL  = 'rigid'; // 'spring' = original mass-on-spring, 'rigid' = direct COM model
const GRAVITY       = 0.5;
const FRICTION       = 0.00;  // surface drag coefficient (force ∝ v²)
const FRICTION_NORMAL_PROP = false; // if true, surface drag also scales with normal force
const AIR_RESISTANCE = 0.0007; // air drag coefficient (deceleration = AIR_RESISTANCE * v²)
// const PUMP_GAIN     = 0.5;    // board force gain from spring extension rate (rider's d²y/dt² effect)

// --- Character ---
const RIDER_MASS     = 2.0;    // upper body mass
const BOARD_MASS     = 0.0;    // lower body + board mass
// const SPRING_K       = 0.55;   // spring stiffness
// const SPRING_DAMP    = 0.30;   // spring velocity damping
const REST_LENGTH    = 55;     // neutral leg length (px)
const MIN_LENGTH     = 5;     // crouched (px)
const MAX_LENGTH     = 80;     // extended (px)

// --- Terrain ---
const TERRAIN_SEED           = 1;  // change for a different run
const TERRAIN_START_Y        = 300;    // ground height at worldX = 0
const TERRAIN_MEAN_SLOPE     = 0.25;   // downhill gradient (px drop per px horizontal)
const TERRAIN_ROLLER_HEIGHT  = 70;     // primary roller amplitude (px) – ~rest length
const TERRAIN_ROLLER_LENGTH  = 250;    // primary roller wavelength (px) – ~3× height
const TERRAIN_DETAIL         = 0.0;    // secondary detail amplitude relative to primary (0-1)
const TERRAIN_STEP           = 10;      // drawing sample interval (px)

// --- Camera ---
const CAMERA_TARGET_Y        = 300;    // where on screen the mean ground level should sit (px from top)
const CAMERA_LOOKAHEAD       = 0.30;   // how far ahead of centre the camera leads (0 = centred, 0.5 = right edge)
const BOARD_MAX_ANGULAR_RATE = 0.02;   // max board rotation speed (radians/frame)
const CHARACTER              = 'beaver'; // 'beaver', 'human', or 'debug'

// --- Controls ---
const PUMP_KEY = 'ArrowDown';          // extend legs / increase rider height
const PULL_KEY = 'ArrowUp';            // retract legs / reduce rider height
const CONTROL_RESPONSE_RATE = 0.2;    // natural frequency of target length filter (higher = faster)
const CONTROL_DAMPING      = 0.8;     // damping ratio (1 = critical, >1 = overdamped / no overshoot)

// --- Debug ---
const GAME_SPEED         = 0.70;         // time scale (1 = normal, 0.5 = half speed, 0.25 = quarter)
const DEBUG_FORCE_SCALE  = 300;         // px per unit force in the force bar gauges
const DEBUG_BAR_MAX_W    = 80;          // max half-width of each force bar (px)
const DEBUG_BAR_H        = 10;          // height of each force bar (px)
const DEBUG_FLAT_TERRAIN = false;        // override terrain with a constant slope (no rollers)
const DEBUG_TERRAIN_SLOPE = 0.2;        // slope used when DEBUG_FLAT_TERRAIN is on

// --- Initial State ---
const INIT_X     = 200;     // starting screen-space x position (px)
const INIT_VEL_X = 20;       // starting horizontal speed (px/frame)
const INIT_WORLD_X = 0;     // world x at start (determines starting terrain position)

// ============================================================
//  SEEDED NOISE UTILITIES
// ============================================================

// Integer hash → [0, 1)  (deterministic for same i + seed)
function seedHash(i, seed) {
    let n = ((i + seed) * 374761393) | 0;
    n = (((n >> 16) ^ n) * 668265263) | 0;
    n = ((n >> 16) ^ n);
    return (n & 0x7fffffff) / 0x7fffffff;
}

// Smooth 1-D value noise with cosine interpolation
function valueNoise(x, seed, wavelength) {
    const xf = x / wavelength;
    const i  = Math.floor(xf);
    const t  = xf - i;
    const s  = (1 - Math.cos(t * Math.PI)) * 0.5;   // cosine ease
    return seedHash(i, seed) * (1 - s) + seedHash(i + 1, seed) * s;
}

// ============================================================
//  GAME STATE
// ============================================================

const game = {
    running: true,
    time: 0
};

// ============================================================
//  CHARACTER
// ============================================================

const character = {
    x: INIT_X,            // screen-space x (camera keeps this near 40%)
    velX: INIT_VEL_X,

    boardY: 0,            // set at init
    boardVelY: 0,

    riderY: 0,            // set at init
    riderVelY: 0,

    springLength: REST_LENGTH,
    targetLength: REST_LENGTH,
    targetVel: 0,                         // velocity of targetLength (for smooth start/stop)

    airborne: false,
    boardAngle: 0,        // current visual board angle (smoothed)

    isPumping: false,
    isPulling: false,

    // Debug: tracked forces for visualization
    debugFriction: 0,
    debugTangential: 0,
    debugExtensionRate: 0,    // rate of change of springLength (for gauge)

    // Rigid model: previous frame values for finite-difference acceleration
    prevRiderY: 0,
    prevBoardY: 0,
    prevBoardVelY: 0
};

// ============================================================
//  TERRAIN  (pure-function based, no stored point array)
// ============================================================

const terrain = {
    worldOffset: INIT_WORLD_X,  // camera scroll X: worldX = screenX + worldOffset
    worldOffsetY: 0,            // camera scroll Y: worldY = screenY + worldOffsetY

    // Core height function — deterministic for any world x-coordinate
    heightAtWorld(wx) {
        if (DEBUG_FLAT_TERRAIN) {
            return TERRAIN_START_Y + wx * DEBUG_TERRAIN_SLOPE;
        }

        // Mean downhill slope
        const base = TERRAIN_START_Y + wx * TERRAIN_MEAN_SLOPE;

        // Primary rollers
        const n1 = valueNoise(wx, TERRAIN_SEED, TERRAIN_ROLLER_LENGTH);
        // Secondary detail (shorter wavelength)
        const n2 = valueNoise(wx, TERRAIN_SEED + 9973, TERRAIN_ROLLER_LENGTH * 0.38);

        const undulation = (n1 - 0.5) * 2 * TERRAIN_ROLLER_HEIGHT
                         + (n2 - 0.5) * 2 * TERRAIN_ROLLER_HEIGHT * TERRAIN_DETAIL;

        return base + undulation;
    },

    // Screen-space helpers (used by physics & rendering)
    // Physics uses these — returns screen-space Y
    getHeightAt(screenX) {
        return this.heightAtWorld(screenX + this.worldOffset) - this.worldOffsetY;
    },

    getSlopeAt(screenX) {
        const dx = 1;
        const wx = screenX + this.worldOffset;
        return Math.atan2(
            this.heightAtWorld(wx + dx) - this.heightAtWorld(wx - dx),
            2 * dx
        );
    },

    // Curvature: rate of slope change per unit distance.
    // Positive = convex (crest), negative = concave (valley).
    getCurvatureAt(screenX) {
        const dx = 2;
        const wx = screenX + this.worldOffset;
        const yL = this.heightAtWorld(wx - dx);
        const yC = this.heightAtWorld(wx);
        const yR = this.heightAtWorld(wx + dx);
        // Second derivative of height (positive = curving downward in screen coords = convex crest)
        return (yR - 2 * yC + yL) / (dx * dx);
    },

    draw() {
        ctx.beginPath();
        let first = true;
        for (let sx = -TERRAIN_STEP; sx <= canvas.width + TERRAIN_STEP; sx += TERRAIN_STEP) {
            const y = this.getHeightAt(sx);
            if (first) { ctx.moveTo(sx, y); first = false; }
            else ctx.lineTo(sx, y);
        }
        // Close along canvas bottom
        ctx.lineTo(canvas.width + TERRAIN_STEP, canvas.height + 10);
        ctx.lineTo(-TERRAIN_STEP, canvas.height + 10);
        ctx.closePath();

        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.strokeStyle = '#ccc';
        ctx.lineWidth = 2;
        ctx.stroke();
    }
};

// Physics update (spring model)
function updatePhysicsSpring(dt) {
    // --- 1. Target spring length from controls (smoothed) ---
    let desiredLength = REST_LENGTH;
    if (character.isPumping) desiredLength = MAX_LENGTH;
    else if (character.isPulling) desiredLength = MIN_LENGTH;

    // Critically-damped second-order spring for jolt-free, overshoot-free control
    const omega = CONTROL_RESPONSE_RATE;
    const error = desiredLength - character.targetLength;
    const accel = omega * omega * error - 2 * CONTROL_DAMPING * omega * character.targetVel;
    character.targetVel += accel;
    character.targetLength += character.targetVel;

    // --- 2. Vertical spring force ---
    // Spring length = vertical distance, rider always above board
    const springLen = character.boardY - character.riderY;
    const extension = springLen - character.targetLength;

    // Board's effective vertical velocity (from terrain-following or free flight)
    let effBoardVelY;
    if (!character.airborne) {
        const slope = terrain.getSlopeAt(character.x);
        effBoardVelY = character.velX * Math.sin(slope) / Math.max(Math.cos(slope), 0.01);
    } else {
        effBoardVelY = character.boardVelY;
    }

    // Spring extension rate (positive = spring getting longer)
    const extensionRate = effBoardVelY - character.riderVelY;

    // Spring force magnitude (positive = spring stretched beyond target, wants to contract)
    const springF = SPRING_K * extension + SPRING_DAMP * extensionRate;

    // --- 3. Update rider vertical dynamics (grounded only; airborne handled below) ---
    if (!character.airborne) {
        character.riderVelY += springF / RIDER_MASS + GRAVITY;
        character.riderY += character.riderVelY;
    }

    // --- 4. Board dynamics ---
    // Ground reaction force model:
    //   Base: full system weight (rider + board) always transmitted to ground.
    //   Pump term: proportional to rate of spring length change (extensionRate).
    //     - Extension (rider pushing away from board): extensionRate > 0 → more force into slope
    //     - Contraction (rider pulling toward board): extensionRate < 0 → less force into slope
    //   This captures the rider's d²y/dt² from both active body movement and terrain-following.
    const boardForceDown = (RIDER_MASS + BOARD_MASS) * GRAVITY + PUMP_GAIN * extensionRate;

    if (!character.airborne) {
        const slope = terrain.getSlopeAt(character.x);
        const sinS = Math.sin(slope), cosS = Math.cos(slope);
        const curvature = terrain.getCurvatureAt(character.x);

        // Decompose vertical board force into terrain tangent and normal
        const fTangential = boardForceDown * sinS;

        // Normal force: weight component into slope minus centripetal term.
        // On a convex crest (curvature > 0 in screen-down coords), the
        // rider needs centripetal acceleration to follow the curve;
        // if speed is too high, N goes negative → liftoff.
        const totalMass = RIDER_MASS + BOARD_MASS;
        const speed2 = character.velX * character.velX / Math.max(cosS * cosS, 0.0001);
        const N = boardForceDown * cosS - totalMass * speed2 * curvature;

        if (N < 0) {
            // --- Liftoff! Normal force went negative ---
            character.airborne = true;
            character.boardVelY = character.velX * sinS / Math.max(cosS, 0.01);
            character.debugFriction = 0;
            character.debugTangential = 0;
        } else {
            // Tangential acceleration (moves whole system: rider + board)
            let speed = character.velX / Math.max(cosS, 0.01); // current speed along surface
            speed += fTangential / totalMass;

            // Friction: surface drag proportional to speed² (with optional normal force scaling)
            const dragBase = FRICTION * speed * speed;
            const fric = FRICTION_NORMAL_PROP ? dragBase * N : dragBase;
            if (speed > 0) speed = Math.max(0, speed - fric);
            else           speed = Math.min(0, speed + fric);

            // Air resistance (always opposes motion)
            const airDrag = AIR_RESISTANCE * speed * speed;
            if (speed > 0) speed = Math.max(0, speed - airDrag);
            else           speed = Math.min(0, speed + airDrag);

            // Store debug values (as horizontal accelerations)
            character.debugTangential = (fTangential / totalMass) * cosS;
            character.debugFriction = (fric + airDrag) * cosS;

            // Convert surface speed back to horizontal velocity
            character.velX = speed * cosS;
            character.x += character.velX;
            character.boardY = terrain.getHeightAt(character.x);
        }
    }

    if (character.airborne) {
        // Airborne: rider+board as single projectile, offset = targetLength
        const totalMassAir = RIDER_MASS + BOARD_MASS;
        const comVelY = (RIDER_MASS * character.riderVelY + BOARD_MASS * character.boardVelY) / totalMassAir;
        const comY = (RIDER_MASS * character.riderY + BOARD_MASS * character.boardY) / totalMassAir;

        const newComVelY = comVelY + GRAVITY;
        const newComY = comY + newComVelY;

        // Distribute around COM: boardY - riderY = targetLength
        character.boardY = newComY + (RIDER_MASS / totalMassAir) * character.targetLength;
        character.riderY = character.boardY - character.targetLength;
        character.boardVelY = newComVelY;
        character.riderVelY = newComVelY;

        // Air resistance on horizontal velocity
        const airDragX = AIR_RESISTANCE * character.velX * Math.abs(character.velX);
        character.velX -= airDragX;
        character.x += character.velX;
        character.debugFriction = airDragX;
        character.debugTangential = 0;

        // Check for landing
        const groundY = terrain.getHeightAt(character.x);
        if (character.boardY >= groundY) {
            character.boardY = groundY;
            character.airborne = false;
            character.riderY = character.boardY - character.targetLength;

            // Project velocity onto terrain surface
            const slope = terrain.getSlopeAt(character.x);
            const cosS = Math.cos(slope), sinS = Math.sin(slope);
            const speed = character.velX * cosS + character.boardVelY * sinS;
            character.velX = speed * cosS;
            character.boardVelY = 0;
        }
    }

    // --- 5. Clamp spring length with momentum conservation ---
    let currentLen = character.boardY - character.riderY;

    if (currentLen < MIN_LENGTH || currentLen > MAX_LENGTH) {
        const clampedLen = Math.max(MIN_LENGTH, Math.min(MAX_LENGTH, currentLen));

        if (character.airborne) {
            // AIRBORNE: conserve center-of-mass position and momentum
            const totalM = RIDER_MASS + BOARD_MASS;
            const comY = (RIDER_MASS * character.riderY + BOARD_MASS * character.boardY) / totalM;
            const comVelY = (RIDER_MASS * character.riderVelY + BOARD_MASS * character.boardVelY) / totalM;

            // Reposition both masses to preserve COM while enforcing clampedLen
            // boardY - riderY = clampedLen, and M_r*riderY + M_b*boardY = COM
            character.boardY = comY + (RIDER_MASS / totalM) * clampedLen;
            character.riderY = character.boardY - clampedLen;

            // If relative velocity is still compressing/stretching past the limit,
            // equalize velocities (perfectly inelastic at the stop)
            const relVelY = character.boardVelY - character.riderVelY;
            if ((currentLen < MIN_LENGTH && relVelY < 0) ||
                (currentLen > MAX_LENGTH && relVelY > 0)) {
                character.riderVelY = comVelY;
                character.boardVelY = comVelY;
            }

            // Check if repositioning pushed board into terrain (landing)
            const groundY = terrain.getHeightAt(character.x);
            if (character.boardY >= groundY) {
                character.boardY = groundY;
                character.riderY = character.boardY - clampedLen;
                character.airborne = false;
                const slope = terrain.getSlopeAt(character.x);
                const cosS = Math.cos(slope), sinS = Math.sin(slope);
                const speed = character.velX * cosS + character.boardVelY * sinS;
                character.velX = speed * cosS;
                character.boardVelY = 0;
            }
        } else {
            // GROUNDED: board is fixed to terrain, only adjust rider
            character.riderY = character.boardY - clampedLen;

            // Use current (post-update) board vertical velocity from terrain-following
            const slope = terrain.getSlopeAt(character.x);
            const currentBoardVelY = character.velX * Math.sin(slope) / Math.max(Math.cos(slope), 0.01);

            const relVelY = currentBoardVelY - character.riderVelY;
            if ((currentLen < MIN_LENGTH && relVelY < 0) ||
                (currentLen > MAX_LENGTH && relVelY > 0)) {
                character.riderVelY = currentBoardVelY;
            }
        }
    }

    const prevSpringLen_s = character.springLength;
    character.springLength = character.boardY - character.riderY;
    character.debugExtensionRate = character.springLength - prevSpringLen_s;

    // --- 6. Scroll terrain to keep character on screen (both directions) ---
    const targetScreenX = canvas.width * (0.5 - CAMERA_LOOKAHEAD);
    const shiftX = character.x - targetScreenX;
    if (Math.abs(shiftX) > 0.5) {
        character.x -= shiftX;
        terrain.worldOffset += shiftX;
    }

    // Vertical camera: track mean slope height at rider's world-X position
    const worldX = character.x + terrain.worldOffset;
    const activeSlope = DEBUG_FLAT_TERRAIN ? DEBUG_TERRAIN_SLOPE : TERRAIN_MEAN_SLOPE;
    const meanGroundY = TERRAIN_START_Y + worldX * activeSlope;
    const targetOffsetY = meanGroundY - CAMERA_TARGET_Y;
    // Smooth follow so it doesn't jitter with undulations
    const prevOffsetY = terrain.worldOffsetY;
    terrain.worldOffsetY += (targetOffsetY - terrain.worldOffsetY) * 0.05;

    // Apply the Y-camera delta to all screen-space Y positions
    // getHeightAt subtracts worldOffsetY, so terrain shifts automatically.
    // But character positions are stored in screen-space and must be adjusted.
    const deltaY = terrain.worldOffsetY - prevOffsetY;
    character.riderY  -= deltaY;
    character.boardY  -= deltaY;
    // Velocities stay the same — they're relative to screen which is moving smoothly

    // Re-snap grounded board to terrain surface (avoids drift from float rounding)
    if (!character.airborne) {
        character.boardY = terrain.getHeightAt(character.x);
    }
}

// Physics dispatch
function updatePhysics(dt) {
    if (PHYSICS_MODEL === 'rigid') {
        updatePhysicsRigid(dt);
    } else {
        updatePhysicsSpring(dt);
    }
}

// ============================================================
//  RIGID PHYSICS MODEL (no spring, direct COM control)
// ============================================================

function updatePhysicsRigid(dt) {
    // --- 1. Target rider height from controls (smoothed) ---
    let desiredLength = REST_LENGTH;
    if (character.isPumping) desiredLength = MAX_LENGTH;
    else if (character.isPulling) desiredLength = MIN_LENGTH;
    // Critically-damped second-order spring for jolt-free, overshoot-free control
    const omega = CONTROL_RESPONSE_RATE;
    const errorR = desiredLength - character.targetLength;
    const accelR = omega * omega * errorR - 2 * CONTROL_DAMPING * omega * character.targetVel;
    character.targetVel += accelR;
    character.targetLength += character.targetVel;

    // --- 2. Store previous rider Y for acceleration computation ---
    const prevRiderY = character.riderY;

    if (!character.airborne) {
        // --- 3a. Grounded: board follows terrain, rider at fixed offset above ---
        // Move horizontally first
        const prevBoardY = character.boardY;
        character.x += character.velX;
        character.boardY = terrain.getHeightAt(character.x);

        // Rider is at controlled height above board
        character.riderY = character.boardY - character.targetLength;

        // --- 4a. Compute board's vertical acceleration (finite difference) ---
        // The ground reaction force depends only on what the terrain is doing
        // to the system, NOT the rider's voluntary leg extension/retraction.
        // We use the board's vertical acceleration (terrain-following) to derive
        // the reaction force, then add gravity for the full picture.
        const newBoardVelY = character.boardY - prevBoardY;
        const boardAccelY = newBoardVelY - character.prevBoardVelY;
        character.prevBoardVelY = newBoardVelY;

        // Also track rider velocity for airborne transitions
        const newRiderVelY = character.riderY - prevRiderY;
        character.riderVelY = newRiderVelY;

        // --- 5a. Reaction force ---
        // The board follows the terrain rigidly. The reaction force must:
        //   1. Support the system's weight: totalMass * GRAVITY
        //   2. Provide the centripetal force for terrain curvature: totalMass * boardAccelY
        // So: reactionY (upward, negative in screen coords) = totalMass * (boardAccelY - GRAVITY)
        // where boardAccelY is the terrain-imposed vertical acceleration.
        const totalMass = RIDER_MASS + BOARD_MASS;
        const reactionY = totalMass * (boardAccelY - GRAVITY);

        // The reaction force is normal to the terrain surface.
        // Its horizontal component drives horizontal acceleration.
        const slope = terrain.getSlopeAt(character.x);
        const sinS = Math.sin(slope), cosS = Math.cos(slope);

        // Normal force (into ground) — if negative, liftoff
        // reaction is the vertical component of the full normal force:
        // reactionY = -N * cosS  =>  N = -reactionY / cosS
        const N = -reactionY / Math.max(cosS, 0.01);

        if (N < 0) {
            // --- Liftoff! ---
            character.airborne = true;
            character.boardVelY = character.velX * sinS / Math.max(cosS, 0.01);
            character.debugFriction = 0;
            character.debugTangential = 0;
        } else {
            // Horizontal component of reaction force: N * sinS
            // This acts as tangential acceleration
            const fHoriz = N * sinS;
            character.velX += fHoriz / totalMass;

            // Surface friction
            const fricDecel = FRICTION * character.velX * Math.abs(character.velX);
            character.velX -= fricDecel;

            // Air resistance
            const airDragDecel = AIR_RESISTANCE * character.velX * Math.abs(character.velX);
            character.velX -= airDragDecel;

            // Debug values (as horizontal accelerations)
            character.debugTangential = fHoriz / totalMass;
            character.debugFriction = Math.abs(fricDecel) + Math.abs(airDragDecel);
        }
    }

    if (character.airborne) {
        // --- 3b. Airborne: rider+board as single projectile, offset = targetLength ---
        const totalMass = RIDER_MASS + BOARD_MASS;
        const comVelY = (RIDER_MASS * character.riderVelY + BOARD_MASS * character.boardVelY) / totalMass;
        const comY = (RIDER_MASS * character.riderY + BOARD_MASS * character.boardY) / totalMass;

        const newComVelY = comVelY + GRAVITY;
        const newComY = comY + newComVelY;

        // Distribute around COM: boardY - riderY = targetLength
        character.boardY = newComY + (RIDER_MASS / totalMass) * character.targetLength;
        character.riderY = character.boardY - character.targetLength;
        character.boardVelY = newComVelY;
        character.riderVelY = newComVelY;

        // Air resistance on horizontal velocity
        const airDragX = AIR_RESISTANCE * character.velX * Math.abs(character.velX);
        character.velX -= airDragX;
        character.x += character.velX;

        character.debugFriction = Math.abs(airDragX);
        character.debugTangential = 0;

        // --- Landing check ---
        const groundY = terrain.getHeightAt(character.x);
        if (character.boardY >= groundY) {
            character.boardY = groundY;
            character.airborne = false;

            // Project velocity onto terrain surface
            const slope = terrain.getSlopeAt(character.x);
            const cosS = Math.cos(slope), sinS = Math.sin(slope);
            const speed = character.velX * cosS + character.boardVelY * sinS;
            character.velX = speed * cosS;
            character.boardVelY = 0;

            // Snap rider to correct height above board
            character.riderY = character.boardY - character.targetLength;
            // Set riderVelY to terrain-following velocity so finite-difference
            // acceleration doesn't spike on the first grounded frame
            const landSlope = terrain.getSlopeAt(character.x);
            character.riderVelY = character.velX * Math.sin(landSlope) / Math.max(Math.cos(landSlope), 0.01);
        }
    }

    const prevSpringLen_r = character.springLength;
    character.springLength = character.boardY - character.riderY;
    character.debugExtensionRate = character.springLength - prevSpringLen_r;

    // --- Camera scrolling (shared with spring model) ---
    const targetScreenX = canvas.width * (0.5 - CAMERA_LOOKAHEAD);
    const shiftX = character.x - targetScreenX;
    if (Math.abs(shiftX) > 0.5) {
        character.x -= shiftX;
        terrain.worldOffset += shiftX;
    }

    const worldX = character.x + terrain.worldOffset;
    const activeSlope = DEBUG_FLAT_TERRAIN ? DEBUG_TERRAIN_SLOPE : TERRAIN_MEAN_SLOPE;
    const meanGroundY = TERRAIN_START_Y + worldX * activeSlope;
    const targetOffsetY = meanGroundY - CAMERA_TARGET_Y;
    const prevOffsetY = terrain.worldOffsetY;
    terrain.worldOffsetY += (targetOffsetY - terrain.worldOffsetY) * 0.05;

    const deltaY = terrain.worldOffsetY - prevOffsetY;
    character.riderY  -= deltaY;
    character.boardY  -= deltaY;

    if (!character.airborne) {
        character.boardY = terrain.getHeightAt(character.x);
    }
}

// ============================================================
//  SIMPLE DEBUG VISUALIZATION
// ============================================================

function drawSimple(x, boardY, riderY, springLen, boardAngle, isPumping, isPulling) {
    // Spring line
    ctx.beginPath();
    ctx.moveTo(x, boardY);
    ctx.lineTo(x, riderY);
    ctx.strokeStyle = '#666';
    ctx.lineWidth = 3;
    ctx.stroke();

    // Board
    ctx.save();
    ctx.translate(x, boardY);
    ctx.rotate(boardAngle);
    ctx.fillStyle = '#2d5a27';
    ctx.fillRect(-25, -3, 50, 6);
    ctx.restore();

    // Rider mass
    ctx.beginPath();
    ctx.arc(x, riderY, 15, 0, Math.PI * 2);
    ctx.fillStyle = isPumping ? '#ff6b6b' :
                    isPulling ? '#4ecdc4' : '#ffd93d';
    ctx.fill();
    ctx.strokeStyle = '#333';
    ctx.lineWidth = 2;
    ctx.stroke();
}

// ============================================================
//  HUMAN CHARACTER RENDERING (side profile, facing right)
// ============================================================

function drawHuman(x, boardY, riderY, springLen, boardAngle, isPumping, isPulling) {
    const t = (springLen - MIN_LENGTH) / (MAX_LENGTH - MIN_LENGTH);
    const tc = Math.max(0, Math.min(1, t));

    const totalSpan = boardY - riderY;
    const headSpace  = 16;                 // head always same size
    const torsoHeight = Math.max(10, 18 + tc * 6); // torso: mostly fixed, slight stretch (18-24px)
    const legHeight  = Math.max(6, totalSpan - torsoHeight - headSpace); // legs absorb the rest

    // Foot positions spread along the board, following board rotation
    const footSpread = 14;                 // half-distance between feet along board
    const cosB = Math.cos(boardAngle), sinB = Math.sin(boardAngle);
    const boardSurfaceOff = -5;            // feet sit slightly above board center

    const backFootX  = x - footSpread * cosB - boardSurfaceOff * sinB;
    const backFootY  = boardY - footSpread * sinB + boardSurfaceOff * cosB;
    const frontFootX = x + footSpread * cosB - boardSurfaceOff * sinB;
    const frontFootY = boardY + footSpread * sinB + boardSurfaceOff * cosB;

    const hipY      = Math.min(backFootY, frontFootY) - legHeight;
    const shoulderY = hipY - torsoHeight;
    const headY     = shoulderY - headSpace + 6;
    const lean      = (1 - tc) * 30;       // lean forward when crouched

    // --- Snowboard ---
    ctx.save();
    ctx.translate(x, boardY);
    ctx.rotate(boardAngle);
    ctx.fillStyle = '#ff5420';
    ctx.beginPath();
    ctx.moveTo(-28, 0);
    ctx.quadraticCurveTo(-32, -4, -26, -4);
    ctx.lineTo(26, -4);
    ctx.quadraticCurveTo(32, -4, 30, 0);
    ctx.lineTo(-28, 0);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ff6600';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    // --- Back leg (behind body) ---
    const hipX = x - lean * 0.4;
    const kneeBackX = (backFootX + hipX) / 2 - lean * 0.2 + (1 - tc) * 6;
    const kneeBackY = (backFootY + hipY) / 2 + (1 - tc) * 6;
    ctx.strokeStyle = '#1a3a5c';
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(backFootX, backFootY);
    ctx.quadraticCurveTo(kneeBackX, kneeBackY, hipX - 2, hipY);
    ctx.stroke();

    // Boot (back)
    ctx.save();
    ctx.translate(backFootX, backFootY);
    ctx.rotate(boardAngle);
    ctx.fillStyle = '#222';
    ctx.beginPath();
    ctx.ellipse(0, 1, 6, 3.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // --- Back arm (behind body) ---
    const torsoCX = x - lean * 0.35;
    const backArmStartX = torsoCX - 5;
    const backArmStartY = shoulderY + 5;
    const backHandX = backArmStartX - 4 - (1 - tc) * 3;
    const backHandY = backArmStartY + 6 + (1 - tc) * 10;

    ctx.strokeStyle = '#b71c1c';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(backArmStartX, backArmStartY);
    ctx.quadraticCurveTo(backArmStartX - 8, backArmStartY - 2, backHandX, backHandY);
    ctx.stroke();

    // Back glove
    ctx.fillStyle = '#222';
    ctx.beginPath();
    ctx.arc(backHandX, backHandY, 2.5, 0, Math.PI * 2);
    ctx.fill();

    // --- Torso ---
    const torsoCY = (hipY + shoulderY) / 2;
    const torsoH = Math.max(8, (hipY - shoulderY) / 2);
    const torsoW = 3 + (1 - tc) * 4;
    const torsoTilt = -(1 - tc) * 0.35;

    ctx.save();
    ctx.translate(torsoCX, torsoCY);
    ctx.rotate(torsoTilt);
    ctx.scale(torsoW / torsoH, 1);
    ctx.beginPath();
    ctx.arc(0, 0, torsoH, 0, Math.PI * 2);
    ctx.restore();
    ctx.fillStyle = '#d63031';
    ctx.fill();
    ctx.strokeStyle = '#b71c1c';
    ctx.lineWidth = 1;
    ctx.stroke();

    // --- Front leg ---
    const kneeFrontX = (frontFootX + hipX) / 2 + (1 - tc) * 4 - lean * 0.15;
    const kneeFrontY = (frontFootY + hipY) / 2 + (1 - tc) * 5;
    ctx.strokeStyle = '#2d5986';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(frontFootX, frontFootY);
    ctx.quadraticCurveTo(kneeFrontX, kneeFrontY, torsoCX + 2, hipY);
    ctx.stroke();

    // Boot (front)
    ctx.save();
    ctx.translate(frontFootX, frontFootY);
    ctx.rotate(boardAngle);
    ctx.fillStyle = '#222';
    ctx.beginPath();
    ctx.ellipse(0, 1, 5, 3, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // --- Front arm ---
    const frontArmStartX = torsoCX + 6;
    const frontArmStartY = shoulderY + 5;
    const frontHandX = frontArmStartX + 6 + (1 - tc) * 5;
    const frontHandY = frontArmStartY + 6 + (1 - tc) * 10;

    ctx.strokeStyle = '#d63031';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(frontArmStartX, frontArmStartY);
    ctx.quadraticCurveTo(frontArmStartX + 10, frontArmStartY - 3, frontHandX, frontHandY);
    ctx.stroke();

    // Front glove
    ctx.fillStyle = '#222';
    ctx.beginPath();
    ctx.arc(frontHandX, frontHandY, 3, 0, Math.PI * 2);
    ctx.fill();

    // --- Head ---
    const headX = x + -5- lean * 0.2;
    const headR = 9;

    // Helmet
    ctx.beginPath();
    ctx.save();
    ctx.translate(headX, headY);
    ctx.scale(1.05, 1);
    ctx.arc(0, 0, headR, 0, Math.PI * 2);
    ctx.restore();
    ctx.fillStyle = '#f5f5f5';
    ctx.fill();
    ctx.strokeStyle = '#bbb';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Goggles
    ctx.fillStyle = '#ff9800';
    ctx.beginPath();
    ctx.ellipse(headX + 5, headY - 1, 6, 3.5, 0.05, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#333';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Goggle lens shine
    ctx.fillStyle = 'rgba(255,255,255,0.4)';
    ctx.beginPath();
    ctx.ellipse(headX + 4, headY - 2, 3, 1.5, 0.1, 0, Math.PI * 2);
    ctx.fill();

    // // Neck gaiter / scarf hint
    // ctx.fillStyle = '#1565c0';
    // ctx.beginPath();
    // ctx.ellipse(headX, headY + headR - 1, 6, 3, 0, 0, Math.PI);
    // ctx.fill();
}

// ============================================================
//  BEAVER CHARACTER RENDERING (side profile, facing right)
// ============================================================

function drawBeaver(x, boardY, riderY, springLen, boardAngle, isPumping, isPulling) {
    const t = (springLen - MIN_LENGTH) / (MAX_LENGTH - MIN_LENGTH); // 0 = crouched, 1 = extended
    const tc = Math.max(0, Math.min(1, t));

    // Distribute the spring distance: legs & tail get a fixed share,
    // the body (torso) absorbs most of the stretch/compression.
    const totalSpan = boardY - riderY;       // full distance from board to head
    const legHeight  = 10 + tc * 10;         // legs: collapse more when crouched (10-20px)
    const tailGap    = 5 + tc * 7;           // tail connector: tighter when crouched (5-12px)
    const headSpace  = 4 + tc * 12;          // head above shoulder — nearly flush when crouching (4-16px)
    const bodySpan   = Math.max(6, totalSpan - legHeight - tailGap - headSpace); // body gets the rest

    // Derive key Y positions from bottom up
    const footY      = boardY - 5;           // feet just above the tail-board
    const hipY       = footY - legHeight;    // top of legs / bottom of torso
    const shoulderY  = hipY - bodySpan;      // top of torso
    const headY      = shoulderY - headSpace + 10; // head center
    const bodyLean   = (1 - tc) * 14;        // lean forward when crouching

    // --- Tail-board (flat beaver tail used as snowboard) ---
    ctx.save();
    ctx.translate(x, boardY);
    ctx.rotate(boardAngle);

    const tailLen = 50;
    const tailLenRear= 30; // how much tail extends behind the foot position
    const tailThick = 6;

    // // Tail shadow
    // ctx.fillStyle = 'rgba(0,0,0,0.1)';
    // ctx.beginPath();
    // ctx.ellipse(0, 3, tailLen / 2, 3, 0, 0, Math.PI * 2);
    // ctx.fill();

    // Flat tail shape

    ctx.fillStyle = '#5C3A1E';
    ctx.beginPath();
    ctx.moveTo(-tailLenRear / 2, 0);
    ctx.quadraticCurveTo(-tailLenRear / 2 - 3, -tailThick / 2, -tailLenRear / 2 + 6, -tailThick / 2);
    ctx.lineTo(tailLen / 2 - 4, -tailThick / 2);
    ctx.quadraticCurveTo(tailLen / 2, -tailThick / 2, tailLen / 2 + 2, 0);
    ctx.quadraticCurveTo(tailLen / 2, tailThick / 2, tailLen / 2 - 4, tailThick / 2);
    ctx.lineTo(-tailLenRear / 2 + 6, tailThick / 2);
    ctx.quadraticCurveTo(-tailLenRear / 2 - 3, tailThick / 2, -tailLenRear / 2, 0);
    ctx.closePath();
    ctx.fill();

    // // Scale texture on tail
    // ctx.strokeStyle = '#4A2E17';
    // ctx.lineWidth = 0.5;
    // for (let i = -tailLen / 2 + 8; i < tailLen / 2 - 2; i += 7) {
    //     for (let j = -1; j <= 1; j += 2) {
    //         ctx.beginPath();
    //         ctx.moveTo(i, 0);
    //         ctx.lineTo(i + 3, j * (tailThick / 2 - 1));
    //         ctx.stroke();
    //     }
    // }

    // Tail-to-body connection nub (where tail meets the rump)
    // This is drawn in board-rotated space at the back end of the tail
    // ctx.fillStyle = '#7B4F2A';
    // ctx.beginPath();
    // ctx.ellipse(-tailLen / 2 + 4, -tailThick / 2 - 1, 5, 3, 0, Math.PI, 0);
    // ctx.fill();

    ctx.restore();

    // --- Tail connector: curved line from rump down to tail-board ---
    const rumpX = x - 12 - bodyLean * 0.3;
    const rumpY = hipY + -4;
    // Tail attaches at back of the board (in world space, approximate)
    const tailAttachX = x - tailLenRear / 2 * Math.cos(boardAngle);
    const tailAttachY = boardY - tailLenRear / 2 * Math.sin(boardAngle) + 2;

    ctx.strokeStyle = '#6B3F1F';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(rumpX, rumpY);
    ctx.quadraticCurveTo(rumpX - 6, (rumpY + tailAttachY) / 2 + 4,
                         tailAttachX + 0, tailAttachY + -2);
    ctx.stroke();

    // // Thinner overlay for fur texture
    // ctx.strokeStyle = '#7B4F2A';
    // ctx.lineWidth = 3;
    // ctx.beginPath();
    // ctx.moveTo(rumpX, rumpY);
    // ctx.quadraticCurveTo(rumpX - 4, (rumpY + tailAttachY) / 2 + 2,
    //                      tailAttachX + 8, tailAttachY + 2);
    // ctx.stroke();

    // --- Back leg (profile: one visible, thicker) ---
    const kneeBackX = x - 4 - bodyLean * 0.3 + (1 - tc) * 12;
    const kneeBackY = (footY + hipY) / 2 + (1 - tc) * 8;

    ctx.strokeStyle = '#6B3F1F';
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x - 2, footY);          // foot on tail
    ctx.quadraticCurveTo(kneeBackX, kneeBackY, rumpX + 6, hipY);
    ctx.stroke();

    // Foot (webbed!)
    ctx.fillStyle = '#5C3A1E';
    ctx.beginPath();
    ctx.ellipse(x - 2, footY + 1, 6, 3, -0.2, 0, Math.PI * 2);
    ctx.fill();

    // --- Body (side-profile oval, tilts forward when crouching) ---
    const bodyCX = x - bodyLean * 0.4;
    const bodyCY = (hipY + shoulderY) / 2;
    const bodyH = Math.max(14, (hipY - shoulderY) / 2);
    const bodyW = 13 + (1 - tc) * 8;

    // Body fur
    ctx.save();
    ctx.translate(bodyCX, bodyCY);
    const bodyTilt = -(1 - tc) * 0.45; // tilt forward when crouching
    ctx.rotate(bodyTilt);
    ctx.scale(bodyW / bodyH, 1);
    ctx.beginPath();
    ctx.arc(0, 0, bodyH, 0, Math.PI * 2);
    ctx.restore();
    ctx.fillStyle = '#8B5E3C';
    ctx.fill();
    ctx.strokeStyle = '#6B3F1F';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Belly (lighter, facing right)
    ctx.save();
    ctx.translate(bodyCX + 3, bodyCY + 1);
    ctx.rotate(bodyTilt);
    ctx.scale(bodyW * 0.6 / bodyH, 1);
    ctx.beginPath();
    ctx.arc(0, 0, bodyH * 0.7, 0, Math.PI * 2);
    ctx.restore();
    ctx.fillStyle = '#BF9370';
    ctx.fill();

    // --- Front leg ---
    const kneeFrontX = x + 6 + (1 - tc) * 8 - bodyLean * 0.2;
    const kneeFrontY = (footY + hipY) / 2 + (1 - tc) * 6;

    ctx.strokeStyle = '#6B3F1F';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x + 4, footY);
    ctx.quadraticCurveTo(kneeFrontX, kneeFrontY, bodyCX + 4, hipY - 2);
    ctx.stroke();

    // Front foot
    ctx.fillStyle = '#5C3A1E';
    ctx.beginPath();
    ctx.ellipse(x + 4, footY + 1, 5, 5, 0.2, 0, Math.PI * 2);
    ctx.fill();

    // --- Arm (one visible in profile, in front) ---
    const armX = bodyCX + 8;
    const armY = shoulderY + 6;
    const handX = armX + 6 + (1 - tc) * 4;
    const handY = armY + 4 + (1 - tc) * 8;

    ctx.strokeStyle = '#8B5E3C';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(armX, armY);
    ctx.quadraticCurveTo(armX + 8, armY - 2, handX, handY);
    ctx.stroke();

    // Paw
    ctx.fillStyle = '#5C3A1E';
    ctx.beginPath();
    ctx.arc(handX, handY, 3, 0, Math.PI * 2);
    ctx.fill();

    // --- Head (side profile, facing right) ---
    const headX = x + 4 - bodyLean * 0.2;
    const headR = 11;

    // Head shape (slightly elongated forward)
    ctx.beginPath();
    ctx.save();
    ctx.translate(headX, headY);
    ctx.scale(1.15, 1);
    ctx.arc(0, 0, headR, 0, Math.PI * 2);
    ctx.restore();
    ctx.fillStyle = '#8B5E3C';
    ctx.fill();
    ctx.strokeStyle = '#6B3F1F';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Cheek puff (facing right)
    ctx.beginPath();
    ctx.arc(headX + 6, headY + 4, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#A0714F';
    ctx.fill();

    // Muzzle
    ctx.beginPath();
    ctx.ellipse(headX + 12, headY + 2, 5, 4, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#9B6B4A';
    ctx.fill();

    // Eye (one visible in profile)
    ctx.fillStyle = '#1a1a1a';
    ctx.beginPath();
    ctx.arc(headX + 5, headY - 3, 2.2, 0, Math.PI * 2);
    ctx.fill();

    // Eye shine
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(headX + 5.8, headY - 3.8, 0.9, 0, Math.PI * 2);
    ctx.fill();

    // Nose (at tip of muzzle)
    ctx.beginPath();
    ctx.arc(headX + 16, headY + 1, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = '#2D1A0E';
    ctx.fill();

    // Beaver teeth! (two big ones hanging from muzzle)
    ctx.fillStyle = '#FFFDE8';
    ctx.beginPath();
    ctx.moveTo(headX + 11, headY + 5);
    ctx.lineTo(headX + 13, headY + 5);
    ctx.lineTo(headX + 12.5, headY + 11);
    ctx.lineTo(headX + 11.5, headY + 11);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(headX + 13.5, headY + 5);
    ctx.lineTo(headX + 15.5, headY + 5);
    ctx.lineTo(headX + 15, headY + 10.5);
    ctx.lineTo(headX + 14, headY + 10.5);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#C8B080';
    ctx.lineWidth = 0.5;
    ctx.stroke();

    // Ear (one visible, at top-back of head)
    ctx.beginPath();
    ctx.arc(headX - 4, headY - 9, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#6B3F1F';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(headX - 4, headY - 9, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = '#D4A07A';
    ctx.fill();
}

// Rendering
function draw() {
    // Clear canvas
    ctx.fillStyle = '#87CEEB';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Draw terrain
    terrain.draw();

    // Update board visual angle — smoothly track terrain slope beneath board
    const terrainSlope = terrain.getSlopeAt(character.x);
    if (character.airborne) {
        let angleDiff = terrainSlope - character.boardAngle;
        if (angleDiff >  BOARD_MAX_ANGULAR_RATE) angleDiff =  BOARD_MAX_ANGULAR_RATE;
        if (angleDiff < -BOARD_MAX_ANGULAR_RATE) angleDiff = -BOARD_MAX_ANGULAR_RATE;
        character.boardAngle += angleDiff;
    } else {
        character.boardAngle = terrainSlope;
    }

    // Draw character
    const drawFn = CHARACTER === 'beaver' ? drawBeaver :
                   CHARACTER === 'human'  ? drawHuman  : drawSimple;
    drawFn(
        character.x, character.boardY, character.riderY,
        character.springLength, character.boardAngle,
        character.isPumping, character.isPulling
    );

    // Debug info (text)
    ctx.fillStyle = '#333';
    ctx.font = '14px monospace';
    ctx.fillText(`Spring: ${character.springLength.toFixed(1)}`, 10, 20);
    ctx.fillText(`Speed: ${Math.abs(character.velX).toFixed(2)}`, 10, 40);
    ctx.fillText(`Airborne: ${character.airborne}`, 10, 60);

    // Debug spring gauge (top-right)
    const gaugeX = canvas.width - 50;
    const gaugeTop = 20;
    const gaugeHeight = 120;
    const gaugeWidth = 20;

    // Background
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.fillRect(gaugeX - gaugeWidth / 2, gaugeTop, gaugeWidth, gaugeHeight);

    // Map spring lengths to gauge positions (top = MIN/crouched, bottom = MAX/extended)
    const lenToY = (len) => gaugeTop + gaugeHeight * ((len - MIN_LENGTH) / (MAX_LENGTH - MIN_LENGTH));

    // Rest length marker
    const restY = lenToY(REST_LENGTH);
    ctx.strokeStyle = '#888';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(gaugeX - gaugeWidth / 2 - 4, restY);
    ctx.lineTo(gaugeX + gaugeWidth / 2 + 4, restY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Target length marker (thin horizontal bar)
    const targetY = lenToY(character.targetLength);
    ctx.fillStyle = '#4ecdc4';
    ctx.fillRect(gaugeX - gaugeWidth / 2 - 2, targetY - 1, gaugeWidth + 4, 3);

    // Current spring length (filled bar from rest line)
    const currentY = lenToY(character.springLength);
    const barTop = Math.min(currentY, restY);
    const barBot = Math.max(currentY, restY);
    ctx.fillStyle = character.springLength < REST_LENGTH ? '#ff6b6b' : '#ffd93d';
    ctx.fillRect(gaugeX - gaugeWidth / 2 + 2, barTop, gaugeWidth - 4, barBot - barTop);

    // Current position indicator
    ctx.fillStyle = '#333';
    ctx.beginPath();
    ctx.arc(gaugeX, currentY, 4, 0, Math.PI * 2);
    ctx.fill();

    // Labels
    ctx.fillStyle = '#555';
    ctx.font = '10px monospace';
    ctx.textAlign = 'right';
    ctx.fillText('MIN', gaugeX - gaugeWidth / 2 - 6, gaugeTop + 4);
    ctx.fillText('MAX', gaugeX - gaugeWidth / 2 - 6, gaugeTop + gaugeHeight + 4);
    ctx.fillText('REST', gaugeX - gaugeWidth / 2 - 6, restY + 3);
    ctx.textAlign = 'left';

    // --- Extension rate gauge (second vertical bar, right of spring gauge) ---
    const rateGaugeX = gaugeX + 40;
    const rateMax = 3;   // max expected rate (px/frame) for full gauge deflection

    // Background
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.fillRect(rateGaugeX - gaugeWidth / 2, gaugeTop, gaugeWidth, gaugeHeight);

    // Center line (rate = 0)
    const rateMidY = gaugeTop + gaugeHeight / 2;
    ctx.strokeStyle = '#888';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(rateGaugeX - gaugeWidth / 2 - 4, rateMidY);
    ctx.lineTo(rateGaugeX + gaugeWidth / 2 + 4, rateMidY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Rate bar (extends up for retraction / negative rate, down for extension / positive rate)
    const rate = character.debugExtensionRate;
    const rateFrac = Math.min(1, Math.abs(rate) / rateMax);
    const rateBarH = rateFrac * (gaugeHeight / 2);
    ctx.fillStyle = rate >= 0 ? '#ffd93d' : '#ff6b6b'; // yellow = extending, red = retracting
    if (rate >= 0) {
        ctx.fillRect(rateGaugeX - gaugeWidth / 2 + 2, rateMidY, gaugeWidth - 4, rateBarH);
    } else {
        ctx.fillRect(rateGaugeX - gaugeWidth / 2 + 2, rateMidY - rateBarH, gaugeWidth - 4, rateBarH);
    }

    // Current rate indicator dot
    const rateDotY = rateMidY + (rate / rateMax) * (gaugeHeight / 2);
    const clampedDotY = Math.max(gaugeTop, Math.min(gaugeTop + gaugeHeight, rateDotY));
    ctx.fillStyle = '#333';
    ctx.beginPath();
    ctx.arc(rateGaugeX, clampedDotY, 4, 0, Math.PI * 2);
    ctx.fill();

    // Labels
    ctx.fillStyle = '#555';
    ctx.font = '10px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('dH', rateGaugeX, gaugeTop - 4);
    ctx.textAlign = 'left';

    // --- Horizontal force bars (below the spring gauge) ---
    const barBaseX = canvas.width - 110;
    const barMaxW  = DEBUG_BAR_MAX_W;
    const barH     = DEBUG_BAR_H;
    const forceScale = DEBUG_FORCE_SCALE;
    const forceBarY0 = gaugeTop + gaugeHeight + 30;

    // Helper: draw a centered horizontal bar
    function drawForceBar(label, value, yPos, posColor, negColor) {
        // Background
        ctx.fillStyle = 'rgba(0,0,0,0.1)';
        ctx.fillRect(barBaseX - barMaxW, yPos, barMaxW * 2, barH);

        // Center line
        ctx.strokeStyle = '#888';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(barBaseX, yPos);
        ctx.lineTo(barBaseX, yPos + barH);
        ctx.stroke();

        // Value bar
        const barW = Math.min(barMaxW, Math.abs(value) * forceScale);
        ctx.fillStyle = value >= 0 ? posColor : negColor;
        if (value >= 0) {
            ctx.fillRect(barBaseX, yPos + 1, barW, barH - 2);
        } else {
            ctx.fillRect(barBaseX - barW, yPos + 1, barW, barH - 2);
        }

        // Label
        ctx.fillStyle = '#555';
        ctx.font = '10px monospace';
        ctx.textAlign = 'right';
        ctx.fillText(label, barBaseX - barMaxW - 4, yPos + barH - 1);
        ctx.textAlign = 'left';
    }

    drawForceBar('SLOPE', character.debugTangential, forceBarY0, '#11a096', '#ff6b6b');
    drawForceBar('DRAG', -character.debugFriction, forceBarY0 + barH + 6, '#ffd93d', '#ff6b6b');
}

// Game loop
let lastTimestamp = 0;
let accumulator  = 0;
const TICK_MS    = 16;           // fixed physics timestep

// Snapshot of visual state for interpolation between physics ticks
const prevState = {
    x: 0, boardY: 0, riderY: 0, springLength: 0,
    worldOffset: 0, worldOffsetY: 0
};

function snapshotState() {
    prevState.x            = character.x;
    prevState.boardY       = character.boardY;
    prevState.riderY       = character.riderY;
    prevState.springLength = character.springLength;
    prevState.worldOffset  = terrain.worldOffset;
    prevState.worldOffsetY = terrain.worldOffsetY;
}

function gameLoop(timestamp) {
    const elapsed = timestamp - lastTimestamp;
    lastTimestamp = timestamp;
    game.time = timestamp;

    // Accumulate real time, scaled by GAME_SPEED; cap to avoid spiral of death after tab-away
    accumulator += Math.min(elapsed, 64) * GAME_SPEED;

    // Step physics in fixed increments, snapshotting before each tick
    let ticked = false;
    while (accumulator >= TICK_MS) {
        snapshotState();
        updatePhysics(TICK_MS);
        accumulator -= TICK_MS;
        ticked = true;
    }

    // Interpolate visual state between previous and current physics state
    // to eliminate jitter at low GAME_SPEED.
    if (ticked) {
        const alpha = accumulator / TICK_MS;  // 0 = previous tick, 1 = current tick
        const lerp = (a, b) => a + (b - a) * alpha;

        // Save true physics state
        const trueX            = character.x;
        const trueBoardY       = character.boardY;
        const trueRiderY       = character.riderY;
        const trueSpringLen    = character.springLength;
        const trueWorldOffset  = terrain.worldOffset;
        const trueWorldOffsetY = terrain.worldOffsetY;

        // Interpolate for rendering
        character.x            = lerp(prevState.x,            trueX);
        character.boardY       = lerp(prevState.boardY,       trueBoardY);
        character.riderY       = lerp(prevState.riderY,       trueRiderY);
        character.springLength = lerp(prevState.springLength,  trueSpringLen);
        terrain.worldOffset    = lerp(prevState.worldOffset,  trueWorldOffset);
        terrain.worldOffsetY   = lerp(prevState.worldOffsetY, trueWorldOffsetY);

        draw();

        // Restore true physics state so next tick starts from correct position
        character.x            = trueX;
        character.boardY       = trueBoardY;
        character.riderY       = trueRiderY;
        character.springLength = trueSpringLen;
        terrain.worldOffset    = trueWorldOffset;
        terrain.worldOffsetY   = trueWorldOffsetY;
    } else {
        // No tick this frame — just redraw at the same interpolated position as last time
        draw();
    }
    
    if (game.running) {
        requestAnimationFrame(gameLoop);
    }
}

// Input handling
function handleKeyDown(e) {
    if (e.code === PUMP_KEY) {
        e.preventDefault();
        character.isPumping = true;
    } else if (e.code === PULL_KEY) {
        e.preventDefault();
        character.isPulling = true;
    }
}

function handleKeyUp(e) {
    if (e.code === PUMP_KEY) {
        character.isPumping = false;
    } else if (e.code === PULL_KEY) {
        character.isPulling = false;
    }
}

// Touch / button handling
function bindButton(id, onPress, onRelease) {
    const el = document.getElementById(id);
    if (!el) return;
    const press = (e) => { e.preventDefault(); el.classList.add('pressed');    onPress();   };
    const release = (e) => {                    el.classList.remove('pressed'); onRelease(); };
    el.addEventListener('touchstart',  press,   { passive: false });
    el.addEventListener('touchend',    release, { passive: false });
    el.addEventListener('touchcancel', release, { passive: false });
    el.addEventListener('mousedown',   press);
    el.addEventListener('mouseup',     release);
    el.addEventListener('mouseleave',  release);
}

bindButton('btn-pull',
    () => { character.isPulling = true;  character.isPumping = false; },
    () => { character.isPulling = false; }
);
bindButton('btn-pump',
    () => { character.isPumping = true;  character.isPulling = false; },
    () => { character.isPumping = false; }
);

// Event listeners
document.addEventListener('keydown', handleKeyDown);
document.addEventListener('keyup', handleKeyUp);

// Initialize character position from terrain
character.boardY = terrain.getHeightAt(character.x);
character.riderY = character.boardY - REST_LENGTH;
character.prevBoardY = character.boardY;
character.prevRiderY = character.riderY;
// Set initial velocities to terrain-following velocity for rigid model
const initSlope = terrain.getSlopeAt(character.x);
character.riderVelY = character.velX * Math.sin(initSlope) / Math.max(Math.cos(initSlope), 0.01);
character.prevBoardVelY = character.velX * Math.sin(initSlope) / Math.max(Math.cos(initSlope), 0.01);

// Initialize interpolation snapshot
snapshotState();

// Start
requestAnimationFrame(gameLoop);
