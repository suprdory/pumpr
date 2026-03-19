// Pumpr - Snowboard pumping game
// Character modeled as mass on spring

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

// Canvas setup
canvas.width = 800;
canvas.height = 600;

// Physics constants
const GRAVITY = 0.5;
const SPRING_CONSTANT = 0.15;
const DAMPING = 0.92;
const REST_LENGTH = 50;
const MIN_LENGTH = 25;
const MAX_LENGTH = 80;

// Game state
const game = {
    running: true,
    time: 0
};

// Character - mass on spring model
const character = {
    // Board position (contact point with ground)
    boardX: 200,
    boardY: 400,
    boardVelX: 2,
    boardVelY: 0,
    
    // Mass position (rider's center of mass, relative to board)
    massOffsetX: 0,
    massOffsetY: -REST_LENGTH,
    massVelX: 0,
    massVelY: 0,
    
    // Spring state
    springLength: REST_LENGTH,
    targetLength: REST_LENGTH,
    
    // Control state
    isPumping: false,
    isPulling: false
};

// Simple terrain (will be procedurally generated later)
const terrain = {
    points: [],
    
    generate() {
        this.points = [];
        let x = 0;
        let y = 400;
        
        while (x < canvas.width + 200) {
            this.points.push({ x, y });
            x += 20;
            // Simple rolling hills
            y = 400 + Math.sin(x * 0.01) * 50 + Math.sin(x * 0.03) * 30;
        }
    },
    
    getHeightAt(x) {
        // Find segment containing x
        for (let i = 0; i < this.points.length - 1; i++) {
            const p1 = this.points[i];
            const p2 = this.points[i + 1];
            
            if (x >= p1.x && x < p2.x) {
                // Linear interpolation
                const t = (x - p1.x) / (p2.x - p1.x);
                return p1.y + t * (p2.y - p1.y);
            }
        }
        return 400;
    },
    
    getSlopeAt(x) {
        const dx = 1;
        const y1 = this.getHeightAt(x - dx);
        const y2 = this.getHeightAt(x + dx);
        return Math.atan2(y2 - y1, 2 * dx);
    },
    
    draw() {
        ctx.beginPath();
        ctx.moveTo(this.points[0].x, this.points[0].y);
        
        for (let i = 1; i < this.points.length; i++) {
            ctx.lineTo(this.points[i].x, this.points[i].y);
        }
        
        ctx.lineTo(this.points[this.points.length - 1].x, canvas.height);
        ctx.lineTo(this.points[0].x, canvas.height);
        ctx.closePath();
        
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.strokeStyle = '#ccc';
        ctx.lineWidth = 2;
        ctx.stroke();
    }
};

// Physics update
function updatePhysics(dt) {
    // Handle pump/pull controls
    if (character.isPumping) {
        character.targetLength = MIN_LENGTH;
    } else if (character.isPulling) {
        character.targetLength = MAX_LENGTH;
    } else {
        character.targetLength = REST_LENGTH;
    }
    
    // Spring force on mass
    const currentLength = Math.sqrt(
        character.massOffsetX ** 2 + character.massOffsetY ** 2
    );
    
    const springForce = SPRING_CONSTANT * (character.targetLength - currentLength);
    
    // Normalized direction from board to mass
    const dirX = character.massOffsetX / currentLength;
    const dirY = character.massOffsetY / currentLength;
    
    // Apply spring force to mass velocity
    character.massVelX += springForce * dirX;
    character.massVelY += springForce * dirY;
    
    // Apply gravity to mass
    character.massVelY += GRAVITY;
    
    // Damping
    character.massVelX *= DAMPING;
    character.massVelY *= DAMPING;
    
    // Update mass position
    character.massOffsetX += character.massVelX;
    character.massOffsetY += character.massVelY;
    
    // Constrain spring length
    const newLength = Math.sqrt(
        character.massOffsetX ** 2 + character.massOffsetY ** 2
    );
    
    if (newLength > MAX_LENGTH) {
        character.massOffsetX = (character.massOffsetX / newLength) * MAX_LENGTH;
        character.massOffsetY = (character.massOffsetY / newLength) * MAX_LENGTH;
    } else if (newLength < MIN_LENGTH) {
        character.massOffsetX = (character.massOffsetX / newLength) * MIN_LENGTH;
        character.massOffsetY = (character.massOffsetY / newLength) * MIN_LENGTH;
    }
    
    // Get terrain info at board position
    const slope = terrain.getSlopeAt(character.boardX);
    const groundY = terrain.getHeightAt(character.boardX);
    
    // Gravity component along slope accelerates board
    const slopeAccel = GRAVITY * Math.sin(slope);
    character.boardVelX += slopeAccel * 0.5;
    
    // Reaction force from spring affects board (Newton's 3rd law)
    // When pumping (compressing spring), push into ground
    // When pulling (extending spring), lift from ground
    const reactionForce = -springForce;
    
    // Normal force affects friction and ability to accelerate
    // Pumping at bottom of dip = more grip = more speed
    // Pulling at top of crest = less weight = maintain speed
    const normalForce = 1 + reactionForce * 0.1;
    
    // Friction (minimal on snow)
    character.boardVelX *= 0.998;
    
    // Update board position
    character.boardX += character.boardVelX;
    character.boardY = groundY;
    
    // Scroll terrain if board goes past midpoint
    if (character.boardX > canvas.width * 0.4) {
        const shift = character.boardX - canvas.width * 0.4;
        character.boardX = canvas.width * 0.4;
        
        // Shift terrain points
        for (const point of terrain.points) {
            point.x -= shift;
        }
        
        // Remove points that went off screen and add new ones
        while (terrain.points.length > 0 && terrain.points[0].x < -50) {
            terrain.points.shift();
        }
        
        while (terrain.points[terrain.points.length - 1].x < canvas.width + 200) {
            const lastPoint = terrain.points[terrain.points.length - 1];
            const newX = lastPoint.x + 20;
            const newY = 400 + Math.sin(newX * 0.01 + game.time * 0.001) * 50 + 
                        Math.sin(newX * 0.03) * 30;
            terrain.points.push({ x: newX, y: newY });
        }
    }
    
    character.springLength = newLength;
}

// Rendering
function draw() {
    // Clear canvas
    ctx.fillStyle = '#87CEEB';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    
    // Draw terrain
    terrain.draw();
    
    // Calculate absolute mass position
    const massX = character.boardX + character.massOffsetX;
    const massY = character.boardY + character.massOffsetY;
    
    // Draw spring (as line)
    ctx.beginPath();
    ctx.moveTo(character.boardX, character.boardY);
    ctx.lineTo(massX, massY);
    ctx.strokeStyle = '#666';
    ctx.lineWidth = 3;
    ctx.stroke();
    
    // Draw board
    const slope = terrain.getSlopeAt(character.boardX);
    ctx.save();
    ctx.translate(character.boardX, character.boardY);
    ctx.rotate(slope);
    
    ctx.fillStyle = '#2d5a27';
    ctx.fillRect(-25, -3, 50, 6);
    
    ctx.restore();
    
    // Draw mass (rider)
    ctx.beginPath();
    ctx.arc(massX, massY, 15, 0, Math.PI * 2);
    ctx.fillStyle = character.isPumping ? '#ff6b6b' : 
                    character.isPulling ? '#4ecdc4' : '#ffd93d';
    ctx.fill();
    ctx.strokeStyle = '#333';
    ctx.lineWidth = 2;
    ctx.stroke();
    
    // Draw debug info
    ctx.fillStyle = '#333';
    ctx.font = '14px monospace';
    ctx.fillText(`Spring: ${character.springLength.toFixed(1)}`, 10, 20);
    ctx.fillText(`Speed: ${character.boardVelX.toFixed(2)}`, 10, 40);
}

// Game loop
function gameLoop(timestamp) {
    game.time = timestamp;
    
    updatePhysics(16);
    draw();
    
    if (game.running) {
        requestAnimationFrame(gameLoop);
    }
}

// Input handling
function handleKeyDown(e) {
    if (e.code === 'Space') {
        e.preventDefault();
        character.isPumping = true;
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
        e.preventDefault();
        character.isPulling = true;
    }
}

function handleKeyUp(e) {
    if (e.code === 'Space') {
        character.isPumping = false;
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
        character.isPulling = false;
    }
}

// Touch handling
let touchStartY = 0;

function handleTouchStart(e) {
    e.preventDefault();
    touchStartY = e.touches[0].clientY;
    character.isPumping = true;
}

function handleTouchMove(e) {
    e.preventDefault();
    const currentY = e.touches[0].clientY;
    const deltaY = touchStartY - currentY;
    
    if (deltaY > 30) {
        character.isPumping = false;
        character.isPulling = true;
    } else {
        character.isPumping = true;
        character.isPulling = false;
    }
}

function handleTouchEnd(e) {
    character.isPumping = false;
    character.isPulling = false;
}

// Event listeners
document.addEventListener('keydown', handleKeyDown);
document.addEventListener('keyup', handleKeyUp);
canvas.addEventListener('touchstart', handleTouchStart, { passive: false });
canvas.addEventListener('touchmove', handleTouchMove, { passive: false });
canvas.addEventListener('touchend', handleTouchEnd);

// Initialize and start
terrain.generate();
requestAnimationFrame(gameLoop);
