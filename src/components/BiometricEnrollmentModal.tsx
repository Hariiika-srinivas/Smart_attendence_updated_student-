import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Eye,
  Loader2,
  MoveLeft,
  MoveRight,
  RefreshCw,
  ScanFace,
  ShieldCheck,
  X,
} from 'lucide-react';
import { encryptFaceTemplateApi } from '../services/apiClient';
import {
  analyzeVideoFrame,
  averageAndNormalizeEmbeddings,
  drawFaceLandmarksOverlay,
  extractBiometricEmbedding,
  getFaceLandmarker,
  reloadFaceLandmarker,
} from '../services/faceVision';
import { saveEncryptedFaceEmbedding } from '../services/firestoreService';
import type { LivenessChallengeType, StudentRecord } from '../types/attendance';

interface Props {
  student: StudentRecord;
  uid: string;
  onEnrolled: () => Promise<void> | void;
  onClose: () => void;
}

const TARGET_FRONTAL_SAMPLES = 5;

const CHALLENGE_META: Record<
  LivenessChallengeType,
  { shortLabel: string; prompt: string }
> = {
  BLINK_EYES: {
    shortLabel: 'Blink Eyes',
    prompt: 'Blink both eyes naturally once',
  },
  LOOK_STRAIGHT: {
    shortLabel: 'Look at Camera',
    prompt: 'Look straight at the camera and hold steady',
  },
  TURN_LEFT: {
    shortLabel: 'Turn Left',
    prompt: 'Slowly turn your head slightly LEFT',
  },
  TURN_RIGHT: {
    shortLabel: 'Turn Right',
    prompt: 'Slowly turn your head slightly RIGHT',
  },
};

function createShuffledChallenges(): LivenessChallengeType[] {
  const seq: LivenessChallengeType[] = [
    'BLINK_EYES',
    'LOOK_STRAIGHT',
    'TURN_LEFT',
    'TURN_RIGHT',
  ];
  for (let i = seq.length - 1; i > 0; i--) {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    const j = arr[0] % (i + 1);
    [seq[i], seq[j]] = [seq[j], seq[i]];
  }
  return seq;
}

function ChallengeIcon({ type }: { type: LivenessChallengeType }) {
  if (type === 'BLINK_EYES') return <Eye className="w-3.5 h-3.5 shrink-0" />;
  if (type === 'TURN_LEFT') return <MoveLeft className="w-3.5 h-3.5 shrink-0" />;
  if (type === 'TURN_RIGHT') return <MoveRight className="w-3.5 h-3.5 shrink-0" />;
  return <ScanFace className="w-3.5 h-3.5 shrink-0" />;
}

interface BufferedSample {
  score: number;
  embedding: number[];
}

export function BiometricEnrollmentModal({ student, uid, onEnrolled, onClose }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const workCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [consentAccepted, setConsentAccepted] = useState(false);
  const [started, setStarted] = useState(false);
  const [initializing, setInitializing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [challengeSeq, setChallengeSeq] = useState<LivenessChallengeType[]>(() =>
    createShuffledChallenges(),
  );
  const [challengeIdx, setChallengeIdx] = useState(0);
  const [frontalCount, setFrontalCount] = useState(0);
  const [guidance, setGuidance] = useState('Accept consent and start camera to register your live face.');
  const [lightingOk, setLightingOk] = useState(true);
  const [aligned, setAligned] = useState(false);
  const [multiFaceWarning, setMultiFaceWarning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retrySeed, setRetrySeed] = useState(0);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!started || done) return;
    let stream: MediaStream | null = null;
    let rafId = 0;
    let cancelled = false;

    const seq = createShuffledChallenges();
    setChallengeSeq(seq);
    setChallengeIdx(0);
    setFrontalCount(0);
    setMultiFaceWarning(false);

    const stopAll = () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
      }
    };

    const run = async () => {
      setInitializing(true);
      setError(null);
      setGuidance('Loading face model and opening front camera...');
      try {
        const landmarker = await getFaceLandmarker();
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Camera API is not supported on this device/browser.');
        }
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: 'user',
            width: { ideal: 640 },
            height: { ideal: 480 },
          },
          audio: false,
        });
        if (cancelled) {
          stopAll();
          return;
        }
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {});
        }
        if (!workCanvasRef.current) {
          workCanvasRef.current = document.createElement('canvas');
        }
        setInitializing(false);

        let currentIdx = 0;
        let smoothYaw = 0;
        let baselineEar = 0.28;
        let blinkSawClosed = false;
        let straightFrames = 0;
        let lastCaptureMs = 0;
        let sawMultipleFaces = false;
        let savingStarted = false;

        const frontalSamples: BufferedSample[] = [];
        const depthSamples: number[] = [];
        const yawHistory: number[] = [];
        const earHistory: number[] = [];

        const finishAndSave = async () => {
          savingStarted = true;
          stopAll();

          if (sawMultipleFaces) {
            setError(
              'Multiple faces were detected during capture. Only one person is allowed during biometric enrollment.',
            );
            return;
          }

          const maxDepth = depthSamples.length > 0 ? Math.max(...depthSamples) : 0;
          const yawRange =
            yawHistory.length > 1 ? Math.max(...yawHistory) - Math.min(...yawHistory) : 0;
          const earRange =
            earHistory.length > 1 ? Math.max(...earHistory) - Math.min(...earHistory) : 0;
          const motionScore = yawRange * 0.6 + earRange;

          if (maxDepth < 0.025 || motionScore < 0.02) {
            setError(
              'Live 3D face movement check failed. Do not use a printed photo or screen—try again in bright front lighting.',
            );
            return;
          }

          if (frontalSamples.length < 3) {
            setError(
              'Not enough clear front-facing samples captured. Retry and hold steady when asked to look at the camera.',
            );
            return;
          }

          setSaving(true);
          setGuidance('Encrypting and saving your live face template...');
          try {
            const topEmbeddings = frontalSamples
              .slice()
              .sort((a, b) => b.score - a.score)
              .slice(0, TARGET_FRONTAL_SAMPLES)
              .map((s) => s.embedding);

            const averaged = averageAndNormalizeEmbeddings(topEmbeddings);
            const encrypted = await encryptFaceTemplateApi({
              embedding: averaged,
              consentAccepted: true,
              sampleCount: topEmbeddings.length,
            });
            await saveEncryptedFaceEmbedding({
              studentId: student.id,
              uid: student.uid || uid,
              encryptedEmbedding: encrypted.encryptedEmbedding,
              iv: encrypted.iv,
              authTag: encrypted.authTag,
              modelVersion: encrypted.modelVersion,
              sampleCount: topEmbeddings.length,
            });
            setDone(true);
            setGuidance('Live face biometric profile enrolled successfully.');
            await onEnrolled();
          } catch (saveErr) {
            setError(saveErr instanceof Error ? saveErr.message : 'Could not save face template.');
          } finally {
            setSaving(false);
          }
        };

        const loop = () => {
          if (cancelled || savingStarted) return;
          const v = videoRef.current;
          const overlay = overlayRef.current;
          const work = workCanvasRef.current;

          if (v && work && v.readyState >= 2 && v.videoWidth > 0) {
            const now = performance.now();
            const res = analyzeVideoFrame(landmarker, v, now, work);
            setAligned(res.alignedInOval);
            setLightingOk(res.lightingStatus === 'GOOD');
            if (overlay) {
              drawFaceLandmarksOverlay(overlay, v, res.landmarks, res.alignedInOval);
            }

            if (res.faceCount > 1) {
              sawMultipleFaces = true;
              setMultiFaceWarning(true);
              setGuidance('Multiple faces detected! Ensure only you are in the camera frame.');
            } else {
              setMultiFaceWarning(false);
            }

            if (res.faceCount === 1 && res.landmarks) {
              smoothYaw = smoothYaw * 0.65 + res.yaw * 0.35;
              if (res.ear > 0.21 && res.blinkScore < 0.25 && Math.abs(smoothYaw) < 0.14) {
                baselineEar = baselineEar * 0.9 + res.ear * 0.1;
              }

              depthSamples.push(res.depthParallaxRatio);
              yawHistory.push(smoothYaw);
              earHistory.push(res.ear);

              // Continuously collect best frontal open-eye samples for high-accuracy matching
              const frontalPose = Math.abs(smoothYaw) <= 0.12 && Math.abs(res.pitch) <= 0.22;
              const openEyes =
                res.ear >= Math.max(0.18, baselineEar * 0.8) && res.blinkScore < 0.3;
              if (
                res.alignedInOval &&
                frontalPose &&
                openEyes &&
                res.qualityScore >= 0.25 &&
                res.lightingStatus === 'GOOD' &&
                now - lastCaptureMs >= 260
              ) {
                const emb = extractBiometricEmbedding(v, res.landmarks, work);
                const poseBonus = 1 - Math.abs(smoothYaw) * 4;
                const score = res.qualityScore * 0.7 + poseBonus * 0.3;
                frontalSamples.push({ score, embedding: emb });
                frontalSamples.sort((a, b) => b.score - a.score);
                if (frontalSamples.length > TARGET_FRONTAL_SAMPLES + 3) {
                  frontalSamples.pop();
                }
                lastCaptureMs = now;
                setFrontalCount(Math.min(TARGET_FRONTAL_SAMPLES, frontalSamples.length));
              }

              if (!res.alignedInOval) {
                setGuidance(res.guidanceMessage);
              } else if (res.lightingStatus !== 'GOOD') {
                setGuidance(res.guidanceMessage);
              } else {
                const activeStep = seq[currentIdx];
                if (activeStep) {
                  setGuidance(CHALLENGE_META[activeStep].prompt);

                  let stepPassed = false;
                  if (activeStep === 'BLINK_EYES') {
                    const closed =
                      res.blinkScore >= 0.42 || res.ear <= Math.max(0.16, baselineEar * 0.72);
                    const reopened =
                      res.blinkScore <= 0.28 && res.ear >= Math.max(0.2, baselineEar * 0.84);
                    if (closed) blinkSawClosed = true;
                    if (blinkSawClosed && reopened) stepPassed = true;
                  } else if (activeStep === 'TURN_LEFT') {
                    if (smoothYaw <= -0.11) stepPassed = true;
                  } else if (activeStep === 'TURN_RIGHT') {
                    if (smoothYaw >= 0.11) stepPassed = true;
                  } else if (activeStep === 'LOOK_STRAIGHT') {
                    if (
                      frontalPose &&
                      res.ear >= 0.18 &&
                      res.qualityScore >= 0.25
                    ) {
                      straightFrames += 1;
                    } else {
                      straightFrames = Math.max(0, straightFrames - 1);
                    }
                    if (straightFrames >= 6 && frontalSamples.length >= 3) {
                      stepPassed = true;
                    }
                  }

                  if (stepPassed) {
                    currentIdx += 1;
                    blinkSawClosed = false;
                    straightFrames = 0;
                    setChallengeIdx(currentIdx);

                    if (currentIdx >= seq.length) {
                      void finishAndSave();
                      return;
                    }
                  }
                } else if (frontalSamples.length >= TARGET_FRONTAL_SAMPLES) {
                  void finishAndSave();
                  return;
                } else {
                  setGuidance('Hold steady looking at the camera to finish capturing...');
                }
              }
            } else if (res.faceCount === 0) {
              setGuidance(res.guidanceMessage);
            }
          }
          rafId = requestAnimationFrame(loop);
        };

        rafId = requestAnimationFrame(loop);
      } catch (err) {
        if (!cancelled) {
          setInitializing(false);
          setError(
            err instanceof Error
              ? err.message
              : 'Could not initialize camera or MediaPipe face enrollment.',
          );
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
      stopAll();
    };
  }, [started, retrySeed, done, student.id, student.uid, uid, onEnrolled]);

  const handleRestartWithNewOrder = () => {
    setError(null);
    setMultiFaceWarning(false);
    setRetrySeed((s) => s + 1);
  };

  const handleRetryCpu = async () => {
    setError(null);
    setInitializing(true);
    try {
      await reloadFaceLandmarker({ forceCpu: true });
      setRetrySeed((s) => s + 1);
    } catch (err) {
      setInitializing(false);
      setError(err instanceof Error ? err.message : 'CPU fallback initialization failed.');
    }
  };

  const totalSteps = challengeSeq.length || 4;
  const overallProgress = Math.min(
    100,
    Math.round(((challengeIdx + (frontalCount / TARGET_FRONTAL_SAMPLES) * 0.25) / (totalSteps + 0.25)) * 100),
  );

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-2xl bg-[#0F192E] border border-slate-800 p-5 sm:p-6 space-y-4 max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-blue-400" />
              {student.enrollmentStatus === 'ENROLLED' ? 'Re-enroll Face Biometric' : 'Enroll Face Biometric'}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {student.fullName} · <span className="font-mono">{student.usn}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close face enrollment"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {!started ? (
          <div className="space-y-4">
            <div className="p-4 rounded-xl bg-[#0B1325] border border-slate-800 text-xs text-slate-300 space-y-2.5 leading-relaxed">
              <p className="font-semibold text-white">Live Anti-Proxy Face Enrollment</p>
              <p>
                To prevent photo spoofing and proxy registration, you will complete 4 randomized live actions in sequence:
              </p>
              <div className="grid grid-cols-2 gap-2 pt-1">
                {(['BLINK_EYES', 'LOOK_STRAIGHT', 'TURN_LEFT', 'TURN_RIGHT'] as LivenessChallengeType[]).map(
                  (type) => (
                    <div
                      key={type}
                      className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#111C33] border border-slate-800 text-[11px] font-medium text-blue-200"
                    >
                      <ChallengeIcon type={type} />
                      <span>{CHALLENGE_META[type].shortLabel}</span>
                    </div>
                  ),
                )}
              </div>
              <p className="text-[11px] text-slate-400 pt-1">
                Only an encrypted 128-dimensional facial geometry template (AES-256-GCM) is saved. No photos or videos are stored.
              </p>
            </div>

            <label className="flex items-start gap-2.5 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={consentAccepted}
                onChange={(e) => setConsentAccepted(e.target.checked)}
                className="mt-0.5 rounded border-slate-600"
              />
              <span>
                I consent to completing live face verification and storing an encrypted facial template solely for VeriCampus classroom attendance.
              </span>
            </label>

            <div className="flex gap-3">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 min-h-[44px] rounded-xl border border-slate-700 text-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!consentAccepted}
                onClick={() => setStarted(true)}
                className="flex-1 min-h-[44px] rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center justify-center gap-2"
              >
                <Camera className="w-4 h-4" />
                Start Live Capture
              </button>
            </div>
          </div>
        ) : done ? (
          <div className="py-6 text-center space-y-4">
            <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto" />
            <div className="space-y-1">
              <p className="text-base font-bold text-white">Live Face Enrollment Complete</p>
              <p className="text-xs text-slate-300">
                All 4 liveness checks passed. Your encrypted biometric template is ready for attendance verification.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-full min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold"
            >
              Done
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="relative rounded-2xl overflow-hidden bg-black border border-slate-700 aspect-[4/3] sm:aspect-video">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover scale-x-[-1]"
              />
              <canvas
                ref={overlayRef}
                className="pointer-events-none absolute inset-0 w-full h-full object-cover scale-x-[-1]"
              />
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div
                  className={`w-44 h-56 sm:w-48 sm:h-60 rounded-full border-2 transition-colors ${
                    multiFaceWarning
                      ? 'border-rose-500'
                      : aligned && lightingOk
                        ? 'border-emerald-400'
                        : 'border-blue-400/80'
                  }`}
                />
              </div>

              {(initializing || saving) && (
                <div className="absolute inset-0 bg-[#070D1A]/80 flex flex-col items-center justify-center gap-2 text-xs text-slate-200">
                  <Loader2 className="w-5 h-5 animate-spin text-blue-400" />
                  <span>{saving ? 'Encrypting & saving template...' : 'Preparing camera...'}</span>
                </div>
              )}
            </div>

            {/* Randomized 4-Step Live Challenge Checklist */}
            <div className="grid grid-cols-2 gap-2">
              {challengeSeq.map((type, idx) => {
                const completed = idx < challengeIdx;
                const active = idx === challengeIdx && !error && !saving;
                return (
                  <div
                    key={type}
                    className={`px-3 py-2 rounded-xl border text-[11px] font-medium flex items-center gap-2 transition-colors ${
                      completed
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                        : active
                          ? 'bg-blue-600/20 border-blue-500/60 text-white'
                          : 'bg-[#0B1325] border-slate-800 text-slate-500'
                    }`}
                  >
                    {completed ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <ChallengeIcon type={type} />
                    )}
                    <span className="truncate">
                      {idx + 1}. {CHALLENGE_META[type].shortLabel}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-blue-200 font-medium">{guidance}</span>
                <span className="font-mono text-slate-400 shrink-0">
                  {Math.min(challengeIdx, totalSteps)}/{totalSteps}
                </span>
              </div>
              <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all duration-300"
                  style={{ width: `${overallProgress}%` }}
                />
              </div>
              <p className="text-[11px] text-slate-400 font-mono">
                Frontal samples captured: {frontalCount}/{TARGET_FRONTAL_SAMPLES}
              </p>
            </div>

            {error && (
              <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/35 text-xs text-rose-200 space-y-2">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <p>{error}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleRestartWithNewOrder}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-[11px] font-medium inline-flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Retry New Challenge
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRetryCpu()}
                    className="px-3 py-1.5 rounded-lg bg-blue-600/20 border border-blue-500/40 text-blue-200 text-[11px] font-medium"
                  >
                    Try CPU Mode
                  </button>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              className="w-full min-h-[40px] rounded-xl border border-slate-700 text-slate-300 text-xs font-medium"
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
