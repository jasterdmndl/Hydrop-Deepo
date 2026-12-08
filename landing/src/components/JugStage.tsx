import { useEffect, useRef, useState } from 'react';
import { WATER_STYLE, type JugShape } from '../config/station';
import { createJugScene, type JugSceneController } from '../scene/JugScene';

interface JugStageProps {
  shape: JugShape;
  scrollProgress: number;
  liters: number;
}

function FallbackStudioJug({
  shape,
  liters,
}: {
  shape: JugShape;
  liters: number;
}) {
  const fillPct = Math.max(8, Math.round((liters / 25) * 86) + 8);
  const clipTop = 100 - fillPct;

  return (
    <div className="jug-fallback" aria-label={`${shape} 25 L jug filled to ${liters} liters`}>
      <svg
        viewBox="0 0 220 280"
        className="jug-fallback-svg"
        role="img"
        aria-label={`Hydrop Deepo 25 L ${shape} container`}
      >
        <defs>
          <clipPath id="jug-cavity-clip">
            {shape === 'round' ? (
              <rect x="44" y="68" width="132" height="178" rx="22" />
            ) : (
              <rect x="58" y="64" width="104" height="184" rx="18" />
            )}
          </clipPath>
        </defs>
        <ellipse cx="110" cy="258" rx="64" ry="10" fill="rgba(15, 42, 74, 0.14)" />
        <rect x="92" y="28" width="36" height="18" rx="5" fill="#1D4ED8" />
        {shape === 'round' ? (
          <path
            d="M84 46 H136 L146 66 C168 72 178 86 178 106 V228 C178 242 168 250 152 250 H68 C52 250 42 242 42 228 V106 C42 86 52 72 74 66 Z"
            fill="rgba(37, 99, 235, 0.25)"
            stroke="#1D4ED8"
            strokeOpacity="0.45"
            strokeWidth="2.5"
          />
        ) : (
          <rect
            x="56"
            y="52"
            width="108"
            height="198"
            rx="20"
            fill="rgba(37, 99, 235, 0.35)"
            stroke="#1D4ED8"
            strokeOpacity="0.55"
            strokeWidth="2.5"
          />
        )}
        <g clipPath="url(#jug-cavity-clip)">
          <rect
            x="40"
            y={`${60 + clipTop * 1.9}`}
            width="140"
            height="200"
            fill={WATER_STYLE.waterHex}
            fillOpacity="0.78"
          />
        </g>
      </svg>
    </div>
  );
}

export function JugStage({
  shape,
  scrollProgress,
  liters,
}: JugStageProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<JugSceneController | null>(null);
  const [webglFailed, setWebglFailed] = useState(false);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const controller = createJugScene(container, {
      initialShape: shape,
      reducedMotion,
    });

    if (!controller) {
      setWebglFailed(true);
      return;
    }

    setWebglFailed(false);
    controllerRef.current = controller;
    controller.setScrollProgress(scrollProgress);

    return () => {
      controller.dispose();
      controllerRef.current = null;
    };
    // Mount WebGL once; state updates flow through controller methods below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    controllerRef.current?.setScrollProgress(scrollProgress);
  }, [scrollProgress]);

  useEffect(() => {
    controllerRef.current?.setShape(shape);
  }, [shape]);

  return (
    <div className="cinema-stage" aria-hidden="true">
      {webglFailed ? (
        <FallbackStudioJug shape={shape} liters={liters} />
      ) : (
        <div ref={mountRef} className="cinema-canvas" />
      )}
    </div>
  );
}
