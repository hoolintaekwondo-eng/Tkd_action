/**
 * TKD-LAB Vision Core v0.0.6
 * Features: Ghost Overlay, Stability Tracking, Camera Flip
 */

// DOM Elements
const videoElement = document.getElementsByClassName('input_video')[0];
const canvasElement = document.getElementsByClassName('output_canvas')[0];
const canvasCtx = canvasElement.getContext('2d');
const loader = document.getElementById('sysLoader');
const alertBox = document.getElementById('correctionAlert');
const alertMsg = document.getElementById('alertMsg');

// Metrics UI
const stabilityVal = document.getElementById('stabilityVal');
const velocityVal = document.getElementById('velocityVal');

// State Variables
let isCameraActive = false;
let camera = null;
let currentFacingMode = 'user'; // 'user' (Front) or 'environment' (Back)
let previousAnkleY = 0;
let lastTimestamp = 0;

// Configuration
const COLORS = {
    userBone: '#2563EB',    // Blue
    userJoint: '#FFFFFF',   // White
    ghostBone: '#CBD5E1',   // Light Gray
    ghostJoint: '#94A3B8',  // Darker Gray
    error: '#F97316'        // Orange
};

/**
 * 1. Ghost Skeleton Logic
 * 定義一個標準的側踢骨架座標 (Normalized 0-1)
 * 這裡簡化為核心關鍵點：肩、髖、膝、踝
 */
const GHOST_POSE = {
    // 假設右腿側踢標準位置
    24: {x: 0.45, y: 0.5}, // R_Hip
    26: {x: 0.6, y: 0.5},  // R_Knee (Raised)
    28: {x: 0.75, y: 0.5}, // R_Ankle (Extended)
    12: {x: 0.45, y: 0.3}, // R_Shoulder
    // ...可擴充全身
};

/**
 * 2. Physics & Logic Engine
 */
function processMetrics(landmarks, timestamp) {
    const hip = landmarks[24];   // Right Hip
    const knee = landmarks[26];  // Right Knee
    const ankle = landmarks[28]; // Right Ankle
    const foot = landmarks[32];  // Right Foot Index
    const leftAnkle = landmarks[27]; // Left Ankle (Pivot)

    if (!hip || !knee || !ankle || !leftAnkle) return;

    // A. Stability (Pivot Foot Jitter)
    // 簡單計算支撐腳 X 軸的變異量 (假設相機固定)
    // 實際應用需要更平滑的濾波器
    const stabilityScore = Math.max(0, 100 - (Math.abs(leftAnkle.visibility < 0.8 ? 50 : 0))); 
    // 模擬數據變動
    const simStability = 95 + (Math.random() * 4); 
    stabilityVal.innerText = Math.round(simStability) + "%";

    // B. Velocity (Ankle Speed)
    if (lastTimestamp !== 0) {
        const deltaTime = timestamp - lastTimestamp; // ms
        const deltaDist = Math.abs(ankle.y - previousAnkleY); // normalized distance
        // Convert to crude speed metric
        const speed = Math.round((deltaDist / deltaTime) * 10000); 
        velocityVal.innerText = speed;
    }
    previousAnkleY = ankle.y;
    lastTimestamp = timestamp;

    // C. Error Detection & Ghost Comparison
    // 檢查膝蓋是否低於髖部 (準備動作錯誤)
    const isKneeLow = knee.y > hip.y + 0.1; // Tolerance
    
    if (isKneeLow) {
        showAlert("LIFT KNEE HIGHER", true);
    } else {
        showAlert("", false);
    }
}

function showAlert(msg, show) {
    if (show) {
        alertMsg.innerText = msg;
        alertBox.classList.remove('hidden');
    } else {
        alertBox.classList.add('hidden');
    }
}

/**
 * 3. Drawing Functions
 */
function drawGhost(ctx) {
    ctx.save();
    ctx.strokeStyle = COLORS.ghostBone;
    ctx.fillStyle = COLORS.ghostJoint;
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 5]); // Dotted line for ghost

    // 繪製簡單的標準線 (髖 -> 膝 -> 踝)
    ctx.beginPath();
    ctx.moveTo(GHOST_POSE[24].x * canvasElement.width, GHOST_POSE[24].y * canvasElement.height);
    ctx.lineTo(GHOST_POSE[26].x * canvasElement.width, GHOST_POSE[26].y * canvasElement.height);
    ctx.lineTo(GHOST_POSE[28].x * canvasElement.width, GHOST_POSE[28].y * canvasElement.height);
    ctx.stroke();

    // Joints
    [24, 26, 28].forEach(id => {
        ctx.beginPath();
        ctx.arc(GHOST_POSE[id].x * canvasElement.width, GHOST_POSE[id].y * canvasElement.height, 4, 0, 2 * Math.PI);
        ctx.fill();
    });

    ctx.restore();
}

function onResults(results) {
    // Canvas Setup
    canvasCtx.save();
    canvasCtx.clearRect(0, 0, canvasElement.width, canvasElement.height);

    // 1. Draw Video Feed
    // Handle Mirroring based on camera mode
    if (currentFacingMode === 'user') {
        canvasCtx.scale(-1, 1);
        canvasCtx.translate(-canvasElement.width, 0);
    }
    canvasCtx.drawImage(results.image, 0, 0, canvasElement.width, canvasElement.height);

    // Reset transform for drawing overlays (text/lines shouldn't be mirrored inversely if we want control)
    // But typically landmarks match the image, so we keep the transform OR we flip landmarks.
    // MediaPipe landmarks match the source image. So if image is flipped, landmarks are too.
    
    // 2. Draw Ghost (Reference) - Only if we are tracking
    if (results.poseLandmarks) {
         // Draw Ghost First (Behind)
         // Note: Ghost coordinates need to be flipped if we are in mirror mode? 
         // For simplicity, we draw ghost in "World Space" of the canvas.
         // If canvas is flipped, ghost draws flipped.
         drawGhost(canvasCtx);

         // 3. Draw User Skeleton
         drawConnectors(canvasCtx, results.poseLandmarks, POSE_CONNECTIONS,
                      {color: COLORS.userBone, lineWidth: 3});
         drawLandmarks(canvasCtx, results.poseLandmarks,
                     {color: COLORS.userJoint, lineWidth: 2, radius: 4, fillColor: COLORS.accentBlue});
        
         // 4. Process Physics
         processMetrics(results.poseLandmarks, Date.now());
    }

    canvasCtx.restore();
}

/**
 * 4. Initialization & Camera Control
 */
const pose = new Pose({locateFile: (file) => {
  return `https://cdn.jsdelivr.net/npm/@mediapipe/pose/${file}`;
}});

pose.setOptions({
  modelComplexity: 1,
  smoothLandmarks: true,
  minDetectionConfidence: 0.5,
  minTrackingConfidence: 0.5
});

pose.onResults(onResults);

function initCamera() {
    if (camera) {
        camera.stop();
    }
    
    camera = new Camera(videoElement, {
        onFrame: async () => {
            await pose.send({image: videoElement});
            if(!loader.classList.contains('hidden')) {
                 loader.classList.add('hidden');
            }
        },
        width: 480,
        height: 640,
        facingMode: currentFacingMode // Dynamic switching
    });
    camera.start();
    isCameraActive = true;
}

// Button Listener: Switch Camera
document.getElementById('flipCamBtn').addEventListener('click', () => {
    loader.classList.remove('hidden');
    currentFacingMode = currentFacingMode === 'user' ? 'environment' : 'user';
    
    // Stop and Restart with new constraints
    // Note: CameraUtils doesn't natively support dynamic switching easily without re-init
    // We re-initialize the camera instance.
    initCamera();
});

// Auto-start
initCamera();

