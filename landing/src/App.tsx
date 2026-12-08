import Lenis from 'lenis';
import 'lenis/dist/lenis.css';
import { useEffect, useRef, useState } from 'react';
import { JugStage } from './components/JugStage';
import {
  STATION_INFO,
  STATION_MODULES,
  type JugShape,
  type ScrollStage,
  type StationModuleId,
} from './config/station';
import { computeFillState, computeScrollProgress } from './scene/scrollMath';

const STORY_BEATS: { id: ScrollStage; label: string }[] = [
  { id: 'uncap', label: 'Uncap' },
  { id: 'pour', label: 'Pour' },
  { id: 'seal', label: 'Seal' },
  { id: 'system', label: 'System' },
];

function ModuleIcon({ id }: { id: StationModuleId }) {
  switch (id) {
    case 'pos':
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="14" rx="2" />
          <path d="M7 10h10" />
          <path d="M7 14h5" />
          <path d="M8 21h8" />
        </svg>
      );
    case 'dashboard':
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 3v18h18" />
          <path d="M7 14l4-4 4 3 5-6" />
        </svg>
      );
    case 'calendar':
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="18" rx="2" />
          <path d="M16 2v4" />
          <path d="M8 2v4" />
          <path d="M3 10h18" />
        </svg>
      );
    case 'inventory':
      return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
          <path d="m3.3 7 8.7 5 8.7-5" />
          <path d="M12 22V12" />
        </svg>
      );
  }
}

export function App() {
  const [shape, setShape] = useState<JugShape>('round');
  const [scrollProgress, setScrollProgress] = useState(0);

  const lenisRef = useRef<Lenis | null>(null);

  useEffect(() => {
    const syncProgress = () => {
      const doc = document.documentElement;
      const next = computeScrollProgress(
        window.scrollY,
        doc.scrollHeight,
        window.innerHeight,
      );
      setScrollProgress(next);
    };

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let lenis: Lenis | null = null;

    if (!reducedMotion) {
      lenis = new Lenis({
        duration: 1.15,
        smoothWheel: true,
        anchors: true,
      });
      lenisRef.current = lenis;
      lenis.on('scroll', syncProgress);

      const onFrame = (time: number) => {
        lenis?.raf(time);
        rafId = window.requestAnimationFrame(onFrame);
      };
      rafId = window.requestAnimationFrame(onFrame);
    }

    syncProgress();
    window.addEventListener('scroll', syncProgress, { passive: true });
    window.addEventListener('resize', syncProgress, { passive: true });

    return () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('scroll', syncProgress);
      window.removeEventListener('resize', syncProgress);
      if (lenis) {
        lenis.destroy();
      }
      lenisRef.current = null;
    };
  }, []);

  const scrollToSection = (sectionId: string) => {
    const target = document.getElementById(sectionId);
    if (!target) return;
    if (lenisRef.current) {
      lenisRef.current.scrollTo(target, { duration: 1.1 });
      return;
    }
    target.scrollIntoView();
  };

  const fillState = computeFillState(scrollProgress);

  return (
    <div className="cinema-shell">
      {/* Full-viewport 3D studio stage */}
      <JugStage
        shape={shape}
        scrollProgress={scrollProgress}
        liters={fillState.liters}
      />

      {/* Minimal fixed top bar */}
      <header className="cinema-header">
        <a
          href="#uncap"
          className="brand-mark"
          onClick={(e) => {
            e.preventDefault();
            scrollToSection('uncap');
          }}
        >
          <span className="brand-drop" aria-hidden="true">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z" />
            </svg>
          </span>
          <span>{STATION_INFO.brandName}</span>
        </a>

        <div className="header-right">
          <div className="liters-pill" aria-live="polite">
            <span className="liters-dot" aria-hidden="true" />
            <span className="liters-value">{fillState.liters}</span>
            <span className="liters-unit">/ 25 L</span>
          </div>
          <a
            href="#system"
            className="header-cta"
            onClick={(e) => {
              e.preventDefault();
              scrollToSection('system');
            }}
          >
            Launch App
          </a>
        </div>
      </header>

      {/* Fixed right-edge 4-beat Story Rail */}
      <nav className="story-rail" aria-label="Refill story progress">
        {STORY_BEATS.map((beat) => {
          const active = fillState.stage === beat.id;
          return (
            <button
              key={beat.id}
              type="button"
              className={`rail-step ${active ? 'is-active' : ''}`}
              onClick={() => scrollToSection(beat.id)}
              aria-current={active ? 'step' : undefined}
            >
              <span className="rail-label">{beat.label}</span>
              <span className="rail-dot" aria-hidden="true" />
            </button>
          );
        })}
      </nav>

      {/* Scroll-cinema story chapters */}
      <main className="story-track">
        {/* Beat 1: Uncap */}
        <section id="uncap" className="chapter chapter-uncap" aria-labelledby="hero-heading">
          <div className={`beat-card beat-left ${fillState.stage === 'uncap' ? 'is-active' : ''}`}>
            <h1 id="hero-heading" className="cinema-display">
              Pure Water. Refilled Right.
            </h1>
            <p className="cinema-sub">
              Scroll to uncap, pour, and seal.
            </p>
            <a
              href="#pour"
              className="scroll-cue"
              onClick={(e) => {
                e.preventDefault();
                scrollToSection('pour');
              }}
            >
              <span>Scroll the refill</span>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 5v14" />
                <path d="m19 12-7 7-7-7" />
              </svg>
            </a>
          </div>
        </section>

        {/* Beat 2: The Pour */}
        <section id="pour" className="chapter chapter-pour" aria-labelledby="pour-heading">
          <div className="pour-beat-top">
            <div className={`beat-card beat-left ${fillState.stage === 'pour' ? 'is-active' : ''}`}>
              <h2 id="pour-heading" className="cinema-heading">
                25 L. Poured Fresh.
              </h2>
              <p className="cinema-sub">
                Round or Slim, filled clean.
              </p>
            </div>
          </div>

          <div className="pour-beat-bottom">
            <div className={`beat-card beat-right beat-interactive ${fillState.stage === 'pour' ? 'is-active' : ''}`}>
              <h3 className="cinema-heading">
                Every Refill, Tracked.
              </h3>
              <p className="cinema-note">
                Built to connect directly into the Hydrop Deepo Management System—so every
                filled container links to sales, stock, and daily logs.
              </p>
            </div>
          </div>
        </section>

        {/* Beat 3: Seal */}
        <section id="seal" className="chapter chapter-seal" aria-labelledby="seal-heading">
          <div className={`beat-card beat-left ${fillState.stage === 'seal' ? 'is-active' : ''}`}>
            <h2 id="seal-heading" className="cinema-heading">
              Sealed Tight.
            </h2>
            <p className="cinema-sub">
              From counter refill to daily station records.
            </p>
          </div>
        </section>

        {/* Beat 4: Management System Finale */}
        <section id="system" className="chapter chapter-system" aria-labelledby="system-heading">
          <div className={`system-card ${fillState.stage === 'system' ? 'is-active' : ''}`}>
            <h2 id="system-heading" className="system-title">
              One System for the Whole Station.
            </h2>
            <p className="system-lead">
              Step straight from this 3D showcase into Hydrop Deepo’s live workspace.
            </p>

            <div className="module-grid">
              {STATION_MODULES.map((mod) => (
                <div key={mod.id} className="module-item">
                  <div className="module-icon">
                    <ModuleIcon id={mod.id} />
                  </div>
                  <div className="module-body">
                    <div className="module-name">{mod.name}</div>
                    <div className="module-summary">{mod.summary}</div>
                  </div>
                </div>
              ))}
            </div>

            <div className="system-actions">
              <a href={STATION_INFO.appUrl} className="btn-primary">
                <span>{STATION_INFO.ctaLabel}</span>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M5 12h14" />
                  <path d="m12 5 7 7-7 7" />
                </svg>
              </a>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => scrollToSection('uncap')}
              >
                Replay Refill
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* Fixed minimal bottom 3D control dock */}
      <div className="bottom-dock">
        <div className="dock-pill" role="group" aria-label="3D container controls">
          <div className="segmented" role="group" aria-label="Container shape">
            <button
              type="button"
              className={`seg-btn ${shape === 'round' ? 'is-active' : ''}`}
              onClick={() => setShape('round')}
              aria-pressed={shape === 'round'}
            >
              Round
            </button>
            <button
              type="button"
              className={`seg-btn ${shape === 'slim' ? 'is-active' : ''}`}
              onClick={() => setShape('slim')}
              aria-pressed={shape === 'slim'}
            >
              Slim
            </button>
          </div>

          <span className="dock-hint">Drag to spin</span>
        </div>

        <div className="progress-track" aria-hidden="true">
          <div
            className="progress-fill"
            style={{ width: `${Math.round(scrollProgress * 100)}%` }}
          />
        </div>
      </div>
    </div>
  );
}

export default App;
