/* [CONFIG_MAP] Logic Core V.1.8.0 (Left-Stack Telemetry)
   Features: 6-Axis Data, Single-Side HUD, Free Mode Auto-Capture */

let detector;
let videoElement, canvas, ctx;
let animationFrameId;
let radarChart;

let smoothedPoses = null; 
let lastKeypoints = null;
let currentPhase = 'IDLE'; 
let lastSnapshotTime = 0;
const SNAPSHOT_COOLDOWN = 1500; 
let activeTargetMode = null; // null = Free Mode

let currentFacingMode = 'environment';
let captureTriggerMode = 'auto'; 

const BASE_CONFIG = {
    scoreThreshold: 0.4,       
    smoothingFactor: 0.7,      
    velocityTrigger: 10,       
    extensionTrigger: 145,   
    minKneeHeight: 0.8         
};

document.addEventListener('DOMContentLoaded', async () => {
    videoElement = document.getElementById('cameraFeed');
    canvas = document.getElementById('skeletonCanvas');
    ctx = canvas.getContext('2d');
    
    initRadarChart();
    setupButtons();
    window.toggleTargetModel = toggleTargetModel;

    try {
        updateSplash(10, "初始化系統環境...");
        updateSplash(30, "載入神經網路 (MoveNet)...");
        const model = poseDetection.SupportedModels.MoveNet;
        const detectorConfig = { modelType: poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING };
        detector = await poseDetection.createDetector(model, detectorConfig);
        
        updateSplash(60, "啟動光學感測器...");
        try {
            await startCameraWithTimeout(currentFacingMode, 8000);
        } catch (camError) {
            console.warn("後鏡頭失敗，切換前鏡頭...", camError);
            updateSplash(70, "切換前置鏡頭...");
            currentFacingMode = 'user';
            await startCameraWithTimeout('user', 8000);
        }
        
        updateSplash(100, "系統就緒！");
        setTimeout(() => {
            hideSplash();
            detectPoseLoop();
            updateSystemStatus();
        }, 500);

    } catch (error) {
        console.error("Boot Error:", error);
        document.getElementById('splashScreen').style.display = 'none';
        handleCameraError(error);
    }
});

function startCameraWithTimeout(facingMode, timeoutMs) {
    return Promise.race([
        startCamera(facingMode),
        new Promise((_, reject) => setTimeout(() => reject(new Error("CameraRequestTimeout")), timeoutMs))
    ]);
}

async function startCamera(facingMode) {
    if (videoElement.srcObject) {
        const tracks = videoElement.srcObject.getTracks();
        tracks.forEach(track => track.stop());
    }
    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: facingMode, width: { ideal: 640 }, height: { ideal: 480 } },
            audio: false
        });
        videoElement.srcObject = stream;
        return new Promise((resolve, reject) => {
            videoElement.onloadedmetadata = () => {
                videoElement.play().then(() => {
                    applyMirrorEffect();
                    resizeCanvas();
                    resolve();
                }).catch(e => reject(new Error(`PlayError: ${e.message}`)));
            };
            videoElement.onerror = (e) => reject(new Error(`VideoError: ${e.message}`));
        });
    } catch (error) { throw error; }
}

async function detectPoseLoop() {
    if (detector && videoElement.readyState === 4 && !videoElement.paused && !videoElement.ended) {
        try {
            const poses = await detector.estimatePoses(videoElement);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            drawGhostOverlay();
            if (poses.length > 0) {
                const smoothPose = applySmoothing(poses[0]);
                processPose(smoothPose);
            }
        } catch (e) { console.warn("Pose Error:", e); }
    }
    animationFrameId = requestAnimationFrame(detectPoseLoop);
}

function processPose(pose) {
    const kp = pose.keypoints;
    drawSkeleton(kp, BASE_CONFIG.scoreThreshold);
    
    const hip = kp[12]; const knee = kp[14]; const ankle = kp[16];
    const shoulderL = kp[5]; const shoulderR = kp[6];

    if (hip.score > BASE_CONFIG.scoreThreshold && knee.score > BASE_CONFIG.scoreThreshold && ankle.score > BASE_CONFIG.scoreThreshold) {
        const angle = calculateAngle(hip, knee, ankle);
        let velocity = 0;
        if (lastKeypoints) {
            const lastAnkle = lastKeypoints[16];
            velocity = Math.sqrt(Math.pow(ankle.x - lastAnkle.x, 2) + Math.pow(ankle.y - lastAnkle.y, 2)) * 10;
        }
        
        updateRealtimeMetrics(velocity, angle, hip, ankle, shoulderL, shoulderR, pose.score);

        if (captureTriggerMode === 'auto') {
            analyzeAutoTrigger(velocity, angle, hip, ankle);
        }
        lastKeypoints = kp;
    }
}

function updateRealtimeMetrics(velocity, angle, hip, ankle, shL, shR, poseScore) {
    updateUI('rt_speed', velocity.toFixed(1));
    const heightDiff = (hip.y - ankle.y) * 100;
    updateUI('rt_height', heightDiff > 0 ? "+" + Math.round(heightDiff) : Math.round(heightDiff));
    
    let balanceScore = 100;
    if(shL && shR) {
        const shoulderTilt = Math.abs(shL.y - shR.y) * 100; 
        balanceScore = Math.max(0, 100 - shoulderTilt * 2);
    }
    updateUI('rt_balance', Math.round(balanceScore));
    updateUI('rt_ext', Math.round(angle));
    updateUI('rt_stable', currentPhase === 'IDLE' ? 'WAIT' : 'ACT');
    updateUI('rt_form', Math.round(poseScore * 100) + "%");
}

function analyzeAutoTrigger(velocity, angle, hip, ankle) {
    const isLegLifted = ankle.y < (hip.y + 50); 
    if (velocity > BASE_CONFIG.velocityTrigger && isLegLifted) {
        currentPhase = 'ATTACK';
        const badge = document.getElementById('camModeBadge');
        if(badge) badge.innerText = "偵測到發力...";
    } else if (currentPhase === 'ATTACK' && velocity < 5) {
        const triggerAngle = activeTargetMode === 'g1' ? 155 : BASE_CONFIG.extensionTrigger;
        if (angle > triggerAngle && isLegLifted) {
            triggerSnapshot(angle, velocity, hip, ankle);
            currentPhase = 'IDLE';
        }
    }
}

function manualSnapshot() {
    captureImage(0); 
    const flash = document.getElementById('flashOverlay');
    if(flash) { flash.style.opacity = '0.8'; setTimeout(() => flash.style.opacity = '0', 150); }
}

function triggerSnapshot(angle, velocity, hip, ankle) {
    const now = Date.now();
    if (now - lastSnapshotTime < SNAPSHOT_COOLDOWN) return;
    lastSnapshotTime = now;

    const flash = document.getElementById('flashOverlay');
    if(flash) { flash.style.opacity = '0.8'; setTimeout(() => flash.style.opacity = '0', 150); }

    let scores = calculateScores(angle, velocity, hip, ankle);
    updateRadarChart(scores);
    const totalScore = Math.round((scores.speed + scores.extension + scores.height + scores.balance + scores.stability + scores.form) / 6);
    updateUI('lastScore', totalScore);
    captureImage(angle);
    
    setTimeout(() => updateCaptureUI(), 1000);
}

function calculateScores(angle, velocity, hip, ankle) {
    let scores = {};
    if (activeTargetMode === 'g1') {
        scores.extension = Math.max(0, 100 - (180 - angle) * 2); 
        let heightDiff = hip.y - ankle.y;
        scores.height = heightDiff > 0 ? Math.min(heightDiff * 0.8 + 60, 100) : 40; 
        scores.speed = Math.min(velocity * 5, 100);
        scores.balance = 80; scores.stability = 80; scores.form = 90;
    } else {
        scores.speed = Math.min((BASE_CONFIG.velocityTrigger + 5) * 4, 100);
        scores.extension = Math.min((angle / 180) * 100, 100);
        let heightRatio = 1 - (ankle.y / hip.y);
        scores.height = Math.min(Math.max(heightRatio * 100 + 50, 40), 100);
        scores.balance = 85; scores.stability = 90; scores.form = Math.min(ankle.score * 100 + 10, 100);
    }
    return scores;
}

function setupButtons() {
    const flipBtn = document.getElementById('flipCamBtn');
    if(flipBtn) {
        flipBtn.addEventListener('click', async () => {
            const nextMode = currentFacingMode === 'user' ? 'environment' : 'user';
            const splash = document.getElementById('splashScreen');
            if(splash) { splash.style.display = 'flex'; splash.classList.remove('fade-out'); updateSplash(50, "切換鏡頭中..."); }
            
            try {
                await startCameraWithTimeout(nextMode, 5000);
                currentFacingMode = nextMode;
                updateCaptureUI();
            } catch (e) { alert("切換鏡頭失敗：" + e.message); } 
            finally { hideSplash(); }
        });
    }

    const modeBtns = document.querySelectorAll('[data-capture]');
    modeBtns.forEach(btn => {
        btn.addEventListener('click', (e) => {
            modeBtns.forEach(b => b.classList.remove('active'));
            e.currentTarget.classList.add('active');
            captureTriggerMode = e.currentTarget.dataset.capture;
            updateCaptureUI();
        });
    });

    const shutterBtn = document.getElementById('manualTriggerBtn');
    if(shutterBtn) shutterBtn.addEventListener('click', manualSnapshot);

    const reloadBtn = document.getElementById('modalReloadBtn');
    if(reloadBtn) reloadBtn.addEventListener('click', () => window.location.reload());
    
    const closeBtn = document.getElementById('modalCloseBtn');
    if(closeBtn) closeBtn.addEventListener('click', () => {
        document.getElementById('errorModal').classList.add('hidden');
    });
}

function updateSystemStatus() { updateCaptureUI(); }

function updateCaptureUI() {
    const rearControls = document.getElementById('rearCamControls');
    const shutterBtn = document.getElementById('manualTriggerBtn');
    const badge = document.getElementById('camModeBadge');
    
    if (!rearControls || !shutterBtn || !badge) return;

    if (currentFacingMode === 'user') {
        rearControls.classList.add('hidden');
        shutterBtn.classList.add('hidden');
        captureTriggerMode = 'auto'; 
        badge.innerText = "前鏡頭：自動偵測";
        badge.style.background = "rgba(41, 128, 185, 0.8)";
    } else {
        rearControls.classList.remove('hidden');
        if (captureTriggerMode === 'manual') {
            shutterBtn.classList.remove('hidden');
            badge.innerText = "後鏡頭：手動拍攝";
            badge.style.background = "rgba(231, 76, 60, 0.8)";
        } else {
            shutterBtn.classList.add('hidden');
            badge.innerText = "後鏡頭：自動偵測";
            badge.style.background = "rgba(39, 174, 96, 0.8)";
        }
    }
    applyMirrorEffect();
}

function applyMirrorEffect() {
    const scale = currentFacingMode === 'user' ? -1 : 1;
    if(videoElement) videoElement.style.transform = `scaleX(${scale})`;
    if(canvas) canvas.style.transform = `scaleX(${scale})`;
}

const GHOST_SKELETON = [ {x: 0.5, y: 0.3}, {x: 0.45, y: 0.5}, {x: 0.7, y: 0.4}, {x: 0.85, y: 0.35} ];

function drawGhostOverlay() {
    if (activeTargetMode !== 'g1') return;
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.4)"; ctx.lineWidth = 4; ctx.setLineDash([10, 10]);
    ctx.beginPath();
    ctx.moveTo(GHOST_SKELETON[0].x * canvas.width, GHOST_SKELETON[0].y * canvas.height);
    for(let i=1; i<GHOST_SKELETON.length; i++) {
        ctx.lineTo(GHOST_SKELETON[i].x * canvas.width, GHOST_SKELETON[i].y * canvas.height);
    }
    ctx.stroke();
    ctx.scale(currentFacingMode === 'user' ? -1 : 1, 1);
    ctx.fillStyle = "rgba(255,255,255,0.8)"; ctx.font = "20px Arial";
    const textX = currentFacingMode === 'user' ? -canvas.width/2 : canvas.width/2;
    ctx.fillText("請對齊虛線", textX - 50, canvas.height * 0.2);
    ctx.restore();
}

function resizeCanvas() { if(videoElement && canvas) { canvas.width = videoElement.clientWidth; canvas.height = videoElement.clientHeight; } }
window.addEventListener('resize', resizeCanvas);

function updateSplash(percent, text) {
    const bar = document.getElementById('splashProgress');
    const status = document.getElementById('splashStatus');
    if (bar) bar.style.width = `${percent}%`;
    if (status) status.innerText = text;
}
function hideSplash() {
    const splash = document.getElementById('splashScreen');
    if (splash) { splash.classList.add('fade-out'); setTimeout(() => splash.style.display = 'none', 500); }
}
function handleCameraError(error) {
    let msg = `啟動失敗：<br>${error.message}`;
    if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
        msg = `<strong>🚫 權限被拒絕</strong><br>瀏覽器記住了封鎖設定。<br>請手動點擊網址列的 <strong>鎖頭圖示</strong> 解鎖權限。`;
    } else if (error.message.includes('CameraRequestTimeout')) {
        msg = `<strong>⚠️ 相機啟動逾時</strong><br>無法連接到相機，請檢查是否有其他 APP 佔用，或重新整理頁面。`;
    }
    showError(msg, true);
}
function showError(htmlMsg, showReloadBtn) {
    const modal = document.getElementById('errorModal');
    const msgBody = document.getElementById('errorMsgBody');
    const reloadBtn = document.getElementById('modalReloadBtn');
    if(modal && msgBody) {
        msgBody.innerHTML = htmlMsg;
        if(reloadBtn) reloadBtn.style.display = showReloadBtn ? 'block' : 'none';
        modal.classList.remove('hidden');
    }
}
function updateRadarChart(scores) {
    if (radarChart) {
        radarChart.data.datasets[0].data = [scores.speed, scores.extension, scores.height, scores.balance, scores.stability, scores.form];
        radarChart.update();
    }
}
function applySmoothing(rawPose) {
    if (!smoothedPoses) { smoothedPoses = rawPose; return rawPose; }
    const smoothKeypoints = rawPose.keypoints.map((curr, index) => {
        const prev = smoothedPoses.keypoints[index];
        if (curr.score < 0.2) return prev; 
        return {
            y: prev.y * BASE_CONFIG.smoothingFactor + curr.y * (1 - BASE_CONFIG.smoothingFactor),
            x: prev.x * BASE_CONFIG.smoothingFactor + curr.x * (1 - BASE_CONFIG.smoothingFactor),
            score: curr.score * 0.8 + prev.score * 0.2,
            name: curr.name
        };
    });
    smoothedPoses = { ...rawPose, keypoints: smoothKeypoints };
    return smoothedPoses;
}
function captureImage(angle) {
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = videoElement.clientWidth;
    tempCanvas.height = videoElement.clientHeight;
    const tCtx = tempCanvas.getContext('2d');
    tCtx.save();
    const scale = currentFacingMode === 'user' ? -1 : 1;
    tCtx.scale(scale, 1);
    const drawX = currentFacingMode === 'user' ? -tempCanvas.width : 0;
    tCtx.drawImage(videoElement, drawX, 0, tempCanvas.width, tempCanvas.height);
    tCtx.drawImage(canvas, drawX, 0, tempCanvas.width, tempCanvas.height);
    tCtx.restore();
    const imgUrl = tempCanvas.toDataURL('image/jpeg', 0.8);
    const gallery = document.getElementById('snapshotGallery');
    const emptyHint = gallery.querySelector('.empty-hint');
    if (emptyHint) emptyHint.remove();
    const card = document.createElement('div');
    card.className = 'snapshot-card';
    const badgeColor = activeTargetMode === 'g1' ? '#f1c40f' : (angle>160?'#27ae60':'#f39c12');
    card.innerHTML = `<img src="${imgUrl}"><div class="snapshot-badge" style="background:${badgeColor}">${activeTargetMode==='g1'?'G1: ':''}Ext: ${Math.round(angle)}°</div>`;
    gallery.insertBefore(card, gallery.firstChild);
}
function calculateAngle(a, b, c) {
    const radians = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(a.y - b.y, a.x - b.x);
    let angle = Math.abs(radians * 180.0 / Math.PI);
    if (angle > 180.0) angle = 360.0 - angle;
    return angle;
}
function updateUI(id, val) { const el = document.getElementById(id); if (el) el.innerText = val; }
function initRadarChart() {
    const ctxChart = document.getElementById('radarChart');
    if(!ctxChart) return;
    radarChart = new Chart(ctxChart.getContext('2d'), {
        type: 'radar',
        data: {
            labels: ['速度', '延伸', '高度', '平衡', '穩定', '判定'],
            datasets: [{
                label: 'Score', data: [0, 0, 0, 0, 0, 0], fill: true,
                backgroundColor: 'rgba(52, 152, 219, 0.2)', borderColor: 'rgba(52, 152, 219, 1)',
                pointBackgroundColor: 'rgba(52, 152, 219, 1)', pointBorderColor: '#fff'
            }]
        },
        options: {
            scales: { r: { angleLines: { color: '#eee' }, grid: { color: '#eee' }, suggestedMin: 0, suggestedMax: 100, ticks: { display: false }, pointLabels: { font: { size: 11, weight: 'bold' } } } },
            plugins: { legend: { display: false } }, animation: { duration: 800 }
        }
    });
}
function toggleTargetModel(modelId) {
    const card = document.getElementById(`refCard_${modelId}`);
    if (activeTargetMode === modelId) {
        activeTargetMode = null; card.classList.remove('selected');
        radarChart.data.datasets[0].borderColor = 'rgba(52, 152, 219, 1)';
    } else {
        activeTargetMode = modelId; card.classList.add('selected');
        radarChart.data.datasets[0].borderColor = 'rgba(241, 196, 15, 1)';
    }
    radarChart.update();
}
function drawSkeleton(keypoints, minConfidence) {
    const adjacentPairs = poseDetection.util.getAdjacentPairs(poseDetection.SupportedModels.MoveNet);
    ctx.lineWidth = 3;
    adjacentPairs.forEach(([i, j]) => {
        const kp1 = keypoints[i]; const kp2 = keypoints[j];
        if (kp1.score > minConfidence && kp2.score > minConfidence) {
            const isKickingLeg = (i >= 12 && i <= 16) || (j >= 12 && j <= 16);
            ctx.strokeStyle = isKickingLeg ? (activeTargetMode === 'g1' ? '#f1c40f' : '#3498db') : '#ffffff';
            ctx.beginPath(); ctx.moveTo(kp1.x, kp1.y); ctx.lineTo(kp2.x, kp2.y); ctx.stroke();
        }
    });
    keypoints.forEach((kp, idx) => {
        if (kp.score > minConfidence) {
            ctx.fillStyle = (idx >= 12 && idx <= 16) ? '#f1c40f' : '#27ae60';
            ctx.beginPath(); ctx.arc(kp.x, kp.y, 5, 0, 2 * Math.PI); ctx.fill();
        }
    });
}

