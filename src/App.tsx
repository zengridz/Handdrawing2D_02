/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Hands, Results } from '@mediapipe/hands';
import { Camera } from '@mediapipe/camera_utils';
import { motion } from 'motion/react';
import { Camera as CameraIcon, Hand, Sparkles, Eraser } from 'lucide-react';
import { cn } from './lib/utils';

// --- Types ---
interface Particle {
  id: string;
  x: number;
  y: number;
  color: string;
  size: number;
  opacity: number;
  createdAt: number;
}

// --- Constants ---
const COLORS = [
  '#00ffff', // 1: Cyan
  '#ff00ff', // 2: Magenta
  '#ffff00', // 3: Yellow
];

const GESTURE_DELAY = 1500; // 1.5 seconds
const PARTICLE_LIFETIME = 30000; // 30 seconds

// --- Components ---

// --- Helper for finger counting ---
const countFingers = (landmarks: any) => {
  let count = 0;
  
  // Thumb: Check distance from pinky base to tip vs IP joint
  const thumbTip = landmarks[4];
  const thumbIP = landmarks[3];
  const pinkyBase = landmarks[17];
  const distTip = Math.sqrt(Math.pow(thumbTip.x - pinkyBase.x, 2) + Math.pow(thumbTip.y - pinkyBase.y, 2));
  const distIP = Math.sqrt(Math.pow(thumbIP.x - pinkyBase.x, 2) + Math.pow(thumbIP.y - pinkyBase.y, 2));
  if (distTip > distIP) count++;

  // Fingers: Tip Y < PIP Y (lower Y is higher in screen coordinates)
  if (landmarks[8].y < landmarks[6].y) count++;   // Index
  if (landmarks[12].y < landmarks[10].y) count++; // Middle
  if (landmarks[16].y < landmarks[14].y) count++; // Ring
  if (landmarks[20].y < landmarks[18].y) count++; // Pinky

  return count;
};

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [particles, setParticles] = useState<Particle[]>([]);
  const [currentHandPos, setCurrentHandPos] = useState<{ x: number, y: number } | null>(null);
  const [currentErasePos, setCurrentErasePos] = useState<{ x: number, y: number } | null>(null);
  const [currentColor, setCurrentColor] = useState(COLORS[0]);
  const [isDrawing, setIsDrawing] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);

  // Smoothing & Interpolation Refs
  const smoothedPos = useRef<{ x: number, y: number } | null>(null);
  const lastDrawPos = useRef<{ x: number, y: number } | null>(null);
  const smoothedErasePos = useRef<{ x: number, y: number } | null>(null);

  // Gesture State
  const [detectedFingers, setDetectedFingers] = useState<number>(0);
  const [pendingGesture, setPendingGesture] = useState<number | null>(null);
  const [gestureProgress, setGestureProgress] = useState(0);
  const gestureTimerRef = useRef<NodeJS.Timeout | null>(null);
  const lastGestureRef = useRef<number>(0);

  // Refs for stable access in MediaPipe callbacks
  const latestState = useRef({ currentColor, particles });
  useEffect(() => {
    latestState.current = { currentColor, particles };
  }, [currentColor, particles]);

  const clearCanvas = useCallback(() => {
    setParticles([]);
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, []);

  // 2D Drawing Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animationFrameId: number;

    const render = () => {
      // Clear with slight fade for trail effect if we wanted, 
      // but here we manage particles in state for "celestial" persistence
      ctx.fillStyle = '#050505';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Draw stars background (static-ish)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
      for (let i = 0; i < 100; i++) {
        const x = (Math.sin(i * 123.45) * 0.5 + 0.5) * canvas.width;
        const y = (Math.cos(i * 678.90) * 0.5 + 0.5) * canvas.height;
        ctx.beginPath();
        ctx.arc(x, y, 1, 0, Math.PI * 2);
        ctx.fill();
      }

      // Draw particles
      const now = Date.now();
      const time = now / 1000;
      
      latestState.current.particles.forEach(p => {
        const age = now - p.createdAt;
        if (age > PARTICLE_LIFETIME) return;

        // Fade out over lifetime
        const lifeRatio = 1 - (age / PARTICLE_LIFETIME);
        
        // Breathing effect
        const breathe = Math.sin(time * 2 + p.x) * 0.2 + 1;
        const glow = Math.sin(time * 1.5 + p.y) * 0.3 + 0.7;

        ctx.shadowBlur = 15 * breathe;
        ctx.shadowColor = p.color;
        ctx.fillStyle = p.color;
        ctx.globalAlpha = p.opacity * glow * lifeRatio;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * breathe, 0, Math.PI * 2);
        ctx.fill();
      });

      // Draw Cursor
      if (currentHandPos) {
        ctx.shadowBlur = 20;
        ctx.shadowColor = currentColor;
        ctx.strokeStyle = currentColor;
        ctx.lineWidth = 2;
        ctx.globalAlpha = 0.8;
        ctx.beginPath();
        ctx.arc(currentHandPos.x, currentHandPos.y, 15, 0, Math.PI * 2);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(currentHandPos.x, currentHandPos.y, 2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Draw Eraser Hover
      if (currentErasePos) {
        ctx.shadowBlur = 15;
        ctx.shadowColor = 'rgba(255, 255, 255, 0.4)';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)';
        ctx.lineWidth = 2;
        ctx.globalAlpha = 0.3;
        
        // Outer ring
        ctx.beginPath();
        ctx.arc(currentErasePos.x, currentErasePos.y, 30, 0, Math.PI * 2);
        ctx.stroke();

        // Inner translucent fill to identify the "area of effect"
        ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
        ctx.fill();

        // Small center dot
        ctx.globalAlpha = 0.8;
        ctx.beginPath();
        ctx.arc(currentErasePos.x, currentErasePos.y, 2, 0, Math.PI * 2);
        ctx.fillStyle = 'white';
        ctx.fill();
      }

      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;

      animationFrameId = requestAnimationFrame(render);
    };

    render();
    return () => cancelAnimationFrame(animationFrameId);
  }, [currentHandPos, currentColor]);

  // MediaPipe Hands setup
  useEffect(() => {
    if (!videoRef.current) return;

    let active = true;
    const hands = new Hands({
      locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
    });

    hands.setOptions({
      maxNumHands: 2,
      modelComplexity: 1,
      minDetectionConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });

    hands.onResults((results: Results) => {
      if (!active) return;
      
      const { 
        currentColor: currentColorValue 
      } = latestState.current;

      if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
        // Determine which hand is which
        const handData = results.multiHandLandmarks.map((lm, index) => ({
          landmarks: lm,
          label: results.multiHandedness[index].label // 'Left' or 'Right'
        }));

        // Find specific hands
        const leftHand = handData.find(h => h.label === 'Left');
        const rightHand = handData.find(h => h.label === 'Right');

        // Drawing hand (Left)
        const drawingHand = leftHand || (!rightHand ? handData[0] : null);
        
        if (drawingHand) {
          const landmarks = drawingHand.landmarks;
          const fingerCount = countFingers(landmarks);
          setDetectedFingers(fingerCount);

          // Gesture Timer Logic for Color Selection
          if (fingerCount > 0 && fingerCount <= 3) {
            if (fingerCount !== lastGestureRef.current) {
              lastGestureRef.current = fingerCount;
              setPendingGesture(fingerCount);
              setGestureProgress(0);
              
              if (gestureTimerRef.current) clearTimeout(gestureTimerRef.current);
              
              const startTime = Date.now();
              const interval = setInterval(() => {
                const elapsed = Date.now() - startTime;
                const progress = Math.min(elapsed / GESTURE_DELAY, 1);
                setGestureProgress(progress);
                if (progress >= 1) clearInterval(interval);
              }, 50);
    
              gestureTimerRef.current = setTimeout(() => {
                clearInterval(interval);
                if (fingerCount >= 1 && fingerCount <= 3) {
                  setCurrentColor(COLORS[fingerCount - 1]);
                }
                setPendingGesture(null);
                setGestureProgress(0);
              }, GESTURE_DELAY);
            }
          } else {
            lastGestureRef.current = 0;
            setPendingGesture(null);
            setGestureProgress(0);
            if (gestureTimerRef.current) clearTimeout(gestureTimerRef.current);
          }

          // 2D Mapping
          const indexTip = landmarks[8];
          const canvas = canvasRef.current;
          if (canvas) {
            // Mirror X because camera is mirrored
            const rawX = (1 - indexTip.x) * canvas.width;
            const rawY = indexTip.y * canvas.height;

            // Apply EMA smoothing to reduce jitter
            if (!smoothedPos.current) {
              smoothedPos.current = { x: rawX, y: rawY };
            } else {
              const lerpFactor = 0.4;
              smoothedPos.current.x += (rawX - smoothedPos.current.x) * lerpFactor;
              smoothedPos.current.y += (rawY - smoothedPos.current.y) * lerpFactor;
            }

            const x = smoothedPos.current.x;
            const y = smoothedPos.current.y;

            if (fingerCount > 0) {
              setCurrentHandPos({ x, y });
            } else {
              setCurrentHandPos(null);
              smoothedPos.current = null;
            }

            // Open palm = at least 4 fingers extended
            const openPalm = fingerCount >= 4;
            setIsDrawing(openPalm);

            if (openPalm) {
              const lx = lastDrawPos.current?.x ?? x;
              const ly = lastDrawPos.current?.y ?? y;
              
              const dist = Math.sqrt(Math.pow(x - lx, 2) + Math.pow(y - ly, 2));
              // Interpolate points between last and current position for smoothness
              const steps = Math.max(1, Math.floor(dist / 3)); 
              
              const interpolated: Particle[] = [];
              const now = Date.now();
              
              for (let i = 1; i <= steps; i++) {
                const t = i / steps;
                interpolated.push({
                  id: Math.random().toString(36).substr(2, 9),
                  x: lx + (x - lx) * t,
                  y: ly + (y - ly) * t,
                  color: currentColorValue,
                  size: 4 + Math.random() * 8,
                  opacity: 0.8 + Math.random() * 0.2,
                  createdAt: now,
                });
              }

              setParticles((prev) => [...prev, ...interpolated].slice(-4000));
              lastDrawPos.current = { x, y };
            } else {
              lastDrawPos.current = null;
            }
          }
        } else {
          setCurrentHandPos(null);
          setIsDrawing(false);
          setDetectedFingers(0);
          setPendingGesture(null);
          setGestureProgress(0);
          lastGestureRef.current = 0;
          smoothedPos.current = null;
          lastDrawPos.current = null;
          if (gestureTimerRef.current) clearTimeout(gestureTimerRef.current);
        }

        // Erasing hand (Right)
        if (rightHand) {
          const landmarks = rightHand.landmarks;
          const rightFingerCount = countFingers(landmarks);
          const canvas = canvasRef.current;
          
          if (canvas) {
            const indexTip = landmarks[8];
            const rawEx = (1 - indexTip.x) * canvas.width;
            const rawEy = indexTip.y * canvas.height;

            if (!smoothedErasePos.current) {
              smoothedErasePos.current = { x: rawEx, y: rawEy };
            } else {
              smoothedErasePos.current.x += (rawEx - smoothedErasePos.current.x) * 0.4;
              smoothedErasePos.current.y += (rawEy - smoothedErasePos.current.y) * 0.4;
            }

            const ex = smoothedErasePos.current.x;
            const ey = smoothedErasePos.current.y;
            setCurrentErasePos({ x: ex, y: ey });

            if (rightFingerCount >= 4) {
              setParticles((prev) => prev.filter(p => {
                const dist = Math.sqrt(Math.pow(p.x - ex, 2) + Math.pow(p.y - ey, 2));
                return dist > 35; // Slightly larger eraser radius for better feel
              }));
            }
          }
        } else {
          setCurrentErasePos(null);
          smoothedErasePos.current = null;
        }
      } else {
        setCurrentHandPos(null);
        setCurrentErasePos(null);
        smoothedPos.current = null;
        smoothedErasePos.current = null;
        lastDrawPos.current = null;
        setIsDrawing(false);
        setDetectedFingers(0);
        setPendingGesture(null);
        setGestureProgress(0);
        lastGestureRef.current = 0;
        if (gestureTimerRef.current) clearTimeout(gestureTimerRef.current);
      }
    });

    const camera = new Camera(videoRef.current, {
      onFrame: async () => {
        if (active && videoRef.current) {
          try {
            await hands.send({ image: videoRef.current });
          } catch (e) {
            console.error("Hands send error:", e);
          }
        }
      },
      width: 1280,
      height: 720,
    });

    camera.start().then(() => {
      if (active) setCameraActive(true);
    });

    return () => {
      active = false;
      camera.stop();
      hands.close();
      if (gestureTimerRef.current) clearTimeout(gestureTimerRef.current);
    };
  }, []);

  // Handle Resize
  useEffect(() => {
    const handleResize = () => {
      if (canvasRef.current) {
        canvasRef.current.width = window.innerWidth;
        canvasRef.current.height = window.innerHeight;
      }
    };
    window.addEventListener('resize', handleResize);
    handleResize();
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Particle Cleanup Logic
  useEffect(() => {
    const interval = setInterval(() => {
      const now = Date.now();
      setParticles((prev) => prev.filter(p => now - p.createdAt < PARTICLE_LIFETIME));
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  return (
    <div className="relative w-full h-screen bg-[#050505] overflow-hidden font-sans text-white">
      {/* 2D Canvas */}
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full"
      />

      {/* Camera Feed Overlay */}
      <div className="absolute top-4 right-4 w-48 h-36 rounded-xl border border-white/10 bg-black/40 backdrop-blur-md overflow-hidden shadow-2xl z-20 group">
        <video
          ref={videoRef}
          className="w-full h-full object-cover scale-x-[-1]"
          autoPlay
          playsInline
          muted
        />
        {!cameraActive && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/60">
            <CameraIcon className="w-6 h-6 text-white/50 animate-pulse" />
          </div>
        )}
        
        <div className="absolute bottom-2 left-2 px-2 py-0.5 rounded bg-black/60 text-[10px] font-medium uppercase tracking-wider opacity-0 group-hover:opacity-100 transition-opacity">
          Live Feed
        </div>
      </div>

      {/* UI Controls */}
      <div className="absolute bottom-8 left-1/2 -translate-x-1/2 flex flex-col items-center gap-6 z-30">
        <div className="flex items-center gap-4 p-2 rounded-full bg-black/40 border border-white/10 backdrop-blur-xl shadow-2xl">
          <div className="flex items-center gap-3 px-4">
            {COLORS.map((color, index) => (
              <div key={color} className="relative">
                <button
                  onClick={() => setCurrentColor(color)}
                  className={cn(
                    "w-12 h-12 rounded-full transition-all duration-300 hover:scale-110 active:scale-95 border-2 flex items-center justify-center text-sm font-bold",
                    (currentColor === color) ? "border-white scale-110 shadow-[0_0_15px_rgba(255,255,255,0.5)]" : "border-transparent"
                  )}
                  style={{ backgroundColor: color, color: index === 2 ? '#000' : '#fff' }}
                >
                  {index + 1}
                </button>
                {pendingGesture === index + 1 && (
                  <svg className="absolute -inset-1 w-14 h-14 -rotate-90 pointer-events-none">
                    <circle
                      cx="28"
                      cy="28"
                      r="26"
                      fill="none"
                      stroke="white"
                      strokeWidth="2"
                      strokeDasharray={163.36}
                      strokeDashoffset={163.36 * (1 - gestureProgress)}
                      className="transition-all duration-100"
                    />
                  </svg>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-col items-center gap-1 pointer-events-none opacity-40">
           <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest">
              <Hand className="w-3 h-3" />
              <span>Right Palm: Paint</span>
           </div>
           <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest">
              <Eraser className="w-3 h-3" />
              <span>Left Palm: Erase</span>
           </div>
           <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest">
              <Sparkles className="w-3 h-3" />
              <span>Right 1-3 fingers: Color</span>
           </div>
        </div>
      </div>

      {/* Decorative Background Glow */}
      <div className="absolute -bottom-1/4 -left-1/4 w-1/2 h-1/2 bg-cyan-500/5 blur-[120px] pointer-events-none" />
      <div className="absolute -top-1/4 -right-1/4 w-1/2 h-1/2 bg-magenta-500/5 blur-[120px] pointer-events-none" />
    </div>
  );
}
