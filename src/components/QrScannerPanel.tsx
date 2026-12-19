import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, Loader2, QrCode, RefreshCw } from 'lucide-react';

interface Props {
  active: boolean;
  onDetected: (rawValue: string) => void;
  onCancel?: () => void;
}

export function QrScannerPanel({ active, onDetected, onCancel }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const detectedRef = useRef(false);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [starting, setStarting] = useState(true);
  const [retrySeed, setRetrySeed] = useState(0);
  const [manualValue, setManualValue] = useState('');

  useEffect(() => {
    if (!active) return;
    detectedRef.current = false;
    let stream: MediaStream | null = null;
    let rafId = 0;
    let cancelled = false;

    const stopStream = () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
      }
    };

    const startCamera = async () => {
      setStarting(true);
      setCameraError(null);

      if (!navigator.mediaDevices?.getUserMedia) {
        setStarting(false);
        setCameraError('Camera access is not supported in this browser. Paste the QR link or token below.');
        return;
      }

      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }

        if (cancelled) {
          stopStream();
          return;
        }

        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {});
        }
        setStarting(false);

        const scanLoop = () => {
          if (cancelled || detectedRef.current) return;
          const v = videoRef.current;
          const c = canvasRef.current;
          if (v && c && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
            const targetW = Math.min(640, v.videoWidth);
            const scale = targetW / v.videoWidth;
            const targetH = Math.round(v.videoHeight * scale);
            c.width = targetW;
            c.height = targetH;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(v, 0, 0, targetW, targetH);
              const imgData = ctx.getImageData(0, 0, targetW, targetH);
              const decoded = jsQR(imgData.data, targetW, targetH, {
                inversionAttempts: 'dontInvert',
              });
              if (decoded?.data && decoded.data.trim().length >= 8) {
                detectedRef.current = true;
                stopStream();
                onDetected(decoded.data.trim());
                return;
              }
            }
          }
          rafId = requestAnimationFrame(scanLoop);
        };

        rafId = requestAnimationFrame(scanLoop);
      } catch (err) {
        if (!cancelled) {
          setStarting(false);
          const msg =
            err instanceof Error && err.name === 'NotAllowedError'
              ? 'Camera permission denied. Allow camera access in your browser settings or paste the QR link below.'
              : 'Unable to open camera for QR scanning. You can paste the QR link or token below.';
          setCameraError(msg);
        }
      }
    };

    void startCamera();
    return () => {
      cancelled = true;
      stopStream();
    };
  }, [active, retrySeed, onDetected]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = manualValue.trim();
    if (cleaned.length < 8) return;
    detectedRef.current = true;
    onDetected(cleaned);
  };

  return (
    <div className="space-y-4">
      <div className="relative rounded-2xl overflow-hidden bg-black border border-slate-700 aspect-[4/3] sm:aspect-video flex items-center justify-center">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="w-full h-full object-cover"
        />
        <canvas ref={canvasRef} className="hidden" />

        {!cameraError && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="w-52 h-52 sm:w-60 sm:h-60 rounded-2xl border-2 border-blue-400/90 shadow-[0_0_0_9999px_rgba(7,13,26,0.45)]" />
          </div>
        )}

        {starting && !cameraError && (
          <div className="absolute inset-0 bg-[#070D1A]/80 flex flex-col items-center justify-center gap-2 text-xs text-slate-300">
            <Loader2 className="w-5 h-5 animate-spin text-blue-400" />
            <span>Starting camera scanner...</span>
          </div>
        )}

        {cameraError && (
          <div className="absolute inset-0 bg-[#0B1325]/95 p-5 flex flex-col items-center justify-center gap-3 text-center">
            <Camera className="w-8 h-8 text-amber-400" />
            <p className="text-xs text-slate-200 max-w-sm leading-relaxed">{cameraError}</p>
            <button
              type="button"
              onClick={() => setRetrySeed((s) => s + 1)}
              className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Camera
            </button>
          </div>
        )}
      </div>

      <p className="text-xs text-slate-400 text-center">
        Point your camera at the rotating QR code displayed by your faculty.
      </p>

      <form onSubmit={handleManualSubmit} className="pt-3 border-t border-slate-800 space-y-2">
        <label className="block text-[11px] font-medium text-slate-400">
          Or paste shared QR link / token
        </label>
        <div className="flex gap-2">
          <input
            type="text"
            value={manualValue}
            onChange={(e) => setManualValue(e.target.value)}
            placeholder="Paste QR URL or session token..."
            className="flex-1 min-h-[40px] px-3 rounded-xl bg-[#0B1325] border border-slate-700 text-xs text-white font-mono"
          />
          <button
            type="submit"
            disabled={manualValue.trim().length < 8}
            className="px-3.5 min-h-[40px] rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
          >
            <QrCode className="w-3.5 h-3.5" />
            Verify
          </button>
        </div>
      </form>

      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          className="w-full min-h-[40px] rounded-xl border border-slate-700 hover:bg-slate-800 text-slate-300 text-xs font-medium"
        >
          Cancel
        </button>
      )}
    </div>
  );
}
