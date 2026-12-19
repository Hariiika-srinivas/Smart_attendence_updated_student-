import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Eye,
  Loader2,
  MapPin,
  MoveLeft,
  MoveRight,
  QrCode,
  RefreshCw,
  ScanFace,
  ShieldCheck,
  X,
} from 'lucide-react';
import { QrScannerPanel } from './QrScannerPanel';
import {
  markAttendanceApi,
  startLivenessApi,
  validateQrApi,
  verifyFaceApi,
  verifyLivenessApi,
  verifyLocationApi,
  type ValidateQrResponse,
  type VerifyLocationResponse,
} from '../services/apiClient';
import {
  analyzeVideoFrame,
  averageAndNormalizeEmbeddings,
  drawFaceLandmarksOverlay,
  extractBiometricEmbedding,
  getFaceLandmarker,
  reloadFaceLandmarker,
} from '../services/faceVision';
import { getStudentFaceEmbedding } from '../services/firestoreService';
import {
  getFreshGpsReading,
  LOCATION_SECURITY_NOTE,
} from '../services/geoService';
import type {
  AttendanceSession,
  LivenessChallengeStepResult,
  LivenessChallengeType,
  StudentRecord,
} from '../types/attendance';

type FlowStep = 'QR' | 'GPS' | 'FACE' | 'MARK' | 'SUCCESS' | 'ERROR';

interface Props {
  student: StudentRecord;
  initialQrToken?: string | null;
  onSuccess: () => Promise<void> | void;
  onRequestReenroll: () => void;
  onClose: () => void;
}

const CHALLENGE_LABELS: Record<LivenessChallengeType, string> = {
  BLINK_EYES: 'Blink both eyes naturally',
  TURN_LEFT: 'Slowly turn your head slightly LEFT',
  TURN_RIGHT: 'Slowly turn your head slightly RIGHT',
  LOOK_STRAIGHT: 'Look straight at the camera and hold steady',
};

const CHALLENGE_SHORT: Record<LivenessChallengeType, string> = {
  BLINK_EYES: 'Blink Eyes',
  TURN_LEFT: 'Turn Left',
  TURN_RIGHT: 'Turn Right',
  LOOK_STRAIGHT: 'Look at Camera',
};

function ChallengeStepIcon({ type }: { type: LivenessChallengeType }) {
  if (type === 'BLINK_EYES') return <Eye className="w-3.5 h-3.5 shrink-0" />;
  if (type === 'TURN_LEFT') return <MoveLeft className="w-3.5 h-3.5 shrink-0" />;
  if (type === 'TURN_RIGHT') return <MoveRight className="w-3.5 h-3.5 shrink-0" />;
  return <ScanFace className="w-3.5 h-3.5 shrink-0" />;
}

interface BufferedEmbedding {
  score: number;
  embedding: number[];
}

export function AttendanceVerificationFlow({
  student,
  initialQrToken = null,
  onSuccess,
  onRequestReenroll,
  onClose,
}: Props) {
  const [step, setStep] = useState<FlowStep>('QR');
  const [busyMessage, setBusyMessage] = useState<string | null>(null);

  const [qrResult, setQrResult] = useState<ValidateQrResponse | null>(null);
  const [gpsResult, setGpsResult] = useState<VerifyLocationResponse | null>(null);
  const [locationToken, setLocationToken] = useState<string | null>(null);
  const [markSummary, setMarkSummary] = useState<{
    message: string;
    date?: string;
    time?: string;
    distanceMeters?: number;
    accuracyMeters?: number;
    subjectId?: string;
  } | null>(null);

  const [errorStage, setErrorStage] = useState<string>('VERIFICATION_FAILED');
  const [errorMessage, setErrorMessage] = useState<string>('');

  // Face liveness UI state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const workCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const initialTokenUsedRef = useRef(false);

  const [faceActive, setFaceActive] = useState(false);
  const [faceLoading, setFaceLoading] = useState(false);
  const [faceRetrySeed, setFaceRetrySeed] = useState(0);
  const [faceGuidance, setFaceGuidance] = useState('Position your face inside the oval guide.');
  const [faceAligned, setFaceAligned] = useState(false);
  const [challengeSeq, setChallengeSeq] = useState<LivenessChallengeType[]>([]);
  const [challengeIdx, setChallengeIdx] = useState(0);

  const fail = useCallback((stage: string, msg: string) => {
    setFaceActive(false);
    setBusyMessage(null);
    setErrorStage(stage);
    setErrorMessage(msg);
    setStep('ERROR');
  }, []);

  const runQrAndGps = useCallback(
    async (rawQrToken: string) => {
      setStep('QR');
      setBusyMessage('Validating attendance QR code with server...');
      setErrorMessage('');
      try {
        const qrRes = await validateQrApi(rawQrToken);
        if (!qrRes.valid || !qrRes.qrProofToken || !qrRes.sessionId) {
          if (qrRes.alreadyMarked) {
            setMarkSummary({
              message: qrRes.error || 'Attendance has already been marked for this session.',
              subjectId: qrRes.subjectId,
            });
            setBusyMessage(null);
            setStep('SUCCESS');
            return;
          }
          fail(
            qrRes.failedStage || 'QR_INVALID',
            qrRes.error || 'Invalid Attendance QR. Please scan the QR displayed by your faculty.',
          );
          return;
        }
        setQrResult(qrRes);

        // Step 2: Fresh GPS Geofence Verification
        setStep('GPS');
        setBusyMessage('Requesting fresh high-accuracy GPS coordinates...');
        const reading = await getFreshGpsReading(15_000);
        setBusyMessage('Checking classroom GPS geofence on server...');
        const locRes = await verifyLocationApi({
          qrProofToken: qrRes.qrProofToken,
          latitude: reading.latitude,
          longitude: reading.longitude,
          accuracy: reading.accuracy,
          timestamp: reading.timestamp,
        });
        setGpsResult(locRes);
        if (!locRes.verified || !locRes.locationToken) {
          fail(
            locRes.failedStage || 'OUTSIDE_GEOFENCE',
            locRes.error || 'You appear to be outside the permitted classroom geofence.',
          );
          return;
        }
        setLocationToken(locRes.locationToken);

        // Step 3: Check face enrollment then start liveness camera
        setBusyMessage(null);
        if (student.enrollmentStatus !== 'ENROLLED') {
          fail(
            'FACE_NOT_ENROLLED',
            'Please enroll your face biometric profile before marking attendance.',
          );
          return;
        }
        setStep('FACE');
        setFaceActive(true);
      } catch (err) {
        fail(
          'LOCATION_OR_QR_FAILED',
          err instanceof Error ? err.message : 'Verification could not be completed.',
        );
      }
    },
    [fail, student.enrollmentStatus],
  );

  // Auto-run if launched via shared ?qr= URL parameter
  useEffect(() => {
    if (initialQrToken && !initialTokenUsedRef.current) {
      initialTokenUsedRef.current = true;
      void runQrAndGps(initialQrToken);
    }
  }, [initialQrToken, runQrAndGps]);

  // Step 3: MediaPipe Liveness & 1:1 Face Match + Step 4: Atomic Attendance Mark
  useEffect(() => {
    if (step !== 'FACE' || !faceActive || !qrResult?.session || !locationToken) return;

    const session: AttendanceSession = qrResult.session;
    let stream: MediaStream | null = null;
    let rafId = 0;
    let cancelled = false;

    const stopAll = () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
      }
    };

    const runFacePipeline = async () => {
      setFaceLoading(true);
      setFaceGuidance('Loading face verification & starting liveness challenge...');
      try {
        const [landmarker, storedTemplate, challenge] = await Promise.all([
          getFaceLandmarker(),
          getStudentFaceEmbedding(student.id),
          startLivenessApi({
            studentId: student.id,
            sessionId: session.id,
            classroomId: session.classroomId,
          }),
        ]);

        if (!storedTemplate || storedTemplate.enrollmentStatus !== 'ENROLLED') {
          fail(
            'FACE_NOT_ENROLLED',
            'No active encrypted face template found. Please enroll your face and try again.',
          );
          return;
        }

        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Camera access is not supported on this browser.');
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

        const seq = challenge.sequence;
        setChallengeSeq(seq);
        setChallengeIdx(0);
        setFaceLoading(false);

        let currentIdx = 0;
        let stepStartedAt = Date.now();
        let maxFacesDetected = 1;
        let smoothYaw = 0;
        let baselineEar = 0.28;
        let blinkSawClosed = false;
        let earMin = 1;
        let earMax = 0;
        let yawPeak = 0;
        let straightFrames = 0;
        const qualitySamples: number[] = [];
        const depthSamples: number[] = [];
        const earHistory: number[] = [];
        const yawHistory: number[] = [];
        const stepResults: LivenessChallengeStepResult[] = [];
        const bestFrontalEmbeddings: BufferedEmbedding[] = [];
        let lastEmbeddingCaptureMs = 0;
        let submitting = false;

        const submitVerification = async (fallbackEmbedding: number[]) => {
          submitting = true;
          stopAll();
          setFaceActive(false);
          setBusyMessage('Verifying liveness & matching your face securely...');
          try {
            const avgQuality =
              qualitySamples.length > 0
                ? qualitySamples.reduce((a, b) => a + b, 0) / qualitySamples.length
                : 0.5;
            const maxDepth = depthSamples.length > 0 ? Math.max(...depthSamples) : 0.05;
            const yawRange =
              yawHistory.length > 1
                ? Math.max(...yawHistory) - Math.min(...yawHistory)
                : 0;
            const earRange =
              earHistory.length > 1
                ? Math.max(...earHistory) - Math.min(...earHistory)
                : 0;
            const temporalMotionScore = Math.max(0.01, Number((yawRange * 0.6 + earRange).toFixed(4)));

            const liveRes = await verifyLivenessApi({
              challengeId: challenge.challengeId,
              challengeToken: challenge.challengeToken || null,
              studentId: student.id,
              sessionId: session.id,
              classroomId: session.classroomId,
              stepResults,
              maxFacesDetected,
              averageQualityScore: Number(avgQuality.toFixed(3)),
              temporalMotionScore,
              depthParallaxScore: Number(maxDepth.toFixed(4)),
            });

            if (!liveRes.verified || !liveRes.livenessToken) {
              fail(
                liveRes.failedStage || 'LIVENESS_FAILED',
                liveRes.error || 'Liveness verification failed. Please try again in good lighting.',
              );
              return;
            }

            // Average top frontal open-eye embeddings captured during the live check
            const liveEmbedding =
              bestFrontalEmbeddings.length > 0
                ? averageAndNormalizeEmbeddings(bestFrontalEmbeddings.map((e) => e.embedding))
                : fallbackEmbedding;

            const faceRes = await verifyFaceApi({
              studentId: student.id,
              session: {
                id: session.id,
                classroomId: session.classroomId,
                sessionDate: session.sessionDate,
                startTime: session.startTime,
                endTime: session.endTime,
                status: session.status,
              },
              livenessToken: liveRes.livenessToken,
              liveEmbedding,
              storedTemplate: {
                encryptedEmbedding: storedTemplate.encryptedEmbedding,
                iv: storedTemplate.iv,
                authTag: storedTemplate.authTag,
                modelVersion: storedTemplate.modelVersion,
              },
            });

            if (!faceRes.verified || !faceRes.verificationReceipt) {
              fail(
                faceRes.failedStage || 'FACE_MISMATCH',
                faceRes.error || 'Face match failed. Ensure clear front lighting and try again.',
              );
              return;
            }

            // Step 4: Atomically mark attendance on server
            setStep('MARK');
            setBusyMessage('Recording your verified attendance...');
            const markRes = await markAttendanceApi(locationToken, faceRes.verificationReceipt);
            if (!markRes.marked) {
              fail(
                markRes.failedStage || 'ATTENDANCE_MARK_FAILED',
                markRes.error || 'Could not record attendance. Please try again.',
              );
              return;
            }

            setBusyMessage(null);
            setMarkSummary({
              message: markRes.message || 'Attendance marked as PRESENT.',
              date: markRes.date,
              time: markRes.time,
              distanceMeters: markRes.distanceMeters ?? gpsResult?.distanceMeters,
              accuracyMeters: markRes.accuracyMeters ?? gpsResult?.accuracyMeters,
              subjectId: markRes.subjectId || session.subjectId,
            });
            setStep('SUCCESS');
            await onSuccess();
          } catch (err) {
            fail(
              'VERIFICATION_ERROR',
              err instanceof Error ? err.message : 'Face verification failed.',
            );
          }
        };

        const loop = () => {
          if (cancelled || submitting) return;
          const v = videoRef.current;
          const overlay = overlayRef.current;
          const work = workCanvasRef.current;
          if (v && work && v.readyState >= 2 && v.videoWidth > 0) {
            const nowMs = performance.now();
            const res = analyzeVideoFrame(landmarker, v, nowMs, work);
            if (res.faceCount > maxFacesDetected) {
              maxFacesDetected = res.faceCount;
            }
            setFaceAligned(res.alignedInOval);
            if (overlay) {
              drawFaceLandmarksOverlay(overlay, v, res.landmarks, res.alignedInOval);
            }

            if (res.faceCount === 1 && res.landmarks) {
              smoothYaw = smoothYaw * 0.65 + res.yaw * 0.35;
              if (res.ear > 0.21 && res.blinkScore < 0.25 && Math.abs(smoothYaw) < 0.14) {
                baselineEar = baselineEar * 0.9 + res.ear * 0.1;
              }

              qualitySamples.push(res.qualityScore);
              depthSamples.push(res.depthParallaxRatio);
              earHistory.push(res.ear);
              yawHistory.push(smoothYaw);
              earMin = Math.min(earMin, res.ear);
              earMax = Math.max(earMax, res.ear);
              if (Math.abs(smoothYaw) > Math.abs(yawPeak)) yawPeak = smoothYaw;

              // Continuously buffer up to 5 best frontal open-eye embeddings
              const frontalPose = Math.abs(smoothYaw) <= 0.12 && Math.abs(res.pitch) <= 0.22;
              const eyesOpen = res.ear >= Math.max(0.18, baselineEar * 0.8) && res.blinkScore < 0.3;
              if (
                res.alignedInOval &&
                frontalPose &&
                eyesOpen &&
                res.qualityScore >= 0.25 &&
                nowMs - lastEmbeddingCaptureMs >= 200
              ) {
                const emb = extractBiometricEmbedding(v, res.landmarks, work);
                const poseBonus = 1 - Math.abs(smoothYaw) * 4;
                const score = res.qualityScore * 0.7 + poseBonus * 0.3;
                bestFrontalEmbeddings.push({ score, embedding: emb });
                bestFrontalEmbeddings.sort((a, b) => b.score - a.score);
                if (bestFrontalEmbeddings.length > 5) bestFrontalEmbeddings.pop();
                lastEmbeddingCaptureMs = nowMs;
              }

              const activeStep = seq[currentIdx];
              let stepDone = false;

              if (activeStep === 'BLINK_EYES') {
                const closed =
                  res.blinkScore >= 0.42 || res.ear <= Math.max(0.16, baselineEar * 0.72);
                const reopened =
                  res.blinkScore <= 0.28 && res.ear >= Math.max(0.2, baselineEar * 0.84);
                if (closed) blinkSawClosed = true;
                if (blinkSawClosed && reopened) stepDone = true;
              } else if (activeStep === 'TURN_LEFT') {
                if (smoothYaw <= -0.11) stepDone = true;
              } else if (activeStep === 'TURN_RIGHT') {
                if (smoothYaw >= 0.11) stepDone = true;
              } else if (activeStep === 'LOOK_STRAIGHT') {
                if (
                  res.alignedInOval &&
                  Math.abs(smoothYaw) <= 0.12 &&
                  res.ear >= 0.18 &&
                  res.qualityScore >= 0.26
                ) {
                  straightFrames += 1;
                } else {
                  straightFrames = Math.max(0, straightFrames - 1);
                }
                if (straightFrames >= 5) stepDone = true;
              }

              if (!res.alignedInOval) {
                setFaceGuidance(res.guidanceMessage);
              } else {
                setFaceGuidance(CHALLENGE_LABELS[activeStep]);
              }

              if (stepDone) {
                stepResults.push({
                  challenge: activeStep,
                  startedAt: stepStartedAt,
                  completedAt: Date.now(),
                  metrics: {
                    earMin: Number(earMin.toFixed(3)),
                    earMax: Number(earMax.toFixed(3)),
                    yawPeak: Number(yawPeak.toFixed(3)),
                    depthParallaxRatio: Number(res.depthParallaxRatio.toFixed(4)),
                    qualityScore: Number(res.qualityScore.toFixed(3)),
                  },
                });
                currentIdx += 1;
                stepStartedAt = Date.now();
                blinkSawClosed = false;
                straightFrames = 0;
                earMin = 1;
                earMax = 0;
                yawPeak = 0;

                if (currentIdx >= seq.length) {
                  const fallbackEmb = extractBiometricEmbedding(v, res.landmarks, work);
                  void submitVerification(fallbackEmb);
                  return;
                }
                setChallengeIdx(currentIdx);
              }
            } else {
              setFaceGuidance(res.guidanceMessage);
            }
          }
          rafId = requestAnimationFrame(loop);
        };

        rafId = requestAnimationFrame(loop);
      } catch (err) {
        if (!cancelled) {
          setFaceLoading(false);
          fail(
            'CAMERA_OR_MEDIAPIPE_ERROR',
            err instanceof Error
              ? err.message
              : 'Could not initialize face verification camera.',
          );
        }
      }
    };

    void runFacePipeline();
    return () => {
      cancelled = true;
      stopAll();
    };
  }, [step, faceActive, faceRetrySeed, qrResult, locationToken, gpsResult, student.id, fail, onSuccess]);

  const handleResetToScan = () => {
    setQrResult(null);
    setGpsResult(null);
    setLocationToken(null);
    setMarkSummary(null);
    setErrorMessage('');
    setBusyMessage(null);
    setFaceActive(false);
    setStep('QR');
  };

  const handleRetryFaceCpu = async () => {
    setErrorMessage('');
    setFaceLoading(true);
    try {
      await reloadFaceLandmarker({ forceCpu: true });
      setStep('FACE');
      setFaceActive(true);
      setFaceRetrySeed((s) => s + 1);
    } catch (err) {
      fail('MEDIAPIPE_CPU_FAILED', err instanceof Error ? err.message : 'CPU mode failed.');
    }
  };

  const stepOrder: Array<{ id: FlowStep; label: string }> = [
    { id: 'QR', label: '1. QR' },
    { id: 'GPS', label: '2. GPS' },
    { id: 'FACE', label: '3. Face' },
    { id: 'MARK', label: '4. Mark' },
  ];

  const activeOrderIdx =
    step === 'QR'
      ? 0
      : step === 'GPS'
        ? 1
        : step === 'FACE'
          ? 2
          : step === 'MARK' || step === 'SUCCESS'
            ? 3
            : -1;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-2xl bg-[#0F192E] border border-slate-800 p-5 sm:p-6 space-y-4 max-h-[94vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-white">Mark Attendance</h2>
            <p className="text-xs text-slate-400 font-mono mt-0.5">
              {qrResult?.subjectId || `${student.usn} · ${student.fullName}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close attendance verification"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Stepper */}
        <div className="grid grid-cols-4 gap-2 text-[11px] font-medium">
          {stepOrder.map((s, idx) => {
            const done = step === 'SUCCESS' || (activeOrderIdx > idx && step !== 'ERROR');
            const current = activeOrderIdx === idx && step !== 'SUCCESS' && step !== 'ERROR';
            return (
              <div
                key={s.id}
                className={`py-2 px-1 rounded-xl border text-center transition-colors ${
                  done
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : current
                      ? 'bg-blue-600/20 border-blue-500/50 text-blue-200'
                      : 'bg-[#0B1325] border-slate-800 text-slate-500'
                }`}
              >
                {s.label}
              </div>
            );
          })}
        </div>

        {step === 'QR' && !busyMessage && (
          <QrScannerPanel
            active={step === 'QR' && !busyMessage}
            onDetected={(val) => void runQrAndGps(val)}
            onCancel={onClose}
          />
        )}

        {(busyMessage || step === 'GPS' || step === 'MARK') && step !== 'ERROR' && step !== 'SUCCESS' && (
          <div className="py-10 px-4 rounded-2xl bg-[#0B1325] border border-slate-800 flex flex-col items-center justify-center gap-3 text-center">
            {step === 'GPS' ? (
              <MapPin className="w-8 h-8 text-blue-400 animate-pulse" />
            ) : step === 'MARK' ? (
              <ShieldCheck className="w-8 h-8 text-emerald-400 animate-pulse" />
            ) : (
              <Loader2 className="w-8 h-8 text-blue-400 animate-spin" />
            )}
            <p className="text-sm font-medium text-white">
              {busyMessage || 'Verifying...'}
            </p>
            {step === 'GPS' && qrResult?.classroomName && (
              <p className="text-xs text-slate-400">
                Classroom: {qrResult.classroomName}
                {qrResult.allowedRadiusMeters ? ` · Allowed radius ${qrResult.allowedRadiusMeters}m` : ''}
              </p>
            )}
          </div>
        )}

        {step === 'FACE' && !busyMessage && (
          <div className="space-y-4">
            {gpsResult && (
              <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-200 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <MapPin className="w-3.5 h-3.5" />
                  GPS Geofence Verified
                </span>
                <span className="font-mono">
                  {typeof gpsResult.distanceMeters === 'number'
                    ? `${gpsResult.distanceMeters.toFixed(1)}m`
                    : 'OK'}
                  {typeof gpsResult.allowedRadiusMeters === 'number'
                    ? ` / ${gpsResult.allowedRadiusMeters}m`
                    : ''}
                  {typeof gpsResult.accuracyMeters === 'number'
                    ? ` (±${Math.round(gpsResult.accuracyMeters)}m)`
                    : ''}
                </span>
              </div>
            )}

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
                    faceAligned ? 'border-emerald-400' : 'border-blue-400/80'
                  }`}
                />
              </div>

              {faceLoading && (
                <div className="absolute inset-0 bg-[#070D1A]/85 flex flex-col items-center justify-center gap-2 text-xs text-slate-200">
                  <Loader2 className="w-5 h-5 animate-spin text-blue-400" />
                  <span>Preparing face verification...</span>
                </div>
              )}
            </div>

            {challengeSeq.length > 0 && (
              <div className="grid grid-cols-2 gap-2">
                {challengeSeq.map((type, idx) => {
                  const completed = idx < challengeIdx;
                  const active = idx === challengeIdx;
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
                        <ChallengeStepIcon type={type} />
                      )}
                      <span className="truncate">
                        {idx + 1}. {CHALLENGE_SHORT[type]}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="p-3.5 rounded-xl bg-[#0B1325] border border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 text-blue-300 font-semibold">
                  <ScanFace className="w-4 h-4" />
                  {faceGuidance}
                </span>
                {challengeSeq.length > 0 && (
                  <span className="font-mono text-slate-400 shrink-0">
                    {Math.min(challengeIdx + 1, challengeSeq.length)}/{challengeSeq.length}
                  </span>
                )}
              </div>
              {challengeSeq.length > 0 && (
                <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-blue-500 transition-all duration-300"
                    style={{ width: `${(challengeIdx / challengeSeq.length) * 100}%` }}
                  />
                </div>
              )}
            </div>
          </div>
        )}

        {step === 'SUCCESS' && (
          <div className="py-6 px-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/35 text-center space-y-4">
            <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto" />
            <div className="space-y-1">
              <h3 className="text-lg font-bold text-white">Attendance Marked</h3>
              <p className="text-xs text-emerald-100 leading-relaxed">
                {markSummary?.message || 'Your attendance has been recorded as PRESENT.'}
              </p>
              {(markSummary?.date || markSummary?.time || typeof markSummary?.distanceMeters === 'number') && (
                <p className="text-[11px] font-mono text-emerald-200/80 pt-1">
                  {markSummary.date ? `${markSummary.date} ` : ''}
                  {markSummary.time ? `${markSummary.time} IST` : ''}
                  {typeof markSummary.distanceMeters === 'number'
                    ? ` · Distance ${markSummary.distanceMeters.toFixed(1)}m`
                    : ''}
                  {typeof markSummary.accuracyMeters === 'number'
                    ? ` (±${Math.round(markSummary.accuracyMeters)}m)`
                    : ''}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-full min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold"
            >
              Done
            </button>
          </div>
        )}

        {step === 'ERROR' && (
          <div className="space-y-4">
            <div className="p-5 rounded-2xl bg-rose-500/10 border border-rose-500/35 text-center space-y-2.5">
              <ShieldCheck className="w-10 h-10 text-rose-400 mx-auto" />
              <h3 className="text-base font-bold text-white">Attendance Not Marked</h3>
              <p className="text-[11px] font-mono text-rose-300">Stage: {errorStage}</p>
              <p className="text-xs text-rose-100 leading-relaxed">{errorMessage}</p>
              {gpsResult && typeof gpsResult.distanceMeters === 'number' && (
                <p className="text-[11px] font-mono text-rose-200/80 pt-1">
                  Measured distance: {gpsResult.distanceMeters.toFixed(1)}m
                  {typeof gpsResult.allowedRadiusMeters === 'number'
                    ? ` · Allowed: ${gpsResult.allowedRadiusMeters}m`
                    : ''}
                  {typeof gpsResult.accuracyMeters === 'number'
                    ? ` · Accuracy: ±${Math.round(gpsResult.accuracyMeters)}m`
                    : ''}
                </p>
              )}
            </div>

            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 min-h-[44px] rounded-xl border border-slate-700 hover:bg-slate-800 text-slate-200 text-xs font-medium"
              >
                Close
              </button>

              {(errorStage === 'FACE_MISMATCH' || errorStage === 'FACE_NOT_ENROLLED') && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onRequestReenroll();
                  }}
                  className="flex-1 min-h-[44px] rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  <Camera className="w-3.5 h-3.5" />
                  {errorStage === 'FACE_NOT_ENROLLED' ? 'Enroll Face' : 'Re-enroll Face'}
                </button>
              )}

              {errorStage === 'CAMERA_OR_MEDIAPIPE_ERROR' && (
                <button
                  type="button"
                  onClick={() => void handleRetryFaceCpu()}
                  className="flex-1 min-h-[44px] rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Try CPU Mode
                </button>
              )}

              <button
                type="button"
                onClick={handleResetToScan}
                className="flex-1 min-h-[44px] rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <QrCode className="w-3.5 h-3.5" />
                Scan Again
              </button>
            </div>
          </div>
        )}

        <div className="pt-2 border-t border-slate-800/80 flex items-start gap-2 text-[10px] text-slate-400 leading-relaxed">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
          <span>{LOCATION_SECURITY_NOTE}</span>
        </div>
      </div>
    </div>
  );
}
