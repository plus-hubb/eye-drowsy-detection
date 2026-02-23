"use client";

import { useEffect, useRef, useState } from "react";

export default function Home() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState("Idle");
  const [threshold, setThreshold] = useState(0.2); // EAR threshold
  const [durationSec, setDurationSec] = useState(2); // seconds below threshold to alert
  const [audioEnabled, setAudioEnabled] = useState(true);

  useEffect(() => {
    let faceMesh: any = null;
    let camera: any = null;
    let closedStart: number | null = null;
    let rafId: number | null = null;
    let audioCtx: AudioContext | null = null;

    // Eye landmark indices from MediaPipe Face Mesh
    const RIGHT = { p1: 33, p2: 160, p3: 158, p4: 133, p5: 153, p6: 144 };
    const LEFT = { p1: 362, p2: 385, p3: 387, p4: 263, p5: 373, p6: 380 };

    function dist(a: any, b: any) {
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      return Math.hypot(dx, dy);
    }

    function computeEAR(landmarks: any[], eyeIndices: any) {
      const p1 = landmarks[eyeIndices.p1];
      const p2 = landmarks[eyeIndices.p2];
      const p3 = landmarks[eyeIndices.p3];
      const p4 = landmarks[eyeIndices.p4];
      const p5 = landmarks[eyeIndices.p5];
      const p6 = landmarks[eyeIndices.p6];
      const A = dist(p2, p6);
      const B = dist(p3, p5);
      const C = dist(p1, p4);
      if (C === 0) return 0;
      return (A + B) / (2.0 * C);
    }

    async function setup() {
      if (!videoRef.current) return;

      // load MediaPipe UMD scripts by adding script tags so globals are available
      function loadScript(url: string) {
        return new Promise<void>((resolve, reject) => {
          // avoid loading twice
          if (document.querySelector(`script[src="${url}"]`)) return resolve();
          const s = document.createElement("script");
          s.src = url;
          s.async = true;
          s.onload = () => resolve();
          s.onerror = () => reject(new Error(`Failed to load ${url}`));
          document.head.appendChild(s);
        });
      }

      await loadScript("https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh/face_mesh.js");
      await loadScript("https://cdn.jsdelivr.net/npm/@mediapipe/camera_utils/camera_utils.js");

      const FaceMeshCtor = (window as any).FaceMesh || (window as any).faceMesh || (window as any).mpFaceMesh;
      const CameraCtor = (window as any).Camera || (window as any).cameraUtils || (window as any).CameraUtils;

      if (!FaceMeshCtor) throw new Error("FaceMesh not available on window after loading script");

      faceMesh = new FaceMeshCtor({ locateFile: (file: string) => `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh/${file}` });

      faceMesh.setOptions({
        maxNumFaces: 1,
        refineLandmarks: true,
        minDetectionConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });

      faceMesh.onResults((results: any) => {
        const canvas = canvasRef.current;
        const video = videoRef.current;
        if (!canvas || !video) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;

        // draw the video frame
        ctx.save();
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        if (results.multiFaceLandmarks && results.multiFaceLandmarks.length > 0) {
          const landmarks = results.multiFaceLandmarks[0];
          // compute EAR for both eyes
          const earR = computeEAR(landmarks, RIGHT);
          const earL = computeEAR(landmarks, LEFT);
          const earAvg = (earR + earL) / 2;

          // status updates
          if (earAvg < threshold) {
            if (closedStart === null) closedStart = performance.now();
            const elapsed = (performance.now() - closedStart) / 1000;
            setStatus(`Drowsy (${elapsed.toFixed(1)}s)`);
            if (elapsed >= durationSec) {
              setStatus("Sleeping — ALERT");
              if (audioEnabled) playBeep();
            }
          } else {
            closedStart = null;
            setStatus("Active");
          }

          // optionally draw simple eye markers
          ctx.fillStyle = "rgba(0,255,0,0.6)";
          [RIGHT, LEFT].forEach((eye) => {
            const p = landmarks[eye.p1];
            ctx.beginPath();
            ctx.arc(p.x * canvas.width, p.y * canvas.height, 4, 0, Math.PI * 2);
            ctx.fill();
          });
        } else {
          setStatus("No face detected");
        }
        ctx.restore();
      });

      // start camera using Camera util, but fall back to getUserMedia if it fails
      try {
        camera = new CameraCtor(videoRef.current, {
          onFrame: async () => {
            if (!videoRef.current) return;
            await faceMesh.send({ image: videoRef.current });
          },
          facingMode: "user",
        });
        if (camera.start) {
          await camera.start();
        }
      } catch (err) {
        console.warn("Camera util failed, falling back to getUserMedia:", err);
        setStatus("Camera unavailable — trying fallback");
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false });
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            try {
              await videoRef.current.play();
            } catch (playErr) {
              console.warn("video play() failed:", playErr);
            }

            // manual frame loop to feed frames into faceMesh
            const sendLoop = async () => {
              if (videoRef.current && faceMesh) {
                try {
                  await faceMesh.send({ image: videoRef.current });
                } catch (sendErr) {
                  // ignore per-frame errors
                }
              }
              rafId = requestAnimationFrame(sendLoop);
            };
            rafId = requestAnimationFrame(sendLoop);
          }
        } catch (gmErr: any) {
          console.error("getUserMedia fallback failed:", gmErr);
          setStatus(`Failed to acquire camera: ${gmErr.name || gmErr.message}`);
        }
      }
    }

    function playBeep() {
      try {
        if (!audioCtx) audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.type = "sine";
        o.frequency.value = 780;
        g.gain.value = 1;
        o.connect(g);
        g.connect(audioCtx.destination);
        o.start();
        setTimeout(() => o.stop(), 200);
      } catch (e) {
        // ignore
      }
    }

    setup().catch((err) => console.error(err));

    return () => {
      if (camera && camera.stop) camera.stop();
      if (faceMesh && faceMesh.close) faceMesh.close();
      if (rafId) cancelAnimationFrame(rafId);
      if (audioCtx) audioCtx.close();
    };
  }, [threshold, durationSec, audioEnabled]);

  return (
    <div className="min-h-screen flex items-start justify-center p-8 bg-zinc-50 dark:bg-black">
      <div className="w-full max-w-4xl bg-white rounded-md p-6 shadow">
        <h2 className="text-2xl font-semibold mb-4">Eye Drowsiness Detector</h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="relative">
            <video ref={videoRef} className="w-full rounded-md" playsInline muted />
            <canvas ref={canvasRef} className="absolute left-0 top-0 w-full h-full pointer-events-none rounded-md" />
          </div>

          <div className="flex flex-col gap-4">
            <div>
              <div className="text-sm text-zinc-500">Status</div>
              <div className="text-xl font-medium">{status}</div>
            </div>

            <div>
              <label className="text-sm text-zinc-500">EAR Threshold: {threshold.toFixed(2)}</label>
              <input type="range" min="0.08" max="0.4" step="0.01" value={threshold}
                onChange={(e) => setThreshold(parseFloat(e.target.value))} />
            </div>

            <div>
              <label className="text-sm text-zinc-500">Sensitivity (seconds): {durationSec}s</label>
              <input type="range" min="0.5" max="5" step="0.5" value={durationSec}
                onChange={(e) => setDurationSec(parseFloat(e.target.value))} />
            </div>

            <div className="flex items-center gap-3">
              <label className="text-sm text-zinc-500">Audio Alert</label>
              <input type="checkbox" checked={audioEnabled} onChange={(e) => setAudioEnabled(e.target.checked)} />
            </div>

            <div className="text-xs text-zinc-500">Notes: EAR threshold and sensitivity may need adjustment per user. Allow camera access when prompted.</div>
          </div>
        </div>
      </div>
    </div>
  );
}
